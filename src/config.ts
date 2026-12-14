// Configuración desde variables de entorno, validada al arrancar (si falta algo, no arranca).
import { randomBytes } from 'node:crypto';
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

    // Topes por debajo de los proveedores (doc 14-12-2026): Meta manda audios e imágenes de hasta 16 y 5 MB
    // (recibe hasta 100 MB como documento), OpenAI transcribe hasta 25 MB y Claude lee imágenes de hasta 10 MB en base64.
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
        if (!c[n]) ctx.addIssue({ code: 'custom', path: [n], message: `Falta ${String(n)} (obligatoria con MODO=real). Arreglo: ${DONDE[n] ?? `poné ${String(n)}=${claveNueva()}`}${n === 'WHATSAPP_VERIFY_TOKEN' ? ' (y pegá ese mismo texto en Meta al configurar el webhook)' : ''}` });
      }
    };
    // Sin lookaside.fbsbx.com (el host de los archivos en la doc de Meta) no se baja ningún audio ni foto.
    if (!c.MEDIA_HOSTS.includes('lookaside.fbsbx.com')) {
      ctx.addIssue({ code: 'custom', path: ['MEDIA_HOSTS'], message: 'Falta lookaside.fbsbx.com (de ahí se bajan los archivos de WhatsApp). '
        + `Arreglo: poné MEDIA_HOSTS=${[...c.MEDIA_HOSTS, 'lookaside.fbsbx.com'].join(',')}` });
    }
    // Solo con MODO=real: en modo falso las pruebas usan ids de mentira.
    if (c.MODO === 'real' && c.WHATSAPP_PHONE_NUMBER_ID && !/^\d{10,20}$/.test(c.WHATSAPP_PHONE_NUMBER_ID)) {
      ctx.addIssue({ code: 'custom', path: ['WHATSAPP_PHONE_NUMBER_ID'], message: 'Tiene que ser solo números (no es el teléfono). '
        + `Arreglo: ${DONDE.WHATSAPP_PHONE_NUMBER_ID}` });
    }
    if (c.WHATSAPP_TOKEN && /\s/.test(c.WHATSAPP_TOKEN)) {
      ctx.addIssue({ code: 'custom', path: ['WHATSAPP_TOKEN'], message: 'El token no lleva espacios. '
        + 'Arreglo: pegá solo el token, sin "Bearer " adelante ni espacios (empieza con EAA).' });
    }
    if (c.MODO === 'real') {
      faltan(['WHATSAPP_TOKEN', 'WHATSAPP_PHONE_NUMBER_ID', 'WHATSAPP_VERIFY_TOKEN', 'WHATSAPP_APP_SECRET',
        'OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'ADMIN_CLAVE']);
    }
    if (c.ADMIN_CLAVE && c.ADMIN_CLAVE.length < 16) {
      ctx.addIssue({ code: 'custom', path: ['ADMIN_CLAVE'], message: `ADMIN_CLAVE debe tener al menos 16 caracteres. Arreglo: poné ADMIN_CLAVE=${claveNueva()}` });
    }
  });

export type Config = z.output<typeof esquema> & { limites: Limites };

// ---------- "Arreglo: poné ..." con el valor exacto (lo lee una persona o el modelo que adapta el plano) ----------

const claveNueva = () => randomBytes(18).toString('base64url'); // 24 caracteres

/** De dónde sale cada variable obligatoria. */
const DONDE: Partial<Record<string, string>> = {
  WHATSAPP_TOKEN: 'business.facebook.com > Configuración del negocio > Usuarios del sistema > "Generar token" (caducidad "Nunca", '
    + 'permisos whatsapp_business_messaging y whatsapp_business_management) y pegalo en WHATSAPP_TOKEN.',
  WHATSAPP_PHONE_NUMBER_ID: 'copiá el "Identificador de número de teléfono" de developers.facebook.com > tu app > WhatsApp > '
    + 'Configuración de la API y pegalo en WHATSAPP_PHONE_NUMBER_ID.',
  WHATSAPP_APP_SECRET: 'copiá la "Clave secreta de la app" de developers.facebook.com > tu app > Configuración de la app > Básica.',
  OPENAI_API_KEY: 'creá una clave en platform.openai.com > API keys y pegala en OPENAI_API_KEY.',
  ANTHROPIC_API_KEY: 'creá una clave en console.anthropic.com > API Keys y pegala en ANTHROPIC_API_KEY.',
};

