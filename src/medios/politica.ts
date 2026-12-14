// Qué archivos se aceptan, con qué tamaño, y control de que el contenido sea lo que dice ser.
import { createHash } from 'node:crypto';
import type { Limites } from '../config.ts';

const MB_EXACTO = 1024 * 1024;

export type Clase = 'audio' | 'imagen' | 'pdf' | 'otro_documento';

const AUDIO = new Set(['audio/ogg', 'audio/mpeg', 'audio/mp4', 'audio/aac', 'audio/amr']);
const IMAGEN = new Set(['image/jpeg', 'image/png', 'image/webp']);
const DOCUMENTOS = new Set([
  'text/plain',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
]);

/** "audio/ogg; codecs=opus" → "audio/ogg" */
export function mimeBase(mime: string): string {
  return (mime.split(';')[0] ?? '').trim().toLowerCase();
}

/** Clase del archivo según el tipo de mensaje y el MIME declarado. null = no se procesa. */
export function clasificar(tipoMensaje: string, mime: string): Clase | null {
  const base = mimeBase(mime);
  if (tipoMensaje === 'audio' && AUDIO.has(base)) return 'audio';
  if (tipoMensaje === 'image' && IMAGEN.has(base)) return 'imagen';
  if (tipoMensaje === 'document') {
    if (base === 'application/pdf') return 'pdf';
    if (DOCUMENTOS.has(base)) return 'otro_documento';
    // Una foto mandada "como documento" (para no perder calidad) se trata como imagen.
    if (IMAGEN.has(base)) return 'imagen';
  }
  return null;
}

export function limitePara(clase: Clase, limites: Limites): number {
  if (clase === 'audio') return limites.audio;
  if (clase === 'imagen') return limites.imagen;
  if (clase === 'pdf') return limites.pdf;
  return 0; // otros documentos no se descargan: los revisa una persona
}

const empieza = (b: Buffer, bytes: number[], desde = 0) => bytes.every((x, i) => b[desde + i] === x);
const ascii = (b: Buffer, texto: string, desde = 0) => b.subarray(desde, desde + texto.length).toString('latin1') === texto;

/** Lo que el archivo ES según sus bytes (no según el MIME que declaró WhatsApp). */
export interface TipoReal {
  mime: string; // audio/ogg, audio/mpeg, audio/mp4, audio/aac (ADTS), audio/amr, audio/wav, audio/flac, audio/webm, image/*, application/pdf
  clase: 'audio' | 'imagen' | 'pdf';
  /** Códec de audio cuando se puede leer: opus, vorbis, mp4a, amr, amr-wb, alac. */
  codec?: string;
  animada?: boolean; // WebP o GIF con más de un cuadro
  ancho?: number;
  alto?: number;
}

const u16be = (b: Buffer, i: number) => ((b[i] ?? 0) << 8) | (b[i + 1] ?? 0);
const u32be = (b: Buffer, i: number) => (i + 4 <= b.length ? b.readUInt32BE(i) : 0);
const u24le = (b: Buffer, i: number) => (b[i] ?? 0) | ((b[i + 1] ?? 0) << 8) | ((b[i + 2] ?? 0) << 16);

/** Cabecera de un cuadro MPEG de audio: 'mp3' (capa I-III) o 'adts' (AAC suelto, capa 00). */
function cuadroMpeg(b: Buffer, i: number): 'mp3' | 'adts' | null {
  if (b[i] !== 0xff || ((b[i + 1] ?? 0) & 0xe0) !== 0xe0) return null;
  const segundo = b[i + 1] ?? 0;
  if ((segundo & 0x16) === 0x10) return 'adts'; // sync de 12 bits, capa 00
  if ((segundo & 0x06) !== 0 && (segundo & 0x18) !== 0x08) return 'mp3'; // capa != 00 y versión válida
  return null;
}

/** Recorre las cajas de un MP4/M4A/3GP buscando el códec de audio (stsd). */
function codecMp4(b: Buffer): string | undefined {
  const contenedores = new Set(['moov', 'trak', 'mdia', 'minf', 'stbl']);
  const recorrer = (desde: number, hasta: number, nivel: number): string | undefined => {
    let i = desde;
    while (i + 8 <= hasta && nivel < 8) {
      let largo = u32be(b, i);
      const tipo = b.subarray(i + 4, i + 8).toString('latin1');
      if (largo === 1) largo = Number(b.readBigUInt64BE(i + 8));
      if (largo === 0) largo = hasta - i;
      if (largo < 8) return undefined;
      const fin = Math.min(i + largo, hasta);
      if (tipo === 'stsd') return b.subarray(i + 20, i + 24).toString('latin1'); // primera entrada
      if (contenedores.has(tipo)) {
        const r = recorrer(i + 8, fin, nivel + 1);
        if (r) return r;
      }
      i += largo;
    }
    return undefined;
  };
  const crudo = recorrer(0, b.length, 0);
  if (!crudo) return undefined;
  return ({ mp4a: 'mp4a', samr: 'amr', sawb: 'amr-wb', alac: 'alac', Opus: 'opus', '.mp3': 'mp3' } as Record<string, string>)[crudo] ?? crudo.trim();
}

