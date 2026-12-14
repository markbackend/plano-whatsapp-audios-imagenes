// Formatos reales: archivos de test/fixtures (generados por scripts/generar-fixtures.ts y abiertos con los
// decodificadores de Windows) contra la detección por contenido, el multipart de OpenAI, el bloque de imagen de
// Claude, los límites de tamaño y las respuestas al cliente. Formatos según la doc oficial (ver ESTADO.json).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { ErrorProceso } from '../src/errores.ts';
import { ejemplos } from '../src/falsos.ts';
import type { Fetch } from '../src/http.ts';
import { AnalizadorClaude } from '../src/ia/analizador.ts';
import { TranscriptorOpenAI } from '../src/ia/transcriptor.ts';
import { contenidoCoincide, detectarTipo, formatoOpenAI } from '../src/medios/politica.ts';
import { crcOgg, FIXTURES } from '../scripts/generar-fixtures.ts';
import { AGENTE, aviso, CLIENTE, crearEntorno, type Entorno, msg, postWebhook } from './ayudante.ts';

const DIR = join(import.meta.dirname, 'fixtures');
const fx = (nombre: string) => readFileSync(join(DIR, nombre));

describe('archivos de prueba reales', () => {
  test('los de test/fixtures son exactamente los que arma el generador', () => {
    for (const [nombre, armar] of Object.entries(FIXTURES)) assert.deepEqual(fx(nombre), armar(), nombre);
  });

  test('nota de voz OGG/Opus: páginas con CRC válido, OpusHead mono a 48 kHz y fin de flujo', () => {
    const b = fx('nota-de-voz.ogg');
    let i = 0;
    const paginas: Buffer[] = [];
    while (i < b.length) {
      assert.equal(b.subarray(i, i + 4).toString('latin1'), 'OggS');
      const segmentos = b[i + 26]!;
      const cuerpo = b.subarray(i + 27, i + 27 + segmentos).reduce((s, x) => s + x, 0);
      const pagina = Buffer.from(b.subarray(i, i + 27 + segmentos + cuerpo));
      const crc = pagina.readUInt32LE(22);
      pagina.writeUInt32LE(0, 22);
      assert.equal(crcOgg(pagina), crc, `CRC de la página ${paginas.length}`);
      paginas.push(pagina);
      i += pagina.length;
    }
    assert.equal(paginas.length, 3);
    assert.equal(paginas[0]![5], 0x02); // inicio de flujo
    assert.equal(paginas[2]![5], 0x04); // fin de flujo
    assert.equal(paginas[0]!.subarray(28, 36).toString('latin1'), 'OpusHead');
    assert.equal(paginas[0]![37], 1); // un canal: Meta pide "mono input only"
    assert.equal(paginas[0]!.readUInt32LE(40), 48000);
  });
});

