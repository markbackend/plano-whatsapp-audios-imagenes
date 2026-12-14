// Transcripción de audios. Interfaz + proveedor OpenAI. Para usar otro (Deepgram, AssemblyAI, Whisper local),
// alcanza con otra clase que implemente Transcriptor.
import { ErrorProceso } from '../errores.ts';
import { errorDeRespuesta, pedir, type Fetch } from '../http.ts';
import { detectarTipo, formatoOpenAI, MAX_BYTES_OPENAI, mb, mimeBase } from '../medios/politica.ts';

export interface Transcriptor {
  readonly nombre: string;
  transcribir(audio: { bytes: Buffer; mime: string }): Promise<{ texto: string }>;
}

export interface OpcionesOpenAI {
  apiKey: string;
  modelo: string;
  url: string;
  timeoutMs: number;
  pista?: string; // nombres propios o de productos que ayudan a transcribir bien
  fetch?: Fetch;
}

/** Nombre y tipo con que el audio viaja a OpenAI, según el contenido real (OpenAI decide por la extensión).
 *  Lo no soportado (AAC suelto, AMR) o de más de 25 MB sale como error permanente con su motivo. */
export function formatoParaOpenAI(bytes: Buffer, mime: string): { extension: string; mime: string } {
  const real = detectarTipo(bytes);
  const formato = formatoOpenAI(real?.clase === 'audio' ? real : { mime: mimeBase(mime) });
  if (!formato) {
    throw new ErrorProceso(`OpenAI no acepta este formato de audio (${real?.mime ?? mimeBase(mime)}${real?.codec ? `, ${real.codec}` : ''}); `
      + 'acepta flac, mp3, mp4, m4a, ogg, wav y webm', { transitorio: false, motivo: 'formato_no_soportado' });
  }
  if (bytes.length > MAX_BYTES_OPENAI) {
    throw new ErrorProceso(`El audio pesa ${mb(bytes.length)} y OpenAI acepta hasta 25 MB`, { transitorio: false, motivo: 'muy_grande' });
  }
  return formato;
}

export class TranscriptorOpenAI implements Transcriptor {
  readonly nombre = 'openai';
  private readonly o: OpcionesOpenAI;
  constructor(o: OpcionesOpenAI) {
    this.o = o;
  }

  async transcribir({ bytes, mime }: { bytes: Buffer; mime: string }): Promise<{ texto: string }> {
    const formato = formatoParaOpenAI(bytes, mime);
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(bytes)], { type: formato.mime }), `audio.${formato.extension}`);
    form.append('model', this.o.modelo);
    form.append('response_format', 'json');
    if (this.o.pista) form.append('prompt', this.o.pista);

    const r = await pedir(this.o.fetch ?? fetch, `${this.o.url}/audio/transcriptions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.o.apiKey}` },
      body: form,
    }, this.o.timeoutMs, 'OpenAI');
    if (!r.ok) throw await errorDeRespuesta(r, 'OpenAI');
    const json = (await r.json()) as { text?: unknown };
    if (typeof json.text !== 'string') throw new ErrorProceso('OpenAI devolvió una respuesta sin texto', { transitorio: false });
    return { texto: json.text.trim() };
  }
}
