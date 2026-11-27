// Configuración desde variables de entorno, validada al arrancar (si falta algo, no arranca).
import { z } from 'zod';

const MB = 1024 * 1024;

const bool = z
  .enum(['0', '1', 'true', 'false', 'si', 'no'])
  .transform((v) => v === '1' || v === 'true' || v === 'si');

function zonaValida(zona: string): boolean {
  try {
    new Intl.DateTimeFormat('es-AR', { timeZone: zona });
    return true;
  } catch {
    return false;
  }
}

const lista = z
  .string()
  .transform((v) => v.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean));

const esquema = z
  .object({
    PORT: z.coerce.number().int().min(0).max(65535).default(3000),
    HOST: z.string().default('0.0.0.0'),
    TRUST_PROXY: z.coerce.number().int().min(0).max(5).default(0),
    RUTA_BASE: z.string().default('datos/asistente.db'),

    // 'falso' = todo simulado (sin internet ni claves). 'real' = Meta + OpenAI + Claude.
    MODO: z.enum(['falso', 'real']).default('falso'),

    WHATSAPP_TOKEN: z.string().default(''),
    WHATSAPP_PHONE_NUMBER_ID: z.string().default(''),
    WHATSAPP_VERIFY_TOKEN: z.string().default(''),
    WHATSAPP_APP_SECRET: z.string().default(''),
    GRAPH_VERSION: z.string().regex(/^v\d+\.\d+$/).default('v27.0'),
    MEDIA_HOSTS: lista.default(['lookaside.fbsbx.com', 'fbcdn.net', 'whatsapp.net']),

    OPENAI_API_KEY: z.string().default(''),
    OPENAI_URL: z.string().url().default('https://api.openai.com/v1'),
    TRANSCRIPCION_MODELO: z.string().default('gpt-transcribe'),
    TRANSCRIPCION_PISTA: z.string().max(500).default(''),

    ANTHROPIC_API_KEY: z.string().default(''),
    ANTHROPIC_URL: z.string().url().default('https://api.anthropic.com/v1'),
    ANTHROPIC_VERSION: z.string().default('2026-10-21'),
    VISION_MODELO: z.string().default('claude-haiku-5-5'),
    VISION_MAX_TOKENS: z.coerce.number().int().min(100).max(4000).default(800),

    MAX_MB_AUDIO: z.coerce.number().positive().max(16).default(16),
    MAX_MB_IMAGEN: z.coerce.number().positive().max(5).default(5),
    // Claude acepta pedidos de hasta 128 MB y el PDF viaja en base64 (+33%): 90 MB es el máximo seguro.
    MAX_MB_PDF: z.coerce.number().positive().max(90).default(10),
    VERIFICAR_SHA256: bool.default(true),
    ZONA_HORARIA: z.string().refine(zonaValida, 'Zona horaria desconocida (ej. America/Argentina/Buenos_Aires)')
      .default('America/Argentina/Buenos_Aires'),
    // Tope de archivos por cliente cada 24 h que pasan por la IA (cuida el gasto si alguien manda 200 fotos).
    MAX_ARCHIVOS_DIA: z.coerce.number().int().min(1).max(10000).default(30),
    TIMEOUT_MS: z.coerce.number().int().min(1000).max(120000).default(30000),

    COLA_CONCURRENCIA: z.coerce.number().int().min(1).max(20).default(2),
    COLA_MAX_INTENTOS: z.coerce.number().int().min(1).max(10).default(4),
    COLA_ESPERA_BASE_MS: z.coerce.number().int().min(10).max(600000).default(2000),
    RETENCION_DIAS: z.coerce.number().int().min(1).max(3650).default(30),

    AGENTE_TELEFONO: z.string().regex(/^\d{8,15}$/).or(z.literal('')).default(''),
    ADMIN_CLAVE: z.string().default(''),
    NOMBRE_NEGOCIO: z.string().max(80).default('el negocio'),
    ACUSE_RECIBO: bool.default(true),
  })
  .superRefine((c, ctx) => {
    const faltan = (nombres: (keyof typeof c)[]) => {
      for (const n of nombres) {
        if (!c[n]) ctx.addIssue({ code: 'custom', path: [n], message: `Falta ${String(n)} (obligatoria con MODO=real)` });
      }
    };
    if (c.MODO === 'real') {
      faltan(['WHATSAPP_TOKEN', 'WHATSAPP_PHONE_NUMBER_ID', 'WHATSAPP_VERIFY_TOKEN', 'WHATSAPP_APP_SECRET',
        'OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'ADMIN_CLAVE']);
    }
    if (c.ADMIN_CLAVE && c.ADMIN_CLAVE.length < 16) {
      ctx.addIssue({ code: 'custom', path: ['ADMIN_CLAVE'], message: 'ADMIN_CLAVE debe tener al menos 16 caracteres' });
    }
  });

export type Config = z.output<typeof esquema> & { limites: Limites };

export interface Limites {
  audio: number;
  imagen: number;
  pdf: number;
}

export function cargarConfig(env: Record<string, string | undefined> = process.env): Config {
  // Las variables vacías del .env cuentan como "no definidas" (así toman el valor por defecto).
  const limpio = Object.fromEntries(Object.entries(env).filter(([, v]) => v !== undefined && v !== ''));
  const r = esquema.safeParse(limpio);
  if (!r.success) {
    const detalle = r.error.issues.map((i) => `- ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Configuración inválida:\n${detalle}`);
  }
  const c = r.data;
  return {
    ...c,
    limites: {
      audio: Math.floor(c.MAX_MB_AUDIO * MB),
      imagen: Math.floor(c.MAX_MB_IMAGEN * MB),
      pdf: Math.floor(c.MAX_MB_PDF * MB),
    },
  };
}
