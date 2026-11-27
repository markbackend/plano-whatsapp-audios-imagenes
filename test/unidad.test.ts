// Pruebas de las piezas sueltas: firma, lectura de avisos, política de archivos, config, utilidades.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, test } from 'node:test';
import { recortar } from '../src/asistente.ts';
import { cargarConfig } from '../src/config.ts';
import { ejemplos } from '../src/falsos.ts';
import { leerRetryAfter } from '../src/http.ts';
import { parsearAnalisis } from '../src/ia/analizador.ts';
import { loggerMudo } from '../src/logger.ts';
import { clasificar, contenidoCoincide, mimeBase, sha256Coincide } from '../src/medios/politica.ts';
import { leerMensajes } from '../src/whatsapp/avisos.ts';
import { hostPermitido } from '../src/whatsapp/cliente.ts';
import { firmar, firmaValida } from '../src/whatsapp/firma.ts';
import { aviso, CLIENTE, msg } from './ayudante.ts';

describe('firma HMAC de Meta', () => {
  const cuerpo = Buffer.from('{"hola":"señor ñandú"}');
  test('acepta la firma correcta (calculada sobre los bytes crudos)', () => {
    assert.equal(firmaValida(cuerpo, firmar(cuerpo, 's3creto'), 's3creto'), true);
  });
  test('rechaza firma de otro secreto, sin prefijo, vacía o de largo distinto', () => {
    assert.equal(firmaValida(cuerpo, firmar(cuerpo, 'otro'), 's3creto'), false);
    assert.equal(firmaValida(cuerpo, firmar(cuerpo, 's3creto').slice(7), 's3creto'), false);
    assert.equal(firmaValida(cuerpo, undefined, 's3creto'), false);
    assert.equal(firmaValida(cuerpo, 'sha256=abc', 's3creto'), false);
  });
  test('sin secreto configurado rechaza todo', () => {
    assert.equal(firmaValida(cuerpo, firmar(cuerpo, ''), ''), false);
  });
  test('un JSON re-serializado (mismo contenido, otros bytes) no pasa', () => {
    const otro = Buffer.from(JSON.stringify(JSON.parse(cuerpo.toString()), null, 1));
    assert.equal(firmaValida(otro, firmar(cuerpo, 's3creto'), 's3creto'), false);
  });
});

describe('lectura de avisos', () => {
  test('lee texto, audio (nota de voz), imagen con leyenda y documento con nombre', () => {
    const m = leerMensajes(aviso([
      msg.texto('hola'),
      msg.audio('A1', 'abc'),
      msg.imagen('I1', undefined, 'mi comprobante'),
      msg.documento('D1', 'Factura Nº 12.pdf'),
    ]));
    assert.equal(m.length, 4);
    assert.equal(m[0]!.texto, 'hola');
    assert.equal(m[0]!.nombre, 'Ana');
    assert.equal(m[0]!.de, CLIENTE);
    assert.deepEqual(m[1]!.archivo, { id: 'A1', mime: 'audio/ogg; codecs=opus', sha256: 'abc', nombre: undefined, leyenda: undefined, notaDeVoz: true });
    assert.equal(m[2]!.archivo?.leyenda, 'mi comprobante');
    assert.equal(m[3]!.archivo?.nombre, 'Factura Nº 12.pdf');
    assert.equal(m[0]!.fecha, '2026-11-27T15:00:00.000Z'); // timestamp de Meta en segundos → ISO UTC
  });
  test('ignora estados de entrega, mensajes sin id o sin remitente y basura', () => {
    const conEstados = { entry: [{ changes: [{ value: { statuses: [{ id: 'x', status: 'read' }] } }] }] };
    assert.deepEqual(leerMensajes(conEstados), []);
    assert.deepEqual(leerMensajes(aviso([{ type: 'text', text: { body: 'sin id' } }])), []);
    assert.deepEqual(leerMensajes(null), []);
    assert.deepEqual(leerMensajes({ entry: 'no es lista' }), []);
  });
  test('usa from_user_id si Meta no manda el teléfono, y tolera campos nuevos', () => {
    const m = leerMensajes(aviso([{ id: 'w1', from_user_id: 'U123', type: 'text', text: { body: 'hola' }, campo_nuevo: { x: 1 } }]));
    assert.equal(m[0]!.de, 'U123');
  });
  test('lee botones, listas y errores de Meta (archivo de más de 100 MB)', () => {
    const m = leerMensajes(aviso([
      { from: CLIENTE, id: 'b1', type: 'interactive', interactive: { button_reply: { id: 'si', title: 'Sí' } } },
      { from: CLIENTE, id: 'e1', type: 'unsupported', errors: [{ code: 131052, title: 'Media download error' }] },
    ]));
    assert.equal(m[0]!.texto, 'Sí');
    assert.deepEqual(m[1]!.error, { codigo: 131052, titulo: 'Media download error' });
  });
});

