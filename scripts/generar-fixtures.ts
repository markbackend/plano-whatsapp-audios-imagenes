// Genera los archivos reales de prueba de test/fixtures/ con Node puro (sin ffmpeg ni paquetes extra).
// Cada archivo sigue la especificación de su formato (contenedor, cabeceras, CRC, cajas) y lleva silencio o
// píxeles grises: son chicos (menos de 3 KB) pero un reproductor o visor real los abre.
//   node scripts/generar-fixtures.ts
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';

const DIR = join(import.meta.dirname, '..', 'test', 'fixtures');

const u8 = (...x: number[]) => Buffer.from(x);
const u16be = (n: number) => { const b = Buffer.alloc(2); b.writeUInt16BE(n); return b; };
const u32be = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32BE(n >>> 0); return b; };
const u16le = (n: number) => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; };
const u24le = (n: number) => u8(n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff);
const u32le = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; };
const txt = (s: string) => Buffer.from(s, 'latin1');
const cat = (...p: Buffer[]) => Buffer.concat(p);

// ---------------- OGG / Opus (nota de voz de WhatsApp: audio/ogg; codecs=opus, mono) ----------------

/** CRC de Ogg: polinomio 0x04C11DB7, sin reflejar, valor inicial 0 (RFC 3533). */
export function crcOgg(b: Buffer): number {
  let crc = 0;
  for (const byte of b) {
    crc ^= byte << 24;
    for (let i = 0; i < 8; i++) crc = crc & 0x80000000 ? (crc << 1) ^ 0x04c11db7 : crc << 1;
  }
  return crc >>> 0;
}

function paginaOgg(paquetes: Buffer[], tipo: number, granulo: bigint, secuencia: number): Buffer {
  const lacing: number[] = [];
  for (const p of paquetes) {
    let n = p.length;
    while (n >= 255) { lacing.push(255); n -= 255; }
    lacing.push(n);
  }
  const g = Buffer.alloc(8);
  g.writeBigInt64LE(granulo);
  const cab = cat(txt('OggS'), u8(0, tipo), g, u32le(0x4d41524b), u32le(secuencia), u32le(0), u8(lacing.length), u8(...lacing));
  const pagina = cat(cab, ...paquetes);
  pagina.writeUInt32LE(crcOgg(pagina), 22);
  return pagina;
}

function oggOpus(): Buffer {
  const head = cat(txt('OpusHead'), u8(1, 1), u16le(312), u32le(48000), u16le(0), u8(0)); // v1, mono, pre-skip 312
  const vendor = txt('plano-whatsapp-audios-imagenes');
  const tags = cat(txt('OpusTags'), u32le(vendor.length), vendor, u32le(0));
  // TOC 0xF8 = config 31 (CELT 20 ms banda completa), mono, 1 cuadro; 0xFF 0xFE = cuadro de silencio.
  const silencio = Array.from({ length: 25 }, () => u8(0xf8, 0xff, 0xfe)); // 25 x 20 ms = 0,5 s
  return cat(
    paginaOgg([head], 0x02, 0n, 0),
    paginaOgg([tags], 0x00, 0n, 1),
    paginaOgg(silencio, 0x04, BigInt(25 * 960), 2),
  );
}

// ---------------- MP4 / M4A (audio de iPhone o archivo de audio reenviado: audio/mp4) ----------------

const caja = (tipo: string, ...c: Buffer[]) => { const cuerpo = cat(...c); return cat(u32be(8 + cuerpo.length), txt(tipo), cuerpo); };
const cajaFull = (tipo: string, version: number, flags: number, ...c: Buffer[]) => caja(tipo, u8(version), u8((flags >> 16) & 0xff, (flags >> 8) & 0xff, flags & 0xff), ...c);
const MATRIZ = cat(u32be(0x10000), u32be(0), u32be(0), u32be(0), u32be(0x10000), u32be(0), u32be(0), u32be(0), u32be(0x40000000));
const desc = (tag: number, ...c: Buffer[]) => { const cuerpo = cat(...c); return cat(u8(tag, cuerpo.length), cuerpo); };

