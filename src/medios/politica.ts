// Qué archivos se aceptan, con qué tamaño, y control de que el contenido sea lo que dice ser.
import { createHash } from 'node:crypto';
import type { Limites } from '../config.ts';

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

/** Revisa los primeros bytes ("números mágicos"): un .exe renombrado a .jpg no pasa. */
export function contenidoCoincide(mime: string, b: Buffer): boolean {
  switch (mimeBase(mime)) {
    case 'image/jpeg':
      return empieza(b, [0xff, 0xd8, 0xff]);
    case 'image/png':
      return empieza(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    case 'image/webp':
      return ascii(b, 'RIFF') && ascii(b, 'WEBP', 8);
    case 'application/pdf':
      return ascii(b, '%PDF-');
    case 'audio/ogg':
      return ascii(b, 'OggS');
    case 'audio/amr':
      return ascii(b, '#!AMR');
    case 'audio/mp4':
      return ascii(b, 'ftyp', 4);
    case 'audio/mpeg':
      return ascii(b, 'ID3') || (b[0] === 0xff && ((b[1] ?? 0) & 0xe0) === 0xe0);
    case 'audio/aac':
      return ascii(b, 'ID3') || (b[0] === 0xff && ((b[1] ?? 0) & 0xf6) === 0xf0);
    default:
      return false;
  }
}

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
