// Ayudantes de prueba: entorno completo en memoria (base :memory:, falsos, reloj controlado) y avisos de Meta.
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { Almacen } from '../src/almacen.ts';
import { armar } from '../src/armar.ts';
import { cargarConfig } from '../src/config.ts';
import { AnalizadorFalso, TranscriptorFalso, WhatsAppFalso } from '../src/falsos.ts';
import { loggerMudo } from '../src/logger.ts';
import { firmar } from '../src/whatsapp/firma.ts';

export const SECRETO = 'secreto-de-la-app-de-prueba';
export const CLAVE = 'clave-del-panel-de-prueba-123';
export const VERIFY = 'token-de-verificacion';
export const CLIENTE = '5491122334455';
export const AGENTE = '5491199998888';

export function configPrueba(extra: Record<string, string> = {}) {
  return cargarConfig({
    MODO: 'falso',
    WHATSAPP_APP_SECRET: SECRETO,
    WHATSAPP_VERIFY_TOKEN: VERIFY,
    ADMIN_CLAVE: CLAVE,
    AGENTE_TELEFONO: AGENTE,
    NOMBRE_NEGOCIO: 'Ferretería El Tornillo',
    COLA_ESPERA_BASE_MS: '1000',
    ...extra,
  });
}

export interface Entorno {
  url: string;
  config: ReturnType<typeof configPrueba>;
  whatsapp: WhatsAppFalso;
  transcriptor: TranscriptorFalso;
  analizador: AnalizadorFalso;
  almacen: Almacen;
  cola: ReturnType<typeof armar>['cola'];
  asistente: ReturnType<typeof armar>['asistente'];
  log: ReturnType<typeof loggerMudo>;
  avanzar(ms: number): void;
  procesar(): Promise<number>;
  cerrar(): Promise<void>;
}

export async function crearEntorno(extra: Record<string, string> = {}): Promise<Entorno> {
  const config = configPrueba(extra);
  const log = loggerMudo();
  let ahora = Date.parse('2026-11-27T15:00:00Z');
  const reloj = () => new Date(ahora);
  const whatsapp = new WhatsAppFalso();
  const transcriptor = new TranscriptorFalso();
  const analizador = new AnalizadorFalso();
  const almacen = new Almacen(':memory:');
  const r = armar(config, log, { almacen, whatsapp, transcriptor, analizador }, { reloj, azar: () => 1 });
  const servidor: Server = await new Promise((ok) => {
    const s = r.app.listen(0, '127.0.0.1', () => ok(s));
  });
  const { port } = servidor.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    config, whatsapp, transcriptor, analizador, almacen, log,
    cola: r.cola,
    asistente: r.asistente,
    avanzar: (ms) => { ahora += ms; },
    procesar: () => r.cola.procesarListos(),
    cerrar: async () => {
      servidor.closeAllConnections();
      await new Promise((ok) => servidor.close(() => ok(undefined)));
      almacen.cerrar();
    },
  };
}

let contador = 0;
export function idMensaje(): string {
  contador++;
  return `wamid.prueba.${contador}.${Date.now()}`;
}

type Msg = Record<string, unknown>;

export function aviso(mensajes: Msg[], nombre = 'Ana'): Msg {
  return {
    object: 'whatsapp_business_account',
    entry: [{
      id: 'WABA_ID',
      changes: [{
        field: 'messages',
        value: {
          messaging_product: 'whatsapp',
          metadata: { display_phone_number: '5491100000000', phone_number_id: 'PHONE_ID' },
          contacts: [{ profile: { name: nombre }, wa_id: CLIENTE }],
          messages: mensajes,
        },
      }],
    }],
  };
}

const base = (tipo: string, extra: Msg, id = idMensaje()): Msg => ({ from: CLIENTE, id, timestamp: '1795791600', type: tipo, ...extra });

export const msg = {
  texto: (body: string, id?: string) => base('text', { text: { body } }, id),
  audio: (mediaId: string, sha256?: string, voz = true, mime = 'audio/ogg; codecs=opus') =>
    base('audio', { audio: { id: mediaId, mime_type: mime, sha256, voice: voz } }),
  imagen: (mediaId: string, sha256?: string, caption?: string, mime = 'image/jpeg') =>
    base('image', { image: { id: mediaId, mime_type: mime, sha256, caption } }),
  documento: (mediaId: string, filename: string, mime = 'application/pdf', sha256?: string) =>
    base('document', { document: { id: mediaId, mime_type: mime, sha256, filename } }),
  sticker: (mediaId: string) => base('sticker', { sticker: { id: mediaId, mime_type: 'image/webp', animated: false } }),
  video: (mediaId: string) => base('video', { video: { id: mediaId, mime_type: 'video/mp4' } }),
  ubicacion: () => base('location', { location: { latitude: -34.6, longitude: -58.4 } }),
};

export async function postWebhook(url: string, cuerpo: unknown, opc: { firma?: string; secreto?: string } = {}) {
  const texto = typeof cuerpo === 'string' ? cuerpo : JSON.stringify(cuerpo);
  const firma = opc.firma ?? firmar(texto, opc.secreto ?? SECRETO);
  return fetch(`${url}/webhook`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-hub-signature-256': firma },
    body: texto,
  });
}

export function admin(url: string, ruta: string, init: RequestInit = {}, clave = CLAVE) {
  return fetch(`${url}/admin${ruta}`, {
    ...init,
    headers: { authorization: `Bearer ${clave}`, 'content-type': 'application/json', ...(init.headers ?? {}) },
  });
}