/** AAC-LC mono vacío: SCE con max_sfb=0 (sin espectro) + ID_END = 29 bits en 0 y luego 111. */
const CUADRO_AAC = u8(0x00, 0x00, 0x00, 0x07);

function mp4Audio(marca: string, compatibles: string[], entrada: Buffer, muestras: Buffer[], escala: number, duracionMuestra: number): Buffer {
  const ftyp = caja('ftyp', txt(marca), u32be(0), ...compatibles.map(txt));
  const duracion = muestras.length * duracionMuestra;
  const armarMoov = (offsetDatos: number) => caja('moov',
    cajaFull('mvhd', 0, 0, u32be(0), u32be(0), u32be(escala), u32be(duracion), u32be(0x10000), u16be(0x100), Buffer.alloc(10), MATRIZ, Buffer.alloc(24), u32be(2)),
    caja('trak',
      cajaFull('tkhd', 0, 7, u32be(0), u32be(0), u32be(1), u32be(0), u32be(duracion), Buffer.alloc(8), u16be(0), u16be(0), u16be(0x100), u16be(0), MATRIZ, u32be(0), u32be(0)),
      caja('mdia',
        cajaFull('mdhd', 0, 0, u32be(0), u32be(0), u32be(escala), u32be(duracion), u16be(0x55c4), u16be(0)), // idioma 'und'
        cajaFull('hdlr', 0, 0, u32be(0), txt('soun'), Buffer.alloc(12), txt('SoundHandler\0')),
        caja('minf',
          cajaFull('smhd', 0, 0, u16be(0), u16be(0)),
          caja('dinf', cajaFull('dref', 0, 0, u32be(1), cajaFull('url ', 0, 1))),
          caja('stbl',
            cajaFull('stsd', 0, 0, u32be(1), entrada),
            cajaFull('stts', 0, 0, u32be(1), u32be(muestras.length), u32be(duracionMuestra)),
            cajaFull('stsc', 0, 0, u32be(1), u32be(1), u32be(muestras.length), u32be(1)),
            cajaFull('stsz', 0, 0, u32be(0), u32be(muestras.length), ...muestras.map((m) => u32be(m.length))),
            cajaFull('stco', 0, 0, u32be(1), u32be(offsetDatos)),
          ),
        ),
      ),
    ),
  );
  const largoMoov = armarMoov(0).length;
  const moov = armarMoov(ftyp.length + largoMoov + 8);
  return cat(ftyp, moov, caja('mdat', ...muestras));
}

function m4a(): Buffer {
  // AudioSpecificConfig: objeto 2 (AAC-LC), frecuencia índice 4 (44100), 1 canal → 0x12 0x08
  const esds = cajaFull('esds', 0, 0, desc(0x03, u16be(1), u8(0),
    desc(0x04, u8(0x40, 0x15), u8(0, 0, 0), u32be(64000), u32be(64000), desc(0x05, u8(0x12, 0x08))),
    desc(0x06, u8(0x02))));
  const mp4a = caja('mp4a', Buffer.alloc(6), u16be(1), Buffer.alloc(8), u16be(1), u16be(16), u16be(0), u16be(0), u32be(44100 << 16 >>> 0), esds);
  return mp4Audio('M4A ', ['M4A ', 'isom', 'mp42'], mp4a, Array.from({ length: 20 }, () => CUADRO_AAC), 44100, 1024);
}

function tresGpAmr(): Buffer {
  // .3gp de grabadora de Android: AMR-NB dentro de MP4. Muestras = cuadros NO_DATA (0x7C).
  const damr = caja('damr', txt('plan'), u8(0), u16be(0x81ff), u8(0), u8(1));
  const samr = caja('samr', Buffer.alloc(6), u16be(1), Buffer.alloc(8), u16be(1), u16be(16), u16be(0), u16be(0), u32be(8000 << 16 >>> 0), damr);
  return mp4Audio('3gp4', ['3gp4', 'isom'], samr, Array.from({ length: 25 }, () => u8(0x7c)), 8000, 160);
}

