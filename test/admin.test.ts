// API del panel para las personas que atienden: clave, listas con resumen, responder, cerrar y ver archivos.
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { ErrorProceso } from '../src/errores.ts';
import { ejemplos } from '../src/falsos.ts';
import { admin, aviso, CLIENTE, crearEntorno, type Entorno, msg, postWebhook } from './ayudante.ts';

let e: Entorno;
beforeEach(async () => { e = await crearEntorno(); });
afterEach(async () => { await e.cerrar(); });

async function conChat() {
  e.whatsapp.subir('AUD-1', ejemplos.notaDeVoz('¿Tienen pintura látex blanca de 20 litros?'), 'audio/ogg');
  e.whatsapp.subir('IMG-1', ejemplos.jpeg('Foto de una pared con humedad'), 'image/jpeg');
  await postWebhook(e.url, aviso([msg.audio('AUD-1'), msg.imagen('IMG-1')]));
  await e.procesar();
}

describe('panel: acceso', () => {
  test('sin clave, con clave incorrecta o con otro esquema → 401', async () => {
    assert.equal((await fetch(`${e.url}/admin/derivaciones`)).status, 401);
    assert.equal((await admin(e.url, '/derivaciones', {}, 'otra-clave-cualquiera-123')).status, 401);
    const basic = await fetch(`${e.url}/admin/derivaciones`, { headers: { authorization: 'Basic eDp5' } });
    assert.equal(basic.status, 401);
  });

  test('sin ADMIN_CLAVE configurada el panel está apagado (503), nunca abierto', async () => {
    await e.cerrar();
    e = await crearEntorno({ ADMIN_CLAVE: '' });
    const r = await admin(e.url, '/derivaciones', {}, '');
    assert.equal(r.status, 503);
  });
});

describe('panel: atender chats', () => {
  test('lista los chats pendientes con el resumen de lo que mandó el cliente', async () => {
    await conChat();
    const r = await admin(e.url, '/derivaciones');
    assert.equal(r.status, 200);
    const { derivaciones } = await r.json();
    assert.equal(derivaciones.length, 1);
    assert.equal(derivaciones[0].telefono, CLIENTE);
    assert.equal(derivaciones[0].nombre, 'Ana');
    assert.match(derivaciones[0].resumen, /Nota de voz: «¿Tienen pintura látex blanca de 20 litros\?»/);
    assert.match(derivaciones[0].resumen, /Imagen \(otro\): Foto de una pared con humedad/);
  });

  test('parámetros inválidos en la lista → 422', async () => {
    assert.equal((await admin(e.url, '/derivaciones?estado=borrada')).status, 422);
    assert.equal((await admin(e.url, '/derivaciones?limite=5000')).status, 422);
  });

  test('conversación completa: entrantes, respuestas del bot y con ids de archivo', async () => {
    await conChat();
    const { mensajes } = await (await admin(e.url, `/conversaciones/${CLIENTE}`)).json();
    assert.deepEqual(mensajes.map((m: { direccion: string }) => m.direccion), ['entrante', 'bot', 'entrante', 'bot']);
    assert.equal(mensajes[0].archivoId, 'AUD-1');
  });

  test('responder como persona: envía por WhatsApp, guarda y puede cerrar el chat', async () => {
    await conChat();
    const r = await admin(e.url, `/conversaciones/${CLIENTE}/responder`, {
      method: 'POST', body: JSON.stringify({ texto: 'Hola Ana, sí: tenemos. Te paso el precio.', cerrar: true }),
    });
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { enviado: true, derivacionCerrada: true });
    assert.equal(e.whatsapp.enviados.at(-1)?.texto, 'Hola Ana, sí: tenemos. Te paso el precio.');
    assert.equal(e.almacen.derivaciones('pendiente', 10).length, 0);
    assert.equal(e.almacen.derivaciones('atendida', 10).length, 1);

    // Si vuelve a escribir, se abre un chat nuevo y se avisa de nuevo al agente.
    await postWebhook(e.url, aviso([msg.texto('Gracias! Paso a la tarde')]));
    await e.procesar();
    assert.equal(e.almacen.derivaciones('pendiente', 10).length, 1);
  });

  test('responder: texto vacío, campos de más o JSON roto → 422/400; teléfono desconocido → 404', async () => {
    await conChat();
    const post = (ruta: string, body: string) => admin(e.url, ruta, { method: 'POST', body });
    assert.equal((await post(`/conversaciones/${CLIENTE}/responder`, '{"texto":"   "}')).status, 422);
    assert.equal((await post(`/conversaciones/${CLIENTE}/responder`, '{"texto": 5}')).status, 422);
    assert.equal((await post(`/conversaciones/${CLIENTE}/responder`, '{"texto": "x"')).status, 400);
    assert.equal((await post('/conversaciones/5491100000000/responder', '{"texto":"hola"}')).status, 404);
    assert.equal((await post('/conversaciones/abc/responder', '{"texto":"hola"}')).status, 422);
  });

  test('si WhatsApp rechaza el envío (ventana de 24 h) → 502 con explicación, sin guardar', async () => {
    await conChat();
    const antes = e.almacen.mensajes(CLIENTE, 100).length;
    e.whatsapp.fallarEnvio(1, new ErrorProceso('Meta 400: 131047 Re-engagement message', { transitorio: false }));
    const r = await admin(e.url, `/conversaciones/${CLIENTE}/responder`, { method: 'POST', body: '{"texto":"hola"}' });
    assert.equal(r.status, 502);
    assert.match((await r.json()).error.mensaje, /24 h/);
    assert.equal(e.almacen.mensajes(CLIENTE, 100).length, antes);
  });

  test('cerrar una derivación por id; dos veces no hace nada; id inexistente → 404', async () => {
    await conChat();
    const [der] = e.almacen.derivaciones('pendiente', 1);
    assert.deepEqual(await (await admin(e.url, `/derivaciones/${der!.id}/cerrar`, { method: 'POST' })).json(), { cerrada: true });
    assert.deepEqual(await (await admin(e.url, `/derivaciones/${der!.id}/cerrar`, { method: 'POST' })).json(), { cerrada: false });
    assert.equal((await admin(e.url, '/derivaciones/999/cerrar', { method: 'POST' })).status, 404);
  });
});