describe('detección por contenido (no por el MIME declarado)', () => {
  const casos: [string, string, string | undefined][] = [
    ['nota-de-voz.ogg', 'audio/ogg', 'opus'],
    ['audio-iphone.m4a', 'audio/mp4', 'mp4a'],
    ['android-amr.3gp', 'audio/mp4', 'amr'],
    ['audio.mp3', 'audio/mpeg', 'mp3'],
    ['audio-id3.mp3', 'audio/mpeg', 'mp3'],
    ['audio-suelto.aac', 'audio/aac', 'mp4a'],
    ['audio.amr', 'audio/amr', 'amr'],
    ['audio-wb.amr', 'audio/amr', 'amr-wb'],
    ['audio.wav', 'audio/wav', undefined],
  ];
  for (const [nombre, mime, codec] of casos) {
    test(`${nombre} → ${mime}${codec ? ` (${codec})` : ''}`, () => {
      const t = detectarTipo(fx(nombre));
      assert.equal(t?.mime, mime);
      assert.equal(t?.clase, 'audio');
      assert.equal(t?.codec, codec);
    });
  }

  test('imágenes: tipo, tamaño en píxeles y animación', () => {
    assert.deepEqual(detectarTipo(fx('foto.jpg')), { mime: 'image/jpeg', clase: 'imagen', ancho: 8, alto: 8 });
    assert.deepEqual(detectarTipo(fx('foto.png')), { mime: 'image/png', clase: 'imagen', ancho: 4, alto: 3 });
    assert.deepEqual(detectarTipo(fx('enorme-9000px.png')), { mime: 'image/png', clase: 'imagen', ancho: 9000, alto: 2 });
    assert.deepEqual(detectarTipo(fx('imagen.gif')), { mime: 'image/gif', clase: 'imagen', ancho: 1, alto: 1, animada: false });
    assert.deepEqual(detectarTipo(fx('imagen.webp')), { mime: 'image/webp', clase: 'imagen', ancho: 1, alto: 1, animada: false });
    assert.deepEqual(detectarTipo(fx('sticker-animado.webp')), { mime: 'image/webp', clase: 'imagen', ancho: 1, alto: 1, animada: true });
  });

  test('un AAC suelto (ADTS) ya no pasa por MP3: antes el control de "números mágicos" lo confundía', () => {
    assert.equal(contenidoCoincide('audio/mpeg', fx('audio-suelto.aac')), false);
    assert.equal(contenidoCoincide('audio/aac', fx('audio-suelto.aac')), true);
    assert.equal(contenidoCoincide('audio/aac', fx('audio.mp3')), false);
    assert.equal(contenidoCoincide('audio/ogg; codecs=opus', fx('nota-de-voz.ogg')), true);
    assert.equal(contenidoCoincide('image/jpeg', fx('foto.png')), false);
    assert.equal(detectarTipo(Buffer.from('MZ\x90\x00 programa')), null);
  });

  test('formatos para OpenAI: ogg, mp3, m4a y wav sí; AAC suelto, AMR y 3GP con AMR no', () => {
    const f = (n: string) => formatoOpenAI(detectarTipo(fx(n))!)?.extension ?? null;
    assert.equal(f('nota-de-voz.ogg'), 'ogg');
    assert.equal(f('audio.mp3'), 'mp3');
    assert.equal(f('audio-id3.mp3'), 'mp3');
    assert.equal(f('audio-iphone.m4a'), 'm4a');
    assert.equal(f('audio.wav'), 'wav');
    assert.equal(f('audio-suelto.aac'), null);
    assert.equal(f('audio.amr'), null);
    assert.equal(f('audio-wb.amr'), null);
    assert.equal(f('android-amr.3gp'), null);
  });
});

interface Llamada { url: string; init: RequestInit }
function fetchFalso(responder: () => Response) {
  const llamadas: Llamada[] = [];
  const f = (async (entrada: string | URL | Request, init: RequestInit = {}) => {
    llamadas.push({ url: String(entrada), init });
    return responder();
  }) as Fetch;
  return { f, llamadas };
}
const json = (cuerpo: unknown) => new Response(JSON.stringify(cuerpo), { status: 200, headers: { 'content-type': 'application/json' } });
const conMotivo = (motivo: string) => (e: unknown) => e instanceof ErrorProceso && !e.transitorio && e.motivo === motivo;

describe('OpenAI: el archivo viaja con la extensión de su contenido real', () => {
  const t = (f: Fetch) => new TranscriptorOpenAI({ apiKey: 'sk-prueba', modelo: 'gpt-transcribe', url: 'https://api.openai.com/v1', timeoutMs: 2000, fetch: f });
  const casos: [string, string, string, string][] = [
    // archivo, MIME que declaró WhatsApp, nombre esperado, tipo esperado
    ['nota-de-voz.ogg', 'audio/ogg; codecs=opus', 'audio.ogg', 'audio/ogg'],
    ['audio-iphone.m4a', 'audio/mp4', 'audio.m4a', 'audio/mp4'],
    ['audio-iphone.m4a', 'audio/mpeg', 'audio.m4a', 'audio/mp4'], // declarado mal: manda el contenido
    ['audio-iphone.m4a', 'audio/aac', 'audio.m4a', 'audio/mp4'],
    ['audio.mp3', 'audio/mpeg', 'audio.mp3', 'audio/mpeg'],
    ['audio-id3.mp3', 'audio/mpeg', 'audio.mp3', 'audio/mpeg'],
    ['audio.mp3', 'audio/mp4', 'audio.mp3', 'audio/mpeg'],
  ];
  for (const [archivo, declarado, nombre, tipo] of casos) {
    test(`${archivo} declarado ${declarado} → ${nombre}`, async () => {
      const { f, llamadas } = fetchFalso(() => json({ text: 'hola' }));
      await t(f).transcribir({ bytes: fx(archivo), mime: declarado });
      const archivoEnviado = (llamadas[0]!.init.body as FormData).get('file') as File;
      assert.equal(archivoEnviado.name, nombre);
      assert.equal(archivoEnviado.type, tipo);
      assert.equal(archivoEnviado.size, fx(archivo).length);
    });
  }

  for (const [archivo, declarado] of [['audio-suelto.aac', 'audio/aac'], ['audio.amr', 'audio/amr'], ['android-amr.3gp', 'audio/mp4']]) {
    test(`${archivo} (${declarado}): OpenAI no lo acepta → error permanente sin llamar a la API`, async () => {
      const { f, llamadas } = fetchFalso(() => json({ text: 'no debería' }));
      await assert.rejects(t(f).transcribir({ bytes: fx(archivo!), mime: declarado! }), conMotivo('formato_no_soportado'));
      assert.equal(llamadas.length, 0);
    });
  }

  test('más de 25 MB (límite de OpenAI) → muy_grande sin llamar a la API', async () => {
    const { f, llamadas } = fetchFalso(() => json({ text: 'x' }));
    const grande = Buffer.concat([fx('audio.mp3'), Buffer.alloc(25 * 1024 * 1024)]);
    await assert.rejects(t(f).transcribir({ bytes: grande, mime: 'audio/mpeg' }), conMotivo('muy_grande'));
    assert.equal(llamadas.length, 0);
  });
});

