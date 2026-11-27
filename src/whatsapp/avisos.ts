// Lee los avisos (webhooks) de la Cloud API y los convierte en mensajes "Entrante".
// Tolerante: Meta agrega campos sin avisar; solo se toma lo que se usa y se ignora el resto.

export interface ArchivoEntrante {
  id: string;
  mime: string;
  sha256?: string;
  nombre?: string; // filename de los documentos
  leyenda?: string; // caption
  notaDeVoz: boolean; // audio.voice === true
}

export interface Entrante {
  id: string; // id del mensaje (wamid...), único: sirve para descartar duplicados
  de: string; // teléfono (o id de usuario si Meta no manda el teléfono)
  nombre?: string;
  tipo: string; // text, audio, image, document, sticker, video, interactive, button, location, unsupported...
  fecha: string; // ISO en UTC
  texto?: string;
  archivo?: ArchivoEntrante;
  error?: { codigo: number; titulo: string };
  numeroId?: string; // metadata.phone_number_id: a qué número del negocio le escribieron
}

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);

const TIPOS_CON_ARCHIVO = new Set(['audio', 'image', 'document', 'sticker', 'video']);

export function leerMensajes(aviso: unknown): Entrante[] {
  const salida: Entrante[] = [];
  for (const entrada of arr(obj(aviso).entry)) {
    for (const cambio of arr(obj(entrada).changes)) {
      const valor = obj(obj(cambio).value);
      const numeroId = str(obj(valor.metadata).phone_number_id);
      const nombres = new Map<string, string>();
      for (const c of arr(valor.contacts)) {
        const id = str(obj(c).wa_id) ?? str(obj(c).user_id);
        const nombre = str(obj(obj(c).profile).name);
        if (id && nombre) nombres.set(id, nombre);
      }
      for (const crudo of arr(valor.messages)) {
        const m = obj(crudo);
        const id = str(m.id);
        const de = str(m.from) ?? str(m.from_user_id);
        if (!id || !de) continue; // sin id o remitente no se puede responder ni deduplicar
        const tipo = str(m.type) ?? 'desconocido';
        const seg = Number(m.timestamp);
        const fecha = new Date(Number.isFinite(seg) && seg > 0 ? seg * 1000 : Date.now()).toISOString();
        const e: Entrante = { id, de, tipo, fecha, nombre: nombres.get(de), numeroId };

        if (tipo === 'text') e.texto = str(obj(m.text).body);
        else if (tipo === 'interactive') {
          const i = obj(m.interactive);
          e.texto = str(obj(i.button_reply).title) ?? str(obj(i.list_reply).title);
        } else if (tipo === 'button') e.texto = str(obj(m.button).text);
        else if (TIPOS_CON_ARCHIVO.has(tipo)) {
          const a = obj(m[tipo]);
          const archivoId = str(a.id);
          if (archivoId) {
            e.archivo = {
              id: archivoId,
              mime: (str(a.mime_type) ?? 'application/octet-stream').toLowerCase(),
              sha256: str(a.sha256),
              nombre: str(a.filename),
              leyenda: str(a.caption),
              notaDeVoz: a.voice === true,
            };
          }
        }
        const err = obj(arr(m.errors)[0]);
        if (typeof err.code === 'number') e.error = { codigo: err.code, titulo: str(err.title) ?? '' };
        salida.push(e);
      }
    }
  }
  return salida;
}
