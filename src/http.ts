// Llamadas HTTP salientes: timeout siempre, y clasificación de errores en transitorios / permanentes.
// La cola es la que reintenta (con espera creciente); acá solo se decide si vale la pena reintentar.
import { ErrorProceso } from './errores.ts';

export type Fetch = typeof fetch;

const REINTENTABLES = new Set([408, 409, 425, 429, 500, 502, 503, 504, 529]);

/** Lee Retry-After (segundos o fecha HTTP). Devuelve milisegundos o undefined. */
export function leerRetryAfter(valor: string | null, ahora = Date.now()): number | undefined {
  if (!valor) return undefined;
  const seg = Number(valor);
  if (Number.isFinite(seg) && seg >= 0) return Math.min(seg * 1000, 10 * 60_000);
  const fecha = Date.parse(valor);
  if (!Number.isNaN(fecha)) return Math.min(Math.max(fecha - ahora, 0), 10 * 60_000);
  return undefined;
}

/** Convierte una respuesta no-OK en ErrorProceso con la decisión de reintento ya tomada. */
export async function errorDeRespuesta(r: Response, proveedor: string): Promise<ErrorProceso> {
  let cuerpo = '';
  try {
    cuerpo = (await r.text()).slice(0, 500);
  } catch {
    /* sin cuerpo */
  }
  let transitorio = REINTENTABLES.has(r.status);
  if (r.headers.get('x-should-retry') === 'false') transitorio = false;
  // Anthropic: 429 por tope de gasto no se arregla reintentando.
  if (r.status === 429 && cuerpo.includes('enforced_spend_limit_reached')) transitorio = false;
  return new ErrorProceso(`${proveedor} respondió ${r.status}: ${cuerpo}`, {
    transitorio,
    esperaMs: leerRetryAfter(r.headers.get('retry-after')),
  });
}

/** fetch con timeout. Los errores de red y timeouts salen como ErrorProceso transitorio. */
export async function pedir(f: Fetch, url: string, init: RequestInit, timeoutMs: number, proveedor: string): Promise<Response> {
  try {
    return await f(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  } catch (e) {
    const nombre = e instanceof Error ? e.name : 'Error';
    throw new ErrorProceso(`${proveedor}: ${nombre === 'TimeoutError' ? 'tardó demasiado' : 'error de red'}`, { transitorio: true });
  }
}