describe('Claude: media_type según el contenido y límites de imagen', () => {
  const c = (f: Fetch) => new AnalizadorClaude({
    apiKey: 'sk-ant-prueba', modelo: 'claude-haiku-5-5', url: 'https://api.anthropic.com/v1', version: '2026-10-21',
    maxTokens: 800, timeoutMs: 2000, negocio: 'Ferretería', fetch: f,
  });
  const respuesta = () => json({ content: [{ type: 'text', text: '{"descripcion":"Foto","tipo":"otro","datos":{}}' }] });
  const mediaType = (l: Llamada[]) => JSON.parse(String(l[0]!.init.body)).messages[0].content[0].source.media_type;

  for (const [archivo, declarado, esperado] of [
    ['foto.jpg', 'image/jpeg', 'image/jpeg'], ['foto.png', 'image/png', 'image/png'],
    ['foto.png', 'image/jpeg', 'image/png'], // PNG declarado JPEG: viaja como PNG
    ['imagen.webp', 'image/webp', 'image/webp'], ['imagen.gif', 'image/jpeg', 'image/gif'],
    ['sticker-animado.webp', 'image/webp', 'image/webp'], // Claude usa el primer cuadro
  ]) {
    test(`${archivo} declarado ${declarado} → ${esperado}`, async () => {
      const { f, llamadas } = fetchFalso(respuesta);
      await c(f).analizarImagen({ bytes: fx(archivo!), mime: declarado! });
      assert.equal(mediaType(llamadas), esperado);
    });
  }

  test('imagen de 9000 px de lado (Claude acepta hasta 8000) → dimensiones, sin llamar a la API', async () => {
    const { f, llamadas } = fetchFalso(respuesta);
    await assert.rejects(c(f).analizarImagen({ bytes: fx('enorme-9000px.png'), mime: 'image/png' }), conMotivo('dimensiones'));
    assert.equal(llamadas.length, 0);
  });

  test('más de 10 MB en base64 (límite de Claude por imagen) → muy_grande', async () => {
    const { f, llamadas } = fetchFalso(respuesta);
    const grande = Buffer.concat([fx('foto.jpg'), Buffer.alloc(8 * 1024 * 1024)]);
    await assert.rejects(c(f).analizarImagen({ bytes: grande, mime: 'image/jpeg' }), conMotivo('muy_grande'));
    assert.equal(llamadas.length, 0);
  });
});