describe('panel: archivos originales', () => {
  test('baja el archivo de Meta y lo entrega como descarga (no se ejecuta en el navegador)', async () => {
    await conChat();
    const r = await admin(e.url, '/archivos/IMG-1');
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('content-type'), 'image/jpeg');
    assert.match(r.headers.get('content-disposition') ?? '', /^attachment; filename="archivo-IMG-1\.jpg"$/);
    assert.equal(r.headers.get('cache-control'), 'no-store');
    assert.deepEqual(Buffer.from(await r.arrayBuffer()), e.whatsapp.archivos.get('IMG-1')!.bytes);
  });

  test('solo se pueden pedir archivos que llegaron en un mensaje (no cualquier id de Meta)', async () => {
    await conChat();
    e.whatsapp.subir('AJENO', ejemplos.jpeg('x'), 'image/jpeg');
    assert.equal((await admin(e.url, '/archivos/AJENO')).status, 404);
    assert.equal((await admin(e.url, '/archivos/..%2F..%2Fme')).status, 404);
  });

  test('un audio que falló al procesarse igual se puede escuchar desde el panel', async () => {
    e.whatsapp.subir('AUD-F', ejemplos.notaDeVoz('x'), 'audio/ogg');
    e.transcriptor.fallar(1, new ErrorProceso('OpenAI 400', { transitorio: false }));
    await postWebhook(e.url, aviso([msg.audio('AUD-F')]));
    await e.procesar();
    const r = await admin(e.url, '/archivos/AUD-F');
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('content-type'), 'audio/ogg');
  });

  test('archivo que Meta ya borró (más de 7 días) → 410', async () => {
    await conChat();
    e.whatsapp.archivos.delete('AUD-1');
    const r = await admin(e.url, '/archivos/AUD-1');
    assert.equal(r.status, 410);
    assert.equal((await r.json()).error.codigo, 'ARCHIVO_VENCIDO');
  });
});