function dimensionesJpeg(b: Buffer): { ancho: number; alto: number } | undefined {
  let i = 2;
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) return undefined;
    const marca = b[i + 1] ?? 0;
    if (marca === 0xd8 || (marca >= 0xd0 && marca <= 0xd7) || marca === 0x01) { i += 2; continue; }
    const largo = u16be(b, i + 2);
    // SOF0..SOF15 salvo DHT (C4), JPG (C8) y DAC (CC)
    if (marca >= 0xc0 && marca <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marca)) {
      return { alto: u16be(b, i + 5), ancho: u16be(b, i + 7) };
    }
    if (marca === 0xda || largo < 2) return undefined;
    i += 2 + largo;
  }
  return undefined;
}

function infoWebp(b: Buffer): Pick<TipoReal, 'ancho' | 'alto' | 'animada'> {
  const chunk = b.subarray(12, 16).toString('latin1');
  if (chunk === 'VP8X') {
    return { animada: ((b[20] ?? 0) & 0x02) !== 0, ancho: u24le(b, 24) + 1, alto: u24le(b, 27) + 1 };
  }
  if (chunk === 'VP8L' && b[20] === 0x2f && b.length >= 25) {
    const v = b.readUInt32LE(21);
    return { animada: false, ancho: (v & 0x3fff) + 1, alto: ((v >>> 14) & 0x3fff) + 1 };
  }
  if (chunk === 'VP8 ' && b.length >= 30 && b[23] === 0x9d && b[24] === 0x01 && b[25] === 0x2a) {
    return { animada: false, ancho: b.readUInt16LE(26) & 0x3fff, alto: b.readUInt16LE(28) & 0x3fff };
  }
  return { animada: false };
}

/** GIF animado: extensión NETSCAPE2.0 (repetición) o más de un bloque de control de cuadro. */
function gifAnimado(b: Buffer): boolean {
  if (b.includes(Buffer.from('NETSCAPE2.0', 'latin1'))) return true;
  const control = Buffer.from([0x21, 0xf9, 0x04]);
  const primero = b.indexOf(control);
  return primero >= 0 && b.indexOf(control, primero + 3) >= 0;
}