describe('flujo completo con archivos reales', () => {
  let e: Entorno;
  beforeEach(async () => { e = await crearEntorno(); });
  afterEach(async () => { await e.cerrar(); });
  const alCliente = () => e.whatsapp.enviados.filter((m) => m.para === CLIENTE).map((m) => m.texto);
  async function mandar(...mensajes: Record<string, unknown>[]) {
    const r = await postWebhook(e.url, aviso(mensajes));
    assert.equal(r.status, 200);
    return e.procesar();
  }

  test('nota de voz OGG/Opus real → se transcribe como audio.ogg', async () => {
    const sha = e.whatsapp.subir('A-OGG', fx('nota-de-voz.ogg'), 'audio/ogg');
    await mandar(msg.audio('A-OGG', sha));
    assert.deepEqual(e.transcriptor.ultimoFormato, { extension: 'ogg', mime: 'audio/ogg' });
    assert.match(alCliente()[0]!, /^Escuché tu audio/);
  });

  test('audio de iPhone declarado audio/mpeg pero que es M4A → se manda como m4a (antes se rechazaba)', async () => {
    e.whatsapp.subir('A-M4A', fx('audio-iphone.m4a'), 'audio/mpeg');
    await mandar(msg.audio('A-M4A', undefined, false, 'audio/mpeg'));
    assert.deepEqual(e.transcriptor.ultimoFormato, { extension: 'm4a', mime: 'audio/mp4' });
    assert.match(alCliente()[0]!, /^Escuché tu audio/);
  });

  for (const [archivo, mime] of [['audio-suelto.aac', 'audio/aac'], ['audio.amr', 'audio/amr']]) {
    test(`${archivo} (${mime}, lo acepta WhatsApp pero no OpenAI) → pide nota de voz y pasa a una persona`, async () => {
      e.whatsapp.subir('A-X', fx(archivo!), mime!);
      await mandar(msg.audio('A-X', undefined, false, mime));
      assert.equal(e.transcriptor.llamadas, 0);
      assert.equal(alCliente()[0], 'No puedo escuchar ese formato de audio. ¿Me mandás una nota de voz (manteniendo apretado el micrófono) o me escribís lo que necesitás?');
      const [der] = e.almacen.derivaciones('pendiente', 1);
      assert.match(e.asistente.resumen(der!), /Audio no procesado \(formato no soportado, audio\/(aac|amr)\)/);
      assert.equal(e.whatsapp.enviados.filter((m) => m.para === AGENTE).length, 1);
    });
  }

  test('audio de más de MAX_MB_AUDIO (16 MB) → no se transcribe y se dice el máximo', async () => {
    e.whatsapp.subir('A-G', Buffer.concat([fx('nota-de-voz.ogg'), Buffer.alloc(17 * 1024 * 1024)]), 'audio/ogg');
    await mandar(msg.audio('A-G'));
    assert.equal(e.transcriptor.llamadas, 0);
    assert.match(alCliente()[0]!, /^El audio es muy pesado para procesarlo \(máximo 16,0 MB\)/);
  });

  test('foto PNG declarada JPEG → se analiza como PNG', async () => {
    e.whatsapp.subir('I-PNG', fx('foto.png'), 'image/jpeg');
    await mandar(msg.imagen('I-PNG'));
    assert.equal(e.analizador.ultimoTipo, 'image/png');
    assert.match(alCliente()[0]!, /^Vi tu imagen/);
  });

  test('imagen de 9000 px mandada como documento → mensaje claro con el máximo en píxeles', async () => {
    e.whatsapp.subir('D-G', fx('enorme-9000px.png'), 'image/png');
    await mandar(msg.documento('D-G', 'plano.png', 'image/png'));
    assert.equal(e.analizador.llamadas, 0);
    assert.match(alCliente()[0]!, /demasiado grande en píxeles para procesarlo \(máximo 8000 x 8000\)/);
  });

  test('sticker animado (webp): no se baja, no llama a la IA y no abre un chat', async () => {
    e.whatsapp.subir('S-1', fx('sticker-animado.webp'), 'image/webp');
    await mandar(msg.sticker('S-1'));
    assert.equal(e.whatsapp.llamadas, 0);
    assert.equal(e.analizador.llamadas, 0);
    assert.deepEqual(alCliente(), []);
    assert.equal(e.almacen.derivaciones('pendiente', 1).length, 0);
  });

  test('audio declarado que en realidad es una foto → no llega a la IA', async () => {
    e.whatsapp.subir('A-FOTO', fx('foto.jpg'), 'audio/mpeg');
    await mandar(msg.audio('A-FOTO', undefined, false, 'audio/mpeg'));
    assert.equal(e.transcriptor.llamadas, 0);
    assert.match(alCliente()[0]!, /No pude abrir ese audio/);
  });

  test('los ejemplos de la demo siguen pasando', () => {
    assert.equal(detectarTipo(ejemplos.notaDeVoz('x'))?.mime, 'audio/ogg');
    assert.equal(detectarTipo(ejemplos.jpeg('x'))?.mime, 'image/jpeg');
    assert.equal(detectarTipo(ejemplos.png('x'))?.mime, 'image/png');
    assert.equal(detectarTipo(ejemplos.pdf('x'))?.mime, 'application/pdf');
  });
});