const SECRETAS = /_TOKEN$|SECRET|API_KEY|CLAVE/;

function sinTildes(s: string): string {
  return s.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

/** Zona horaria más parecida a lo que escribieron ('America/Bs_As', 'Mexico City'...). */
function zonaParecida(valor: string): string {
  const v = sinTildes(valor).trim().toLowerCase().replace(/\s+/g, '_');
  const ultimo = v.split('/').pop() ?? '';
  if (/bs_?as|buenos|argentina|caba/.test(v)) return 'America/Argentina/Buenos_Aires';
  const zonas = Intl.supportedValuesOf('timeZone');
  return zonas.find((z) => z.toLowerCase() === v)
    ?? zonas.find((z) => z.toLowerCase().split('/').pop() === ultimo)
    ?? zonas.find((z) => ultimo.length >= 4 && z.toLowerCase().includes(ultimo))
    ?? 'America/Argentina/Buenos_Aires';
}

let defectos: Record<string, unknown> | undefined;
function defecto(nombre: string): string {
  defectos ??= esquema.parse({}) as Record<string, unknown>;
  const v = defectos[nombre];
  if (Array.isArray(v)) return v.join(',');
  if (typeof v === 'boolean') return v ? '1' : '0';
  return String(v ?? '');
}

/** Valor exacto a poner para una variable con un valor inválido. undefined = no se puede adivinar. */
function arreglo(i: z.core.$ZodIssue, env: Record<string, string | undefined>): string | undefined {
  const nombre = String(i.path[0] ?? '');
  const valor = env[nombre] ?? '';
  if (!nombre) return undefined;
  if (DONDE[nombre] && i.code === 'custom') return DONDE[nombre];
  if (nombre === 'ADMIN_CLAVE' || nombre === 'WHATSAPP_VERIFY_TOKEN') return `poné ${nombre}=${claveNueva()}`;
  if (SECRETAS.test(nombre)) return DONDE[nombre];
  if (nombre === 'GRAPH_VERSION') {
    const m = valor.match(/(\d+)(?:\.(\d+))?/);
    return `poné GRAPH_VERSION=${m ? `v${m[1]}.${m[2] ?? '0'}` : defecto(nombre)}`;
  }
  if (nombre === 'ZONA_HORARIA') return `poné ZONA_HORARIA=${zonaParecida(valor)}`;
  if (nombre === 'AGENTE_TELEFONO') {
    const digitos = valor.replace(/\D/g, '');
    return /^\d{8,15}$/.test(digitos)
      ? `poné AGENTE_TELEFONO=${digitos}`
      : 'poné el WhatsApp de la persona que atiende, solo números con código de país (ej. AGENTE_TELEFONO=5491122334455), o dejalo vacío.';
  }
  if (i.code === 'too_big' && typeof i.maximum !== 'undefined') {
    return i.origin === 'string' ? `poné ${nombre}=${Array.from(valor).slice(0, Number(i.maximum)).join('').trim()}` : `poné ${nombre}=${i.maximum}`;
  }
  if (i.code === 'too_small' && typeof i.minimum !== 'undefined') return `poné ${nombre}=${i.minimum}`;
  if (i.code === 'invalid_value' && Array.isArray(i.values)) {
    const v = sinTildes(valor).trim().toLowerCase();
    const opciones = i.values.map(String);
    if (opciones.includes(v)) return `poné ${nombre}=${v}`;
    if (opciones.includes('1')) return `poné ${nombre}=${['si', 'yes', 'true', 'verdadero', 's', 'y'].includes(v) ? '1' : '0'}`;
    return `poné ${nombre}=${defecto(nombre)} (opciones: ${opciones.join(', ')})`;
  }
  if (i.code === 'invalid_type') {
    const n = Number.parseFloat(valor.replace(',', '.'));
    return `poné ${nombre}=${Number.isFinite(n) && n > 0 && String(n) !== valor ? n : defecto(nombre)}`;
  }
  return `poné ${nombre}=${defecto(nombre)}`;
}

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
    const detalle = r.error.issues.map((i) => {
      const a = i.message.includes('Arreglo:') ? undefined : arreglo(i, limpio);
      return `- ${i.path.join('.')}: ${i.message}${a ? `. Arreglo: ${a}` : ''}`;
    }).join('\n');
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
