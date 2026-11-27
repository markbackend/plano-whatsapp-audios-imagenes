// Bugs encontrados en la revisión. Cada prueba se escribió ANTES del arreglo y fallaba con el código anterior.
import assert from 'node:assert/strict';
import { afterEach, describe, test } from 'node:test';
import { recortar } from '../src/asistente.ts';
import { cargarConfig } from '../src/config.ts';
import { ejemplos } from '../src/falsos.ts';
import { AGENTE, aviso, CLIENTE, crearEntorno, type Entorno, idMensaje, msg, postWebhook } from './ayudante.ts';

let e: Entorno | undefined;
afterEach(async () => {
  await e?.cerrar();
  e = undefined;
});

async function mandar(en: Entorno, cuerpo: Record<string, unknown>) {
  const r = await postWebhook(en.url, cuerpo);
  assert.equal(r.status, 200);
  return en.procesar();
}

describe('revisión: mensajes que no son de un cliente', () => {
  test('el agente le escribe al número (para abrir la ventana de 24 h): no se lo trata como cliente', async () => {
    e = await crearEntorno();
    await mandar(e, aviso([{ ...msg.texto('hola, abro la ventana'), from: AGENTE }], 'Juan'));
    assert.deepEqual(e.whatsapp.enviados, []); // ni acuse ni "chat nuevo" a sí mismo
    assert.equal(e.almacen.derivaciones('pendiente', 10).length, 0);
  });

  test('una reacción (👍) del cliente no contesta ni abre un chat nuevo', async () => {
    e = await crearEntorno();
    const reaccion = { from: CLIENTE, id: idMensaje(), timestamp: '1795791600', type: 'reaction',
      reaction: { message_id: 'wamid.del.bot', emoji: '👍' } };
    await mandar(e, aviso([reaccion]));
    assert.deepEqual(e.whatsapp.enviados, []);
    assert.equal(e.almacen.derivaciones('pendiente', 10).length, 0);
  });

  test('aviso de otro número del mismo WABA (otro phone_number_id): no se procesa ni se responde', async () => {
    e = await crearEntorno({ WHATSAPP_PHONE_NUMBER_ID: 'OTRO_NUMERO' });
    const r = await postWebhook(e.url, aviso([msg.texto('hola')])); // el aviso trae phone_number_id PHONE_ID
    assert.equal(r.status, 200);
    assert.equal(e.almacen.estadoCola().pendiente, 0);
  });

  test('con el phone_number_id correcto sí se procesa', async () => {
    e = await crearEntorno({ WHATSAPP_PHONE_NUMBER_ID: 'PHONE_ID' });
    await mandar(e, aviso([msg.texto('hola')]));
    assert.equal(e.almacen.derivaciones('pendiente', 10).length, 1);
  });
});

describe('revisión: fechas, textos y configuración', () => {
  test('el resumen muestra la hora en que el cliente mandó el mensaje, no la del reintento', async () => {
    e = await crearEntorno();
    e.whatsapp.subir('AUD-T', ejemplos.notaDeVoz('hola'), 'audio/ogg');
    // Mandado a las 12:00 de Buenos Aires (15:00 UTC); el servidor estuvo caído y lo procesa 2 h después.
    const m = { ...msg.audio('AUD-T'), timestamp: String(Date.parse('2026-11-27T15:00:00Z') / 1000) };
    e.avanzar(2 * 3_600_000);
    await mandar(e, aviso([m]));
    const [der] = e.almacen.derivaciones('pendiente', 1);
    assert.match(e.asistente.resumen(der!), /^\[27\/11 12:00\] Nota de voz/);
  });

  test('recortar no parte un emoji a la mitad (WhatsApp mostraría un carácter roto)', () => {
    const t = recortar(`${'a'.repeat(8)}😀😀😀`, 10); // el corte cae justo dentro del 2º emoji
    assert.equal(t.isWellFormed(), true);
    assert.ok([...t].length <= 10);
  });

  test('ZONA_HORARIA inválida: la configuración lo dice claro (antes se caía con RangeError al arrancar)', () => {
    assert.throws(() => cargarConfig({ ZONA_HORARIA: 'America/Bs_As' }), /ZONA_HORARIA/);
    assert.equal(cargarConfig({ ZONA_HORARIA: 'America/Mexico_City' }).ZONA_HORARIA, 'America/Mexico_City');
  });

  test('MAX_MB_PDF no puede pasar lo que acepta Claude (128 MB por pedido; el PDF va en base64, +33%)', () => {
    assert.throws(() => cargarConfig({ MAX_MB_PDF: '100' }), /MAX_MB_PDF/);
    assert.equal(cargarConfig({ MAX_MB_PDF: '90' }).limites.pdf, 90 * 1024 * 1024);
  });

  test('reacción quitada (Meta omite "emoji"): tampoco contesta', async () => {
    e = await crearEntorno();
    const quitada = { from: CLIENTE, id: idMensaje(), timestamp: '1795791600', type: 'reaction',
      reaction: { message_id: 'wamid.del.bot' } };
    await mandar(e, aviso([quitada]));
    assert.deepEqual(e.whatsapp.enviados, []);
  });
});

describe('revisión: tope de gasto por cliente', () => {
  test('un cliente que manda muchos archivos en el día no dispara la IA sin límite (MAX_ARCHIVOS_DIA)', async () => {
    e = await crearEntorno({ MAX_ARCHIVOS_DIA: '2' });
    for (let i = 0; i < 4; i++) {
      e.whatsapp.subir(`IMG-${i}`, ejemplos.jpeg(`foto ${i}`), 'image/jpeg');
      await mandar(e, aviso([msg.imagen(`IMG-${i}`)]));
    }
    assert.equal(e.analizador.llamadas, 2);
    const respuestas = e.whatsapp.enviados.filter((x) => x.para === CLIENTE).map((x) => x.texto);
    assert.match(respuestas[2]!, /Recibí tu imagen\. Una persona del equipo la va a revisar\./);
    const [der] = e.almacen.derivaciones('pendiente', 1);
    assert.match(e.asistente.resumen(der!), /Imagen no procesada \(tope diario/);
  });
});
