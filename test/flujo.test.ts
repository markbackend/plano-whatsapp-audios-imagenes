// Flujo completo: aviso firmado → cola → descargar → entender → responder al cliente → derivar a una persona.
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { ErrorProceso } from '../src/errores.ts';
import { ejemplos } from '../src/falsos.ts';
import { AGENTE, aviso, CLIENTE, crearEntorno, type Entorno, idMensaje, msg, postWebhook } from './ayudante.ts';

let e: Entorno;
beforeEach(async () => { e = await crearEntorno(); });
afterEach(async () => { await e.cerrar(); });

const alCliente = () => e.whatsapp.enviados.filter((m) => m.para === CLIENTE).map((m) => m.texto);
const alAgente = () => e.whatsapp.enviados.filter((m) => m.para === AGENTE).map((m) => m.texto);

async function mandar(...mensajes: Record<string, unknown>[]) {
  const r = await postWebhook(e.url, aviso(mensajes));
  assert.equal(r.status, 200);
  return e.procesar();
}

describe('audios', () => {
  test('nota de voz: transcribe, le dice al cliente lo que entendió, deriva y avisa al agente', async () => {
    const sha = e.whatsapp.subir('AUD-1', ejemplos.notaDeVoz('Hola, necesito 20 tornillos de 6 mm para mañana'), 'audio/ogg');
    await mandar(msg.audio('AUD-1', sha));

    const [resp] = alCliente();
    assert.match(resp!, /^Escuché tu audio: «Hola, necesito 20 tornillos de 6 mm para mañana»\./);
    assert.match(resp!, /Ya se lo pasé a una persona del equipo de Ferretería El Tornillo/);

    const [aviso] = alAgente();
    assert.match(aviso!, /Chat nuevo para atender \(#1\)/);
    assert.match(aviso!, /Cliente: Ana \+5491122334455/);
    assert.match(aviso!, /\n27\/11 12:00 - Nota de voz: «Hola, necesito 20 tornillos/); // 15:00 UTC = 12:00 en Buenos Aires

    const [der] = e.almacen.derivaciones('pendiente', 10);
    assert.equal(der!.avisada, true);
    assert.match(e.asistente.resumen(der!), /\[27\/11 12:00\] Nota de voz: «Hola, necesito 20 tornillos/);
  });

  test('segundo mensaje del mismo cliente: se suma al mismo chat y no se vuelve a avisar al agente', async () => {
    e.whatsapp.subir('AUD-A', ejemplos.notaDeVoz('primero'), 'audio/ogg');
    e.whatsapp.subir('AUD-B', ejemplos.notaDeVoz('segundo'), 'audio/ogg');
    await mandar(msg.audio('AUD-A'));
    await mandar(msg.audio('AUD-B'));
    assert.equal(e.almacen.derivaciones('pendiente', 10).length, 1);
    assert.equal(alAgente().length, 1);
    assert.match(alCliente()[1]!, /«segundo»\. Lo sumé a tu consulta\./);
    const [der] = e.almacen.derivaciones('pendiente', 10);
    assert.equal(e.asistente.resumen(der!).split('\n').length, 2);
  });

  test('audio sin voz (transcripción vacía): pide que lo repita', async () => {
    e.whatsapp.subir('AUD-V', ejemplos.notaDeVoz(''), 'audio/ogg');
    await mandar(msg.audio('AUD-V'));
    assert.equal(alCliente()[0], 'No llegué a entender el audio. ¿Me lo podés repetir o escribir?');
  });

  test('audio en formato no permitido (wav) → no se baja y se pide otro formato', async () => {
    e.whatsapp.subir('AUD-W', Buffer.from('RIFF....WAVE'), 'audio/wav');
    await mandar(msg.audio('AUD-W', undefined, false, 'audio/wav'));
    assert.equal(e.whatsapp.llamadas, 0);
    assert.match(alCliente()[0]!, /No puedo abrir ese tipo de audio/);
  });
});

describe('imágenes y PDF', () => {
  test('foto de un comprobante: describe y muestra los datos leídos', async () => {
    const sha = e.whatsapp.subir('IMG-1', ejemplos.jpeg('Comprobante de transferencia por $ 15.000,50 del 26/11/2026'), 'image/jpeg');
    await mandar(msg.imagen('IMG-1', sha, 'te mando el pago'));
    const [resp] = alCliente();
    assert.match(resp!, /^Vi tu imagen: Comprobante de transferencia/);
    assert.match(resp!, /Datos que leí: monto: \$ 15\.000,50, fecha: 26\/11\/2026\./);
    const [der] = e.almacen.derivaciones('pendiente', 10);
    const resumen = e.asistente.resumen(der!);
    assert.match(resumen, /Imagen \(comprobante pago\)/);
    assert.match(resumen, /Escribió: te mando el pago/);
  });

  test('PDF: lo lee y responde con el nombre del archivo', async () => {
    e.whatsapp.subir('PDF-1', ejemplos.pdf('Presupuesto de pintura, total $ 250.000'), 'application/pdf');
    await mandar(msg.documento('PDF-1', 'presupuesto.pdf'));
    assert.match(alCliente()[0]!, /^Leí tu PDF: Presupuesto de pintura/);
    assert.match(e.asistente.resumen(e.almacen.derivaciones('pendiente', 1)[0]!), /PDF "presupuesto\.pdf"/);
  });

  test('imagen de más de 5 MB → se rechaza con el máximo en el mensaje y pasa a una persona', async () => {
    e.whatsapp.subir('IMG-G', Buffer.concat([ejemplos.jpeg('x'), Buffer.alloc(6 * 1024 * 1024)]), 'image/jpeg');
    await mandar(msg.imagen('IMG-G'));
    assert.equal(e.analizador.llamadas, 0);
    assert.match(alCliente()[0]!, /^La imagen es muy pesada para procesarla \(máximo 5,0 MB\)\. ¿Me la podés mandar más liviana/);
    assert.equal(e.almacen.derivaciones('pendiente', 1).length, 1);
  });

  test('PDF más grande que MAX_MB_PDF (configurable) se rechaza', async () => {
    await e.cerrar();
    e = await crearEntorno({ MAX_MB_PDF: '0.001' });
    e.whatsapp.subir('PDF-G', ejemplos.pdf('x'.repeat(5000)), 'application/pdf');
    await mandar(msg.documento('PDF-G', 'largo.pdf'));
    assert.match(alCliente()[0]!, /máximo 0,0 MB/);
  });

  test('un ejecutable disfrazado de JPG no llega a la IA', async () => {
    e.whatsapp.subir('IMG-X', Buffer.from('MZ\x90\x00 programa'), 'image/jpeg');
    await mandar(msg.imagen('IMG-X'));
    assert.equal(e.analizador.llamadas, 0);
    assert.match(alCliente()[0]!, /No pude abrir esa imagen/);
  });

  test('sha256 distinto (descarga corrupta) → se reintenta y al final pasa a una persona', async () => {
    e.whatsapp.subir('IMG-S', ejemplos.jpeg('x'), 'image/jpeg');
    await mandar(msg.imagen('IMG-S', 'f'.repeat(64)));
    for (let i = 0; i < 5; i++) { e.avanzar(60_000); await e.procesar(); }
    assert.equal(e.whatsapp.llamadas, 4); // COLA_MAX_INTENTOS = 4
    assert.match(alCliente()[0]!, /Tuvimos un problema para procesar tu imagen/);
  });

  test('Word u otro documento: no se descarga, se avisa que lo revisa una persona', async () => {
    await mandar(msg.documento('DOC-1', 'pedido.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'));
    assert.equal(e.whatsapp.llamadas, 0);
    assert.equal(alCliente()[0], 'Recibí tu archivo "pedido.docx". Una persona del equipo lo va a revisar.');
  });

  test('archivo vencido en Meta (más de 7 días) → pide que lo vuelva a mandar', async () => {
    await mandar(msg.imagen('NO-EXISTE'));
    assert.match(alCliente()[0]!, /^No pude bajar esa imagen\. ¿Me la podés volver a mandar\?$/);
  });
});

describe('otros tipos de mensaje', () => {
  test('texto: acuse solo la primera vez, sin repetir lo que dijo', async () => {
    await mandar(msg.texto('Hola, ¿tienen taladros?'));
    await mandar(msg.texto('¿Y a qué hora cierran?'));
    assert.deepEqual(alCliente(), ['Hola Ana, recibimos tu mensaje. Una persona del equipo de Ferretería El Tornillo te responde a la brevedad.']);
    assert.match(e.asistente.resumen(e.almacen.derivaciones('pendiente', 1)[0]!), /Texto: Hola, ¿tienen taladros\?\n.*Texto: ¿Y a qué hora cierran\?/);
  });

  test('ACUSE_RECIBO=0: no contesta los textos (solo deriva)', async () => {
    await e.cerrar();
    e = await crearEntorno({ ACUSE_RECIBO: '0' });
    await mandar(msg.texto('hola'));
    assert.deepEqual(alCliente(), []);
    assert.equal(alAgente().length, 1);
  });

  test('sticker: no se contesta ni abre un chat', async () => {
    await mandar(msg.sticker('STK-1'));
    assert.deepEqual(e.whatsapp.enviados, []);
    assert.equal(e.almacen.derivaciones('pendiente', 1).length, 0);
  });

  test('video y ubicación: explica qué entiende y deriva', async () => {
    await mandar(msg.video('VID-1'));
    await mandar(msg.ubicacion());
    assert.equal(alCliente()[0], 'Recibí tu video. Por ahora no puedo verlos, pero una persona del equipo lo va a revisar.');
    assert.match(alCliente()[1]!, /Recibí tu ubicación\. Por ahora puedo entender texto, audios, fotos y PDF/);
  });

  test('error 131052 de Meta (archivo de más de 100 MB) → avisa que es muy pesado', async () => {
    await mandar({ from: CLIENTE, id: idMensaje(), type: 'unsupported', errors: [{ code: 131052, title: 'Media download error' }] });
    assert.match(alCliente()[0]!, /demasiado pesado para recibirlo/);
  });
});

describe('cola y reintentos', () => {
  test('la IA falla 2 veces con 529 y a la tercera anda: un solo mensaje al cliente', async () => {
    e.whatsapp.subir('IMG-R', ejemplos.png('canilla rota'), 'image/png');
    e.analizador.fallar(2, new ErrorProceso('Claude respondió 529', { transitorio: true }));
    await mandar(msg.imagen('IMG-R', undefined, undefined, 'image/png'));
    assert.equal(alCliente().length, 0);
    assert.equal(e.almacen.derivaciones('pendiente', 1).length, 0); // todavía no se abrió el chat
    assert.equal(e.almacen.estadoCola().pendiente, 1);

    e.avanzar(500); // menos que la espera (1 s · 2^0): no se procesa
    assert.equal(await e.procesar(), 0);
    e.avanzar(600);
    await e.procesar(); // 2º intento falla, ahora espera 2 s
    e.avanzar(2000);
    await e.procesar(); // 3º intento anda
    assert.equal(e.analizador.llamadas, 3);
    assert.equal(alCliente().length, 1);
    assert.match(alCliente()[0]!, /canilla rota/);
  });

  test('respeta el Retry-After del proveedor si pide esperar más', async () => {
    e.whatsapp.subir('AUD-RA', ejemplos.notaDeVoz('hola'), 'audio/ogg');
    e.transcriptor.fallar(1, new ErrorProceso('429', { transitorio: true, esperaMs: 30_000 }));
    await mandar(msg.audio('AUD-RA'));
    e.avanzar(10_000);
    assert.equal(await e.procesar(), 0);
    e.avanzar(20_000);
    assert.equal(await e.procesar(), 1);
    assert.equal(alCliente().length, 1);
  });

  test('si falla el envío al cliente, el reintento no vuelve a pagar la IA', async () => {
    e.whatsapp.subir('AUD-E', ejemplos.notaDeVoz('quiero pintura'), 'audio/ogg');
    e.whatsapp.fallarEnvio(2, new ErrorProceso('Meta 503', { transitorio: true })); // aviso al agente + respuesta
    await mandar(msg.audio('AUD-E'));
    e.avanzar(5_000);
    await e.procesar();
    assert.equal(e.transcriptor.llamadas, 1);
    assert.equal(alCliente().length, 1);
    assert.match(alCliente()[0]!, /Ya se lo pasé a una persona/); // sigue siendo "chat nuevo" en el reintento
  });

  test('error permanente de la IA (400): no reintenta y pasa a una persona', async () => {
    e.whatsapp.subir('PDF-P', ejemplos.pdf('x'), 'application/pdf');
    e.analizador.fallar(1, new ErrorProceso('Claude 400: PDF con contraseña', { transitorio: false }));
    await mandar(msg.documento('PDF-P', 'protegido.pdf'));
    assert.equal(e.analizador.llamadas, 1);
    assert.match(alCliente()[0]!, /Tuve un problema para procesar tu archivo/);
    assert.equal(e.almacen.derivaciones('pendiente', 1).length, 1);
  });

  test('error inesperado (bug) → el trabajo queda fallido y el cliente igual recibe respuesta', async () => {
    e.whatsapp.subir('AUD-B', ejemplos.notaDeVoz('x'), 'audio/ogg');
    e.transcriptor.fallar(1, new Error('undefined is not a function'));
    const m = msg.audio('AUD-B');
    await mandar(m);
    assert.equal(e.almacen.trabajo(String(m.id))?.estado, 'fallido');
    assert.match(alCliente()[0]!, /Tuvimos un problema para procesar tu audio/);
  });

  test('trabajos "procesando" de un corte anterior vuelven a la cola al iniciar', async () => {
    const m = msg.texto('quedó colgado');
    await postWebhook(e.url, aviso([m]));
    e.almacen.tomarSiguiente(new Date('2026-11-27T15:00:00Z').toISOString()); // simula corte a mitad
    assert.equal(e.almacen.estadoCola().procesando, 1);
    e.cola.iniciar();
    await e.cola.detener();
    assert.equal(e.almacen.trabajo(String(m.id))?.estado, 'hecho');
  });

  test('orden por cliente: si el 1er mensaje espera un reintento, el 2º no se le adelanta', async () => {
    e.whatsapp.subir('AUD-1', ejemplos.notaDeVoz('primero'), 'audio/ogg');
    e.transcriptor.fallar(1, new ErrorProceso('OpenAI 503', { transitorio: true }));
    await mandar(msg.audio('AUD-1'), msg.texto('segundo'));
    assert.deepEqual(alCliente(), []); // el texto esperó al audio
    e.avanzar(1000);
    await e.procesar();
    assert.equal(alCliente().length, 1);
    assert.match(alCliente()[0]!, /«primero»/);
    const resumen = e.asistente.resumen(e.almacen.derivaciones('pendiente', 1)[0]!);
    assert.match(resumen, /primero[\s\S]*segundo/);
  });

  test('limpieza: borra trabajos terminados de más de 30 días, no los pendientes ni los chats', async () => {
    await mandar(msg.texto('viejo'));
    e.avanzar(31 * 86_400_000);
    await postWebhook(e.url, aviso([msg.texto('nuevo, sin procesar')]));
    assert.equal(e.cola.limpiar(), 1);
    assert.deepEqual(e.almacen.estadoCola(), { pendiente: 1, procesando: 0, hecho: 0, fallido: 0 });
    assert.equal(e.almacen.mensajes(CLIENTE, 10)[0]?.texto, 'Texto: viejo');
  });

  test('varios clientes a la vez: cada uno recibe su respuesta y tiene su chat', async () => {
    const mensajes = Array.from({ length: 6 }, (_, i) => ({ ...msg.texto(`consulta ${i}`), from: `54911000000${i}` }));
    await mandar(...mensajes);
    assert.equal(e.almacen.derivaciones('pendiente', 50).length, 6);
    assert.equal(e.whatsapp.enviados.filter((m) => m.para !== AGENTE).length, 6);
  });
});