// ---------------- MP3, AAC suelto (ADTS), AMR, WAV ----------------

/** MPEG-1 capa III, 128 kbps, 44,1 kHz, mono: cuadro de 417 bytes; side info en 0 = silencio. */
function mp3(conId3: boolean): Buffer {
  const cuadro = cat(u8(0xff, 0xfb, 0x90, 0xc0), Buffer.alloc(417 - 4));
  const cuadros = Array.from({ length: 5 }, () => cuadro);
  if (!conId3) return cat(...cuadros);
  const titulo = cat(u8(3), txt('Prueba'));
  const tit2 = cat(txt('TIT2'), u32be(titulo.length), u16be(0), titulo); // ID3v2.3: tamaño normal
  const largo = tit2.length;
  const syncsafe = u8((largo >> 21) & 0x7f, (largo >> 14) & 0x7f, (largo >> 7) & 0x7f, largo & 0x7f);
  return cat(txt('ID3'), u8(3, 0, 0), syncsafe, tit2, ...cuadros);
}

function adts(): Buffer {
  const largo = 7 + CUADRO_AAC.length;
  // FFF1: MPEG-4, capa 00, sin CRC | 0x50: perfil LC, 44100, canal 1 | largo del cuadro y buffer 0x7FF
  const cab = u8(0xff, 0xf1, 0x50, 0x40 | (largo >> 11), (largo >> 3) & 0xff, ((largo & 7) << 5) | 0x1f, 0xfc);
  return cat(...Array.from({ length: 20 }, () => cat(cab, CUADRO_AAC)));
}

const amrNb = () => cat(txt('#!AMR\n'), Buffer.alloc(25, 0x7c)); // RFC 4867: cuadros NO_DATA (FT=15, Q=1)
const amrWb = () => cat(txt('#!AMR-WB\n'), Buffer.alloc(25, 0x7c));

function wav(): Buffer {
  const datos = Buffer.alloc(1600); // 0,1 s de silencio, 8 kHz, 16 bits, mono
  const fmt = cat(txt('fmt '), u32le(16), u16le(1), u16le(1), u32le(8000), u32le(16000), u16le(2), u16le(16));
  return cat(txt('RIFF'), u32le(4 + fmt.length + 8 + datos.length), txt('WAVE'), fmt, txt('data'), u32le(datos.length), datos);
}

// ---------------- Imágenes ----------------

