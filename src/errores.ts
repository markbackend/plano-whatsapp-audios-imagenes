// Errores con significado: para la API (ErrorApi) y para la cola (transitorio = se reintenta).

export class ErrorApi extends Error {
  readonly estado: number;
  readonly codigo: string;
  readonly detalles?: unknown;
  constructor(estado: number, codigo: string, mensaje: string, detalles?: unknown) {
    super(mensaje);
    this.estado = estado;
    this.codigo = codigo;
    this.detalles = detalles;
  }
}

/** Motivos por los que no se puede procesar un archivo. Cada uno tiene su respuesta para el cliente. */
export type MotivoRechazo =
  | 'tipo_no_permitido'
  | 'muy_grande'
  | 'contenido_no_coincide'
  | 'archivo_vencido'
  | 'integridad'
  | 'proveedor'
  | 'tope_diario'
  | 'formato_no_soportado' // se detectó por contenido, pero la IA no lo lee (audio AAC suelto o AMR)
  | 'dimensiones'; // imagen de más de 8000 px de lado (límite de Claude)

/** Error de un proveedor externo o del archivo. `transitorio` = vale la pena reintentar. */
export class ErrorProceso extends Error {
  readonly transitorio: boolean;
  readonly motivo: MotivoRechazo;
  readonly esperaMs?: number;
  /** Código de error de la Graph API de Meta (error.code), si vino. */
  readonly codigoMeta?: number;
  constructor(mensaje: string, opc: { transitorio: boolean; motivo?: MotivoRechazo; esperaMs?: number; codigoMeta?: number }) {
    super(mensaje);
    this.transitorio = opc.transitorio;
    this.motivo = opc.motivo ?? 'proveedor';
    this.esperaMs = opc.esperaMs;
    this.codigoMeta = opc.codigoMeta;
  }
}

export function esTransitorio(e: unknown): boolean {
  if (e instanceof ErrorProceso) return e.transitorio;
  // Errores de red de fetch (TypeError: fetch failed) y timeouts: se reintentan.
  if (e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError' || e.message === 'fetch failed')) return true;
  return false;
}
