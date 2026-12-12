// Cliente de la Cloud API de WhatsApp: bajar archivos (2 pasos) y enviar textos.
import { ErrorProceso } from '../errores.ts';
import { errorDeRespuesta, pedir, type Fetch } from '../http.ts';
import { campoDestino } from './destinatario.ts';
import { explicarErrorMeta, leerErrorMeta } from './errores-meta.ts';

/** Error de Meta con el código y la explicación en castellano (qué pasó + paso exacto) en el mensaje. */
export async function errorDeMeta(r: Response, proveedor: string): Promise<ErrorProceso> {
  const texto = await r.clone().text().catch(() => '');
  const base = await errorDeRespuesta(r, proveedor);
  const meta = leerErrorMeta(texto);
  const x = explicarErrorMeta(meta?.codigo);
  if (!x) return meta?.codigo !== undefined
    ? new ErrorProceso(base.message, { transitorio: base.transitorio, esperaMs: base.esperaMs, codigoMeta: meta.codigo })
    : base;
  return new ErrorProceso(`${proveedor}: error ${x.codigo} de Meta. ${x.que} Arreglo: ${x.arreglo} (${base.message})`, {
    transitorio: x.transitorio || base.transitorio, esperaMs: base.esperaMs, codigoMeta: x.codigo,
  });
}

export interface ArchivoBajado {
  bytes: Buffer;
  mime: string;
  sha256?: string;
}

/** Lo que el asistente necesita de WhatsApp. Hay una versión real (Graph API) y una falsa (pruebas y demo). */
export interface ApiWhatsApp {
  bajarArchivo(mediaId: string, maxBytes: number): Promise<ArchivoBajado>;
  enviarTexto(para: string, texto: string): Promise<string | undefined>;
}

export interface OpcionesGraph {
  token: string;
  phoneNumberId: string;
  version: string;
  hostsPermitidos: string[];
  timeoutMs: number;
  fetch?: Fetch;
  baseUrl?: string;
}

const ID_VALIDO = /^[A-Za-z0-9_.-]{1,128}$/;

export function hostPermitido(url: string, hosts: string[]): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.protocol !== 'https:') return false;
  const h = u.hostname.toLowerCase();
  return hosts.some((p) => h === p || h.endsWith(`.${p}`));
}

/** Lee el cuerpo cortando apenas pasa el máximo (no se guarda en memoria un archivo de 1 GB). */
export async function leerConTope(r: Response, maxBytes: number): Promise<Buffer> {
  const largo = Number(r.headers.get('content-length'));
  if (Number.isFinite(largo) && largo > maxBytes) {
    await r.body?.cancel();
    throw new ErrorProceso(`El archivo pesa ${largo} bytes (máximo ${maxBytes})`, { transitorio: false, motivo: 'muy_grande' });
  }
  if (!r.body) return Buffer.alloc(0);
  const partes: Buffer[] = [];
  let total = 0;
  const lector = r.body.getReader();
  for (;;) {
    const { done, value } = await lector.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await lector.cancel();
      throw new ErrorProceso(`El archivo supera el máximo de ${maxBytes} bytes`, { transitorio: false, motivo: 'muy_grande' });
    }
    partes.push(Buffer.from(value));
  }
  return Buffer.concat(partes, total);
}

export class WhatsAppGraph implements ApiWhatsApp {
  private readonly o: OpcionesGraph;
  private readonly f: Fetch;
  private readonly base: string;

  constructor(o: OpcionesGraph) {
    this.o = o;
    this.f = o.fetch ?? fetch;
    this.base = `${o.baseUrl ?? 'https://graph.facebook.com'}/${o.version}`;
  }

  private get auth() {
    return { Authorization: `Bearer ${this.o.token}` };
  }

