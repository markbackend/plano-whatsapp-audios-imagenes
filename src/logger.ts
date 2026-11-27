// Log en JSON por línea (lo leen Render, Railway, journalctl). Nunca loguea tokens ni el contenido completo.

export type Nivel = 'debug' | 'info' | 'warn' | 'error';
const ORDEN: Record<Nivel, number> = { debug: 10, info: 20, warn: 30, error: 40 };
const SENSIBLES = /token|secret|clave|authorization|api_key|apikey|password/i;

export interface Logger {
  debug(msg: string, datos?: Record<string, unknown>): void;
  info(msg: string, datos?: Record<string, unknown>): void;
  warn(msg: string, datos?: Record<string, unknown>): void;
  error(msg: string, datos?: Record<string, unknown>): void;
}

function limpiar(datos: Record<string, unknown>): Record<string, unknown> {
  const salida: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(datos)) {
    if (SENSIBLES.test(k)) salida[k] = '***';
    else if (v instanceof Error) salida[k] = { nombre: v.name, mensaje: v.message };
    else if (typeof v === 'string' && v.length > 300) salida[k] = `${v.slice(0, 300)}…`;
    else salida[k] = v;
  }
  return salida;
}

export function crearLogger(nivelMinimo: Nivel = 'info', escribir: (linea: string) => void = (l) => console.log(l)): Logger {
  const log = (nivel: Nivel) => (msg: string, datos: Record<string, unknown> = {}) => {
    if (ORDEN[nivel] < ORDEN[nivelMinimo]) return;
    escribir(JSON.stringify({ fecha: new Date().toISOString(), nivel, msg, ...limpiar(datos) }));
  };
  return { debug: log('debug'), info: log('info'), warn: log('warn'), error: log('error') };
}

/** Logger que no escribe nada (pruebas). Guarda las líneas por si una prueba las quiere revisar. */
export function loggerMudo(): Logger & { lineas: string[] } {
  const lineas: string[] = [];
  return { ...crearLogger('debug', (l) => lineas.push(l)), lineas };
}