/** Detecta el tipo real por contenido (números mágicos y estructura). null = no es nada que se procese. */
export function detectarTipo(b: Buffer): TipoReal | null {
  if (b.length < 4) return null;
  if (ascii(b, '%PDF-')) return { mime: 'application/pdf', clase: 'pdf' };
  if (empieza(b, [0xff, 0xd8, 0xff])) return { mime: 'image/jpeg', clase: 'imagen', ...dimensionesJpeg(b) };
  if (empieza(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    const ihdr = ascii(b, 'IHDR', 12) && b.length >= 24;
    return { mime: 'image/png', clase: 'imagen', ...(ihdr ? { ancho: u32be(b, 16), alto: u32be(b, 20) } : {}) };
  }
  if (ascii(b, 'GIF87a') || ascii(b, 'GIF89a')) {
    return { mime: 'image/gif', clase: 'imagen', ancho: b.readUInt16LE(6), alto: b.readUInt16LE(8), animada: gifAnimado(b) };
  }
  if (ascii(b, 'RIFF') && ascii(b, 'WEBP', 8)) return { mime: 'image/webp', clase: 'imagen', ...infoWebp(b) };
  if (ascii(b, 'RIFF') && ascii(b, 'WAVE', 8)) return { mime: 'audio/wav', clase: 'audio' };
  if (ascii(b, 'OggS')) {
    const codec = ascii(b, 'OpusHead', 28) ? 'opus' : ascii(b, '\x01vorbis', 28) ? 'vorbis' : undefined;
    return { mime: 'audio/ogg', clase: 'audio', ...(codec ? { codec } : {}) };
  }
  if (ascii(b, '#!AMR-WB\n')) return { mime: 'audio/amr', clase: 'audio', codec: 'amr-wb' };
  if (ascii(b, '#!AMR')) return { mime: 'audio/amr', clase: 'audio', codec: 'amr' };
  if (ascii(b, 'fLaC')) return { mime: 'audio/flac', clase: 'audio' };
  if (empieza(b, [0x1a, 0x45, 0xdf, 0xa3])) return { mime: 'audio/webm', clase: 'audio' };
  if (ascii(b, 'ftyp', 4)) {
    const codec = codecMp4(b);
    return { mime: 'audio/mp4', clase: 'audio', ...(codec ? { codec } : {}) };
  }
  let i = 0;
  if (ascii(b, 'ID3')) {
    if (b.length < 10) return { mime: 'audio/mpeg', clase: 'audio' };
    // Etiqueta ID3v2: 10 bytes + tamaño "syncsafe" (7 bits por byte). Detrás viene el primer cuadro.
    i = 10 + (((b[6]! & 0x7f) << 21) | ((b[7]! & 0x7f) << 14) | ((b[8]! & 0x7f) << 7) | (b[9]! & 0x7f));
    if (i + 2 > b.length) return { mime: 'audio/mpeg', clase: 'audio' }; // etiqueta cortada: se asume MP3
  }
  const cuadro = cuadroMpeg(b, i);
  if (cuadro === 'adts') return { mime: 'audio/aac', clase: 'audio', codec: 'mp4a' };
  if (cuadro === 'mp3') return { mime: 'audio/mpeg', clase: 'audio', codec: 'mp3' };
  return null;
}

/** El contenido es exactamente del tipo declarado (un .exe renombrado a .jpg no pasa). */
export function contenidoCoincide(mime: string, b: Buffer): boolean {
  return detectarTipo(b)?.mime === mimeBase(mime);
}

/** Clase según el contenido; null si el contenido no es de la clase declarada. Un audio declarado mp3 que en
 *  realidad es m4a se acepta (es audio igual) y se manda con su tipo real. */
export function tipoSegunContenido(clase: Clase, b: Buffer): TipoReal | null {
  const real = detectarTipo(b);
  return real && real.clase === clase ? real : null;
}

/** Formatos que acepta la transcripción de OpenAI (decide por la extensión del nombre del archivo):
 *  flac, mp3, mp4, mpeg, mpga, m4a, ogg, wav, webm; hasta 25 MB. AAC suelto (ADTS) y AMR no están. */
export const MAX_BYTES_OPENAI = 25 * MB_EXACTO;
export function formatoOpenAI(t: Pick<TipoReal, 'mime' | 'codec'>): { extension: string; mime: string } | null {
  switch (mimeBase(t.mime)) {
    case 'audio/ogg': return { extension: 'ogg', mime: 'audio/ogg' };
    case 'audio/mpeg': return { extension: 'mp3', mime: 'audio/mpeg' };
    case 'audio/mp4':
      // Un .3gp de Android con AMR adentro tiene caja ftyp pero OpenAI no lee AMR.
      return t.codec === 'amr' || t.codec === 'amr-wb' ? null : { extension: 'm4a', mime: 'audio/mp4' };
    case 'audio/wav': return { extension: 'wav', mime: 'audio/wav' };
    case 'audio/flac': return { extension: 'flac', mime: 'audio/flac' };
    case 'audio/webm': return { extension: 'webm', mime: 'audio/webm' };
    default: return null; // audio/aac (ADTS), audio/amr
  }
}

/** Claude: JPEG, PNG, GIF y WebP; hasta 8000 x 8000 px y 10 MB en base64 por imagen (de animaciones usa el primer cuadro). */
export const IMAGEN_CLAUDE = { formatos: new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp']), maxLado: 8000, maxBase64: 10 * MB_EXACTO };

/** Meta manda el sha256 del archivo; se acepta en hex o en base64 (la doc no muestra el formato). */
export function sha256Coincide(bytes: Buffer, esperado: string | undefined): boolean {
  if (!esperado) return true;
  const h = createHash('sha256').update(bytes).digest();
  const limpio = esperado.trim();
  return limpio.toLowerCase() === h.toString('hex') || limpio === h.toString('base64');
}

export function extension(mime: string): string {
  const m: Record<string, string> = {
    'audio/ogg': 'ogg', 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'audio/aac': 'aac', 'audio/amr': 'amr',
    'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'application/pdf': 'pdf',
  };
  return m[mimeBase(mime)] ?? 'bin';
}

export function mb(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1).replace('.', ',')} MB`;
}