  async bajarArchivo(mediaId: string, maxBytes: number): Promise<ArchivoBajado> {
    if (!ID_VALIDO.test(mediaId)) throw new ErrorProceso('Id de archivo inválido', { transitorio: false });

    // Paso 1: pedir la URL (vence a los 5 minutos: por eso cada reintento repite este paso).
    const qs = new URLSearchParams({ phone_number_id: this.o.phoneNumberId });
    const r1 = await pedir(this.f, `${this.base}/${encodeURIComponent(mediaId)}?${qs}`, { headers: this.auth }, this.o.timeoutMs, 'Meta (media)');
    if (r1.status === 404 || r1.status === 400) {
      // Un 400 también puede ser token vencido (190) o sin permiso: eso no es "archivo vencido" y hay que avisarlo.
      const cod = leerErrorMeta(await r1.clone().text().catch(() => ''))?.codigo;
      if (r1.status === 400 && cod !== undefined && cod !== 100) throw await errorDeMeta(r1, 'Meta (media)');
      throw new ErrorProceso(`Meta no encuentra el archivo ${mediaId} (¿pasaron más de 7 días?)`, { transitorio: false, motivo: 'archivo_vencido' });
    }
    if (!r1.ok) throw await errorDeMeta(r1, 'Meta (media)');
    const info = (await r1.json()) as { url?: string; mime_type?: string; sha256?: string; file_size?: number | string };
    if (!info.url) throw new ErrorProceso('Meta no devolvió la URL del archivo', { transitorio: true });

    const tam = Number(info.file_size);
    if (Number.isFinite(tam) && tam > maxBytes) {
      throw new ErrorProceso(`El archivo pesa ${tam} bytes (máximo ${maxBytes})`, { transitorio: false, motivo: 'muy_grande' });
    }
    // El token solo viaja a hosts de Meta: si la URL apunta a otro lado, no se descarga.
    if (!hostPermitido(info.url, this.o.hostsPermitidos)) {
      throw new ErrorProceso('La URL del archivo no es de un host de Meta permitido', { transitorio: false });
    }

    // Paso 2: bajar el binario, también con el token. Las redirecciones se siguen a mano y solo a hosts de Meta.
    let url = info.url;
    let r2 = await pedir(this.f, url, { headers: this.auth, redirect: 'manual' }, this.o.timeoutMs, 'Meta (descarga)');
    for (let saltos = 0; r2.status >= 300 && r2.status < 400; saltos++) {
      const destino = r2.headers.get('location');
      await r2.body?.cancel();
      if (!destino || saltos >= 3) throw new ErrorProceso('Demasiadas redirecciones al bajar el archivo', { transitorio: false });
      url = new URL(destino, url).toString();
      if (!hostPermitido(url, this.o.hostsPermitidos)) {
        throw new ErrorProceso('El archivo redirige a un host no permitido', { transitorio: false });
      }
      r2 = await pedir(this.f, url, { headers: this.auth, redirect: 'manual' }, this.o.timeoutMs, 'Meta (descarga)');
    }
    if (r2.status === 404) throw new ErrorProceso('La URL del archivo venció', { transitorio: true });
    if (!r2.ok) throw await errorDeMeta(r2, 'Meta (descarga)');
    const bytes = await leerConTope(r2, maxBytes);
    return { bytes, mime: (info.mime_type ?? r2.headers.get('content-type') ?? '').toLowerCase(), sha256: info.sha256 };
  }

  async enviarTexto(para: string, texto: string): Promise<string | undefined> {
    const cuerpo = {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      ...campoDestino(para), // teléfono → to; BSUID → recipient (sin to)
      type: 'text',
      // Máximo 4096 caracteres; se corta por caracteres reales para no partir un emoji.
      text: { preview_url: false, body: Array.from(texto).slice(0, 4096).join('') },
    };
    const r = await pedir(this.f, `${this.base}/${encodeURIComponent(this.o.phoneNumberId)}/messages`, {
      method: 'POST',
      headers: { ...this.auth, 'Content-Type': 'application/json' },
      body: JSON.stringify(cuerpo),
    }, this.o.timeoutMs, 'Meta (enviar)');
    if (!r.ok) throw await errorDeMeta(r, 'Meta (enviar)');
    const json = (await r.json()) as { messages?: { id?: string }[] };
    return json.messages?.[0]?.id;
  }
}