describe('política de archivos', () => {
  test('clasifica por tipo de mensaje y MIME (con parámetros y mayúsculas)', () => {
    assert.equal(mimeBase('Audio/OGG; codecs=opus'), 'audio/ogg');
    assert.equal(clasificar('audio', 'audio/ogg; codecs=opus'), 'audio');
    assert.equal(clasificar('image', 'image/png'), 'imagen');
    assert.equal(clasificar('document', 'application/pdf'), 'pdf');
    assert.equal(clasificar('document', 'image/jpeg'), 'imagen'); // foto mandada como documento
    assert.equal(clasificar('document', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'), 'otro_documento');
    assert.equal(clasificar('document', 'application/x-msdownload'), null);
    assert.equal(clasificar('audio', 'audio/wav'), null);
    assert.equal(clasificar('image', 'image/svg+xml'), null); // SVG puede traer scripts
  });
  test('los números mágicos detectan archivos disfrazados', () => {
    assert.equal(contenidoCoincide('image/png', ejemplos.png('x')), true);
    assert.equal(contenidoCoincide('image/jpeg', ejemplos.jpeg('x')), true);
    assert.equal(contenidoCoincide('application/pdf', ejemplos.pdf('x')), true);
    assert.equal(contenidoCoincide('audio/ogg; codecs=opus', ejemplos.notaDeVoz('x')), true);
    assert.equal(contenidoCoincide('image/jpeg', Buffer.from('MZ\x90\x00 esto es un exe')), false);
    assert.equal(contenidoCoincide('application/pdf', ejemplos.png('x')), false);
    assert.equal(contenidoCoincide('image/webp', Buffer.from('RIFF\0\0\0\0WEBPVP8 ')), true);
    assert.equal(contenidoCoincide('audio/mp4', Buffer.from('\0\0\0\x20ftypM4A ')), true);
    assert.equal(contenidoCoincide('audio/mpeg', Buffer.from('ID3\x04')), true);
    assert.equal(contenidoCoincide('image/jpeg', Buffer.alloc(0)), false);
  });
  test('sha256 en hex o base64; si no viene, no se exige', () => {
    const b = Buffer.from('contenido');
    const h = createHash('sha256').update(b).digest();
    assert.equal(sha256Coincide(b, h.toString('hex')), true);
    assert.equal(sha256Coincide(b, h.toString('hex').toUpperCase()), true);
    assert.equal(sha256Coincide(b, h.toString('base64')), true);
    assert.equal(sha256Coincide(b, undefined), true);
    assert.equal(sha256Coincide(b, 'a'.repeat(64)), false);
  });
  test('hosts permitidos para mandar el token: solo https y dominios de Meta', () => {
    const hosts = ['lookaside.fbsbx.com', 'fbcdn.net'];
    assert.equal(hostPermitido('https://lookaside.fbsbx.com/whatsapp_business/attachments/?mid=1', hosts), true);
    assert.equal(hostPermitido('https://scontent.xx.fbcdn.net/v/a.jpg', hosts), true);
    assert.equal(hostPermitido('http://lookaside.fbsbx.com/x', hosts), false);
    assert.equal(hostPermitido('https://lookaside.fbsbx.com.atacante.com/x', hosts), false);
    assert.equal(hostPermitido('https://evilfbcdn.net/x', hosts), false);
    assert.equal(hostPermitido('https://169.254.169.254/latest', hosts), false);
    assert.equal(hostPermitido('no es url', hosts), false);
  });
});

describe('utilidades', () => {
  test('Retry-After en segundos, en fecha HTTP, inválido y con tope de 10 minutos', () => {
    assert.equal(leerRetryAfter('3'), 3000);
    assert.equal(leerRetryAfter('Fri, 27 Nov 2026 15:00:10 GMT', Date.parse('2026-11-27T15:00:00Z')), 10_000);
    assert.equal(leerRetryAfter('cualquiera'), undefined);
    assert.equal(leerRetryAfter(null), undefined);
    assert.equal(leerRetryAfter('99999'), 600_000);
  });
  test('recortar no corta palabras, junta espacios y respeta acentos', () => {
    assert.equal(recortar('hola   mundo', 50), 'hola mundo');
    const r = recortar('Necesito un presupuesto para cambiar la cañería del baño', 30);
    assert.ok(r.length <= 30);
    assert.ok(r.endsWith('…'));
    assert.ok(!r.includes('cañe…'));
  });
  test('parsearAnalisis: JSON entre ```json, datos raros normalizados, tipo desconocido → otro', () => {
    const a = parsearAnalisis('Acá va:\n```json\n{"descripcion":"Comprobante de transferencia","tipo":"comprobante_pago","datos":{"monto":"$ 15.000","cuotas":3,"nota":null}}\n```');
    assert.equal(a.tipo, 'comprobante_pago');
    assert.deepEqual(a.datos, { monto: '$ 15.000', cuotas: '3' });
    assert.equal(parsearAnalisis('{"descripcion":"x","tipo":"inventado","datos":{}}').tipo, 'otro');
  });
  test('parsearAnalisis: sin JSON usa el texto; vacío es error transitorio', () => {
    assert.deepEqual(parsearAnalisis('Es una foto de una canilla rota'), { descripcion: 'Es una foto de una canilla rota', tipo: 'otro', datos: {} });
    assert.throws(() => parsearAnalisis('  '), (e: Error & { transitorio?: boolean }) => e.transitorio === true);
  });
  test('el logger tapa claves y tokens y recorta textos largos', () => {
    const log = loggerMudo();
    const valorFalso = 'EAAG-secreto';
    log.info('x', { token: valorFalso, apiKey: 'sk-1', texto: 'a'.repeat(1000), telefono: '549' });
    const l = JSON.parse(log.lineas[0]!);
    assert.equal(l.token, '***');
    assert.equal(l.apiKey, '***');
    assert.ok(l.texto.length < 310);
    assert.equal(l.telefono, '549');
    assert.ok(!log.lineas[0]!.includes('EAAG'));
  });
});

describe('configuración', () => {
  test('por defecto arranca en modo falso con límites de WhatsApp', () => {
    const c = cargarConfig({});
    assert.equal(c.MODO, 'falso');
    assert.equal(c.limites.imagen, 5 * 1024 * 1024);
    assert.equal(c.limites.audio, 16 * 1024 * 1024);
    assert.equal(c.VISION_MODELO, 'claude-haiku-5-5');
  });
  test('modo real exige las claves y dice cuáles faltan', () => {
    assert.throws(() => cargarConfig({ MODO: 'real' }), /WHATSAPP_TOKEN[\s\S]*OPENAI_API_KEY[\s\S]*ANTHROPIC_API_KEY/);
  });
  test('valores fuera de rango se rechazan (no se puede subir el límite de imagen por encima de 5 MB)', () => {
    assert.throws(() => cargarConfig({ MAX_MB_IMAGEN: '50' }), /MAX_MB_IMAGEN/);
    assert.throws(() => cargarConfig({ ADMIN_CLAVE: 'corta' }), /16 caracteres/);
    assert.throws(() => cargarConfig({ AGENTE_TELEFONO: '+54 9 11' }), /AGENTE_TELEFONO/);
  });
  test('variables vacías del .env toman el valor por defecto', () => {
    assert.equal(cargarConfig({ PORT: '', MODO: '' }).PORT, 3000);
  });
});