function crc32(b: Buffer): number {
  let c = ~0;
  for (const byte of b) {
    c ^= byte;
    for (let i = 0; i < 8; i++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
  }
  return ~c >>> 0;
}

function png(ancho: number, alto: number, color: 0 | 2): Buffer {
  const chunk = (tipo: string, d: Buffer) => cat(u32be(d.length), txt(tipo), d, u32be(crc32(cat(txt(tipo), d))));
  const bpp = color === 2 ? 3 : 1;
  const fila = cat(u8(0), Buffer.alloc(ancho * bpp, 0x80));
  const crudo = cat(...Array.from({ length: alto }, () => fila));
  return cat(u8(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a),
    chunk('IHDR', cat(u32be(ancho), u32be(alto), u8(8, color, 0, 0, 0))),
    chunk('IDAT', deflateSync(crudo)), chunk('IEND', Buffer.alloc(0)));
}

/** JPEG baseline de 8x8 gris: un bloque con DC=0 y fin de bloque; tablas de Huffman de un solo código. */
function jpeg(): Buffer {
  const seg = (marca: number, d: Buffer) => cat(u8(0xff, marca), u16be(d.length + 2), d);
  const unCodigo = (clase: number) => seg(0xc4, cat(u8(clase), u8(1, ...Array(15).fill(0)), u8(0)));
  return cat(u8(0xff, 0xd8),
    seg(0xe0, cat(txt('JFIF\0'), u8(1, 1, 0), u16be(1), u16be(1), u8(0, 0))),
    seg(0xdb, cat(u8(0), Buffer.alloc(64, 1))),
    seg(0xc0, cat(u8(8), u16be(8), u16be(8), u8(1, 1, 0x11, 0))),
    unCodigo(0x00), unCodigo(0x10),
    seg(0xda, u8(1, 1, 0x00, 0, 63, 0)),
    u8(0x3f), // DC '0' + EOB '0' y relleno con unos
    u8(0xff, 0xd9));
}

const gif = () => u8(0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 1, 0, 1, 0, 0x80, 0, 0, 0xff, 0xff, 0xff, 0, 0, 0,
  0x21, 0xf9, 4, 1, 0, 0, 0, 0, 0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, 0x44, 1, 0, 0x3b);

/** VP8L 1x1: cinco códigos "simples" de un símbolo (verde, rojo, azul = 0; alfa = 255): 0 bits por píxel. */
function vp8l1x1(): Buffer {
  const bits = [0, 0, 0, // sin transformaciones, sin caché de color, sin meta códigos
    1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, // verde, rojo, azul: símbolo 0
    1, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1, // alfa: símbolo de 8 bits = 255
    1, 0, 0, 0]; // distancia
  const datos = Buffer.alloc(Math.ceil(bits.length / 8));
  bits.forEach((b, i) => { if (b) datos[i >> 3]! |= 1 << (i & 7); });
  return cat(u8(0x2f), u32le(0), datos); // firma, ancho-1 = alto-1 = 0, sin alfa declarado, versión 0
}

const chunkRiff = (tipo: string, d: Buffer) => cat(txt(tipo), u32le(d.length), d, d.length % 2 ? u8(0) : Buffer.alloc(0));
const riffWebp = (...chunks: Buffer[]) => { const c = cat(txt('WEBP'), ...chunks); return cat(txt('RIFF'), u32le(c.length), c); };

const webpEstatica = () => riffWebp(chunkRiff('VP8L', vp8l1x1()));

/** Sticker animado de WhatsApp: VP8X con bandera de animación, ANIM y dos cuadros ANMF. */
function webpAnimada(): Buffer {
  const vp8x = cat(u8(0x02 | 0x10), u8(0, 0, 0), u24le(0), u24le(0)); // animación + alfa, lienzo 1x1
  const anim = cat(u32le(0), u16le(0)); // fondo transparente, repetir siempre
  const cuadro = () => chunkRiff('ANMF', cat(u24le(0), u24le(0), u24le(0), u24le(0), u24le(100), u8(0), chunkRiff('VP8L', vp8l1x1())));
  return riffWebp(chunkRiff('VP8X', vp8x), chunkRiff('ANIM', anim), cuadro(), cuadro());
}

export const FIXTURES: Record<string, () => Buffer> = {
  'nota-de-voz.ogg': oggOpus,
  'audio-iphone.m4a': m4a,
  'android-amr.3gp': tresGpAmr,
  'audio.mp3': () => mp3(false),
  'audio-id3.mp3': () => mp3(true),
  'audio-suelto.aac': adts,
  'audio.amr': amrNb,
  'audio-wb.amr': amrWb,
  'audio.wav': wav,
  'foto.jpg': jpeg,
  'foto.png': () => png(4, 3, 2),
  'enorme-9000px.png': () => png(9000, 2, 0),
  'imagen.gif': gif,
  'imagen.webp': webpEstatica,
  'sticker-animado.webp': webpAnimada,
};

if (process.argv[1] && import.meta.filename === process.argv[1]) {
  mkdirSync(DIR, { recursive: true });
  for (const [nombre, armar] of Object.entries(FIXTURES)) {
    const b = armar();
    writeFileSync(join(DIR, nombre), b);
    console.log(`${nombre.padEnd(22)} ${String(b.length).padStart(6)} bytes`);
  }
}
