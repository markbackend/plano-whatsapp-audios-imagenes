// Transcripción de audios. Interfaz + proveedor OpenAI. Para usar otro (Deepgram, AssemblyAI, Whisper local),
// alcanza con otra clase que implemente Transcriptor.
import { ErrorProceso } from '../errores.ts';
import { errorDeRespuesta, pedir, type Fetch } from '../http.ts';
import { extension, mimeBase } from '../medios/politica.ts';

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

export class TranscriptorOpenAI implements Transcriptor {
  readonly nombre = 'openai';
  private readonly o: OpcionesOpenAI;
  constructor(o: OpcionesOpenAI) {
    this.o = o;
  }

  async transcribir({ bytes, mime }: { bytes: Buffer; mime: string }): Promise<{ texto: string }> {
    const form = new FormData();
    // OpenAI recomienda un nombre con extensión y el tipo correcto.
    form.append('file', new Blob([new Uint8Array(bytes)], { type: mimeBase(mime) }), `audio.${extension(mime)}`);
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
