// Arma todas las piezas según la configuración: reales (MODO=real) o falsas (MODO=falso).
import { Almacen } from './almacen.ts';
import { crearApp } from './app.ts';
import { Asistente } from './asistente.ts';
import { Cola } from './cola.ts';
import type { Config } from './config.ts';
import { AnalizadorFalso, TranscriptorFalso, WhatsAppFalso } from './falsos.ts';
import { AnalizadorClaude, type Analizador } from './ia/analizador.ts';
import { TranscriptorOpenAI, type Transcriptor } from './ia/transcriptor.ts';
import type { Logger } from './logger.ts';
import { WhatsAppGraph, type ApiWhatsApp } from './whatsapp/cliente.ts';

export interface Piezas {
  almacen: Almacen;
  whatsapp: ApiWhatsApp;
  transcriptor: Transcriptor;
  analizador: Analizador;
}

export function piezasReales(c: Config): Omit<Piezas, 'almacen'> {
  return {
    whatsapp: new WhatsAppGraph({
      token: c.WHATSAPP_TOKEN, phoneNumberId: c.WHATSAPP_PHONE_NUMBER_ID, version: c.GRAPH_VERSION,
      hostsPermitidos: c.MEDIA_HOSTS, timeoutMs: c.TIMEOUT_MS,
    }),
    transcriptor: new TranscriptorOpenAI({
      apiKey: c.OPENAI_API_KEY, modelo: c.TRANSCRIPCION_MODELO, url: c.OPENAI_URL, timeoutMs: c.TIMEOUT_MS,
      pista: c.TRANSCRIPCION_PISTA || undefined,
    }),
    analizador: new AnalizadorClaude({
      apiKey: c.ANTHROPIC_API_KEY, modelo: c.VISION_MODELO, url: c.ANTHROPIC_URL, version: c.ANTHROPIC_VERSION,
      maxTokens: c.VISION_MAX_TOKENS, timeoutMs: c.TIMEOUT_MS, negocio: c.NOMBRE_NEGOCIO,
    }),
  };
}

export function piezasFalsas(): { whatsapp: WhatsAppFalso; transcriptor: TranscriptorFalso; analizador: AnalizadorFalso } {
  return { whatsapp: new WhatsAppFalso(), transcriptor: new TranscriptorFalso(), analizador: new AnalizadorFalso() };
}

export function armar(config: Config, log: Logger, piezas?: Partial<Piezas>, opc: { reloj?: () => Date; azar?: () => number } = {}) {
  const base = config.MODO === 'real' ? piezasReales(config) : piezasFalsas();
  const almacen = piezas?.almacen ?? new Almacen(config.RUTA_BASE);
  const whatsapp = piezas?.whatsapp ?? base.whatsapp;
  const transcriptor = piezas?.transcriptor ?? base.transcriptor;
  const analizador = piezas?.analizador ?? base.analizador;
  const asistente = new Asistente({ almacen, whatsapp, transcriptor, analizador, config, log, reloj: opc.reloj });
  const cola = new Cola(almacen, (t) => asistente.procesar(t), (t, e) => asistente.alFallar(t, e), log, {
    concurrencia: config.COLA_CONCURRENCIA,
    maxIntentos: config.COLA_MAX_INTENTOS,
    esperaBaseMs: config.COLA_ESPERA_BASE_MS,
    retencionDias: config.RETENCION_DIAS,
    reloj: opc.reloj,
    azar: opc.azar,
  });
  const app = crearApp({
    config, almacen, cola, asistente, whatsapp, log,
    proveedores: { transcripcion: transcriptor.nombre, vision: analizador.nombre },
  });
  return { app, almacen, cola, asistente, whatsapp, transcriptor, analizador };
}
