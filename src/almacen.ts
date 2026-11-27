// Base SQLite (node:sqlite, incluido en Node 24): cola de trabajos, mensajes y derivaciones a personas.
// Fechas siempre en UTC (ISO 8601). Todo SQL con parámetros.
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export interface TrabajoCola {
  id: number;
  mensajeId: string;
  telefono: string;
  datos: string; // Entrante en JSON
  intentos: number;
  resultado: string | null; // lo que ya se entendió (para no volver a pagar la IA en un reintento)
}

export type Direccion = 'entrante' | 'bot' | 'agente';

export interface Mensaje {
  id: number;
  mensajeId: string | null;
  telefono: string;
  direccion: Direccion;
  tipo: string;
  texto: string;
  archivoId: string | null;
  archivoMime: string | null;
  derivacionId: number | null;
  creado: string;
}

export interface Derivacion {
  id: number;
  telefono: string;
  nombre: string | null;
  estado: 'pendiente' | 'atendida';
  mensajeOrigen: string;
  avisada: boolean;
  creada: string;
  actualizada: string;
}

const ESQUEMA = `
CREATE TABLE IF NOT EXISTS trabajos (
  id INTEGER PRIMARY KEY,
  mensaje_id TEXT NOT NULL UNIQUE,
  telefono TEXT NOT NULL,
  datos TEXT NOT NULL,
  estado TEXT NOT NULL DEFAULT 'pendiente' CHECK (estado IN ('pendiente','procesando','hecho','fallido')),
  intentos INTEGER NOT NULL DEFAULT 0,
  proximo_en TEXT NOT NULL,
  resultado TEXT,
  error TEXT,
  creado TEXT NOT NULL,
  actualizado TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS trabajos_listos ON trabajos (estado, proximo_en, id);
CREATE INDEX IF NOT EXISTS trabajos_tel ON trabajos (telefono, estado, id);

CREATE TABLE IF NOT EXISTS derivaciones (
  id INTEGER PRIMARY KEY,
  telefono TEXT NOT NULL,
  nombre TEXT,
  estado TEXT NOT NULL DEFAULT 'pendiente' CHECK (estado IN ('pendiente','atendida')),
  mensaje_origen TEXT NOT NULL,
  avisada INTEGER NOT NULL DEFAULT 0,
  creada TEXT NOT NULL,
  actualizada TEXT NOT NULL
);
-- Un solo chat pendiente por teléfono: los mensajes nuevos se suman al mismo.
CREATE UNIQUE INDEX IF NOT EXISTS una_pendiente ON derivaciones (telefono) WHERE estado = 'pendiente';

CREATE TABLE IF NOT EXISTS mensajes (
  id INTEGER PRIMARY KEY,
  mensaje_id TEXT UNIQUE,
  telefono TEXT NOT NULL,
  direccion TEXT NOT NULL CHECK (direccion IN ('entrante','bot','agente')),
  tipo TEXT NOT NULL,
  texto TEXT NOT NULL,
  archivo_id TEXT,
  archivo_mime TEXT,
  derivacion_id INTEGER REFERENCES derivaciones(id),
  creado TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS mensajes_tel ON mensajes (telefono, id);
CREATE INDEX IF NOT EXISTS mensajes_deriv ON mensajes (derivacion_id, id);
CREATE INDEX IF NOT EXISTS mensajes_archivo ON mensajes (archivo_id);
`;

type Fila = Record<string, unknown>;

const aTrabajo = (f: Fila): TrabajoCola => ({
  id: Number(f.id),
  mensajeId: String(f.mensaje_id),
  telefono: String(f.telefono),
  datos: String(f.datos),
  intentos: Number(f.intentos),
  resultado: f.resultado == null ? null : String(f.resultado),
});

const aMensaje = (f: Fila): Mensaje => ({
  id: Number(f.id),
  mensajeId: f.mensaje_id == null ? null : String(f.mensaje_id),
  telefono: String(f.telefono),
  direccion: f.direccion as Direccion,
  tipo: String(f.tipo),
  texto: String(f.texto),
  archivoId: f.archivo_id == null ? null : String(f.archivo_id),
  archivoMime: f.archivo_mime == null ? null : String(f.archivo_mime),
  derivacionId: f.derivacion_id == null ? null : Number(f.derivacion_id),
  creado: String(f.creado),
});

const aDerivacion = (f: Fila): Derivacion => ({
  id: Number(f.id),
  telefono: String(f.telefono),
  nombre: f.nombre == null ? null : String(f.nombre),
  estado: f.estado as Derivacion['estado'],
  mensajeOrigen: String(f.mensaje_origen),
  avisada: Number(f.avisada) === 1,
  creada: String(f.creada),
  actualizada: String(f.actualizada),
});

export class Almacen {
  readonly db: DatabaseSync;

  constructor(ruta: string) {
    if (ruta !== ':memory:') mkdirSync(dirname(ruta), { recursive: true });
    this.db = new DatabaseSync(ruta);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;');
    this.db.exec(ESQUEMA);
  }

  cerrar(): void {
    if (this.db.isOpen) this.db.close();
  }

  // ---------- Cola ----------

  /** Devuelve false si el mensaje ya estaba (Meta manda avisos repetidos). */
  encolar(mensajeId: string, telefono: string, datos: string, ahora: string): boolean {
    const r = this.db
      .prepare(`INSERT OR IGNORE INTO trabajos (mensaje_id, telefono, datos, proximo_en, creado, actualizado)
                VALUES (?, ?, ?, ?, ?, ?)`)
      .run(mensajeId, telefono, datos, ahora, ahora, ahora);
    return Number(r.changes) > 0;
  }

  /** Toma el próximo trabajo listo y lo marca "procesando" en una sola sentencia (no lo toman dos a la vez).
   *  Orden por cliente: no se toma un mensaje si hay uno anterior del mismo teléfono sin terminar (así las
   *  respuestas salen en el orden en que escribió). Clientes distintos sí se procesan en paralelo. */
  tomarSiguiente(ahora: string): TrabajoCola | undefined {
    const f = this.db
      .prepare(`UPDATE trabajos SET estado = 'procesando', intentos = intentos + 1, actualizado = ?
                WHERE id = (SELECT t.id FROM trabajos t
                            WHERE t.estado = 'pendiente' AND t.proximo_en <= ?
                              AND NOT EXISTS (SELECT 1 FROM trabajos a WHERE a.telefono = t.telefono AND a.id < t.id
                                              AND a.estado IN ('pendiente', 'procesando'))
                            ORDER BY t.proximo_en, t.id LIMIT 1)
                RETURNING *`)
      .get(ahora, ahora) as Fila | undefined;
    return f ? aTrabajo(f) : undefined;
  }

  guardarResultado(id: number, resultado: string): void {
    this.db.prepare('UPDATE trabajos SET resultado = ? WHERE id = ?').run(resultado, id);
  }

  terminar(id: number, ahora: string): void {
    this.db.prepare(`UPDATE trabajos SET estado = 'hecho', error = NULL, actualizado = ? WHERE id = ?`).run(ahora, id);
  }

  reprogramar(id: number, proximoEn: string, error: string, ahora: string): void {
    this.db
      .prepare(`UPDATE trabajos SET estado = 'pendiente', proximo_en = ?, error = ?, actualizado = ? WHERE id = ?`)
      .run(proximoEn, error.slice(0, 500), ahora, id);
  }

  marcarFallido(id: number, error: string, ahora: string): void {
    this.db
      .prepare(`UPDATE trabajos SET estado = 'fallido', error = ?, actualizado = ? WHERE id = ?`)
      .run(error.slice(0, 500), ahora, id);
  }

  /** Al arrancar: lo que quedó "procesando" (el proceso se cortó) vuelve a la cola. */
  recuperarColgados(ahora: string): number {
    const r = this.db
      .prepare(`UPDATE trabajos SET estado = 'pendiente', proximo_en = ?, actualizado = ? WHERE estado = 'procesando'`)
      .run(ahora, ahora);
    return Number(r.changes);
  }

  /** Borra trabajos terminados (hecho/fallido) anteriores a la fecha: guardan el aviso completo y no hace
   *  falta tenerlos para siempre (minimización de datos, Ley 25.326). Los mensajes y chats quedan. */
  limpiarTrabajos(antesDe: string): number {
    const r = this.db
      .prepare(`DELETE FROM trabajos WHERE estado IN ('hecho', 'fallido') AND actualizado < ?`)
      .run(antesDe);
    return Number(r.changes);
  }

  estadoCola():Record<'pendiente' | 'procesando' | 'hecho' | 'fallido', number> {
    const filas = this.db.prepare('SELECT estado, COUNT(*) AS n FROM trabajos GROUP BY estado').all() as Fila[];
    const salida = { pendiente: 0, procesando: 0, hecho: 0, fallido: 0 };
    for (const f of filas) salida[f.estado as keyof typeof salida] = Number(f.n);
    return salida;
  }

  trabajo(mensajeId: string): (TrabajoCola & { estado: string; error: string | null }) | undefined {
    const f = this.db.prepare('SELECT * FROM trabajos WHERE mensaje_id = ?').get(mensajeId) as Fila | undefined;
    return f ? { ...aTrabajo(f), estado: String(f.estado), error: f.error == null ? null : String(f.error) } : undefined;
  }

  // ---------- Derivaciones ----------

  /** Devuelve la derivación pendiente del teléfono o crea una nueva (originada por este mensaje). */
  abrirDerivacion(telefono: string, nombre: string | undefined, mensajeId: string, ahora: string): Derivacion {
    this.db
      .prepare(`INSERT INTO derivaciones (telefono, nombre, mensaje_origen, creada, actualizada) VALUES (?, ?, ?, ?, ?)
                ON CONFLICT (telefono) WHERE estado = 'pendiente'
                DO UPDATE SET actualizada = excluded.actualizada, nombre = COALESCE(excluded.nombre, nombre)`)
      .run(telefono, nombre ?? null, mensajeId, ahora, ahora);
    return aDerivacion(this.db.prepare(`SELECT * FROM derivaciones WHERE telefono = ? AND estado = 'pendiente'`).get(telefono) as Fila);
  }

  pendienteDe(telefono: string): Derivacion | undefined {
    const f = this.db.prepare(`SELECT * FROM derivaciones WHERE telefono = ? AND estado = 'pendiente'`).get(telefono) as Fila | undefined;
    return f ? aDerivacion(f) : undefined;
  }

  marcarAvisada(id: number): void {
    this.db.prepare('UPDATE derivaciones SET avisada = 1 WHERE id = ?').run(id);
  }

  derivacion(id: number): Derivacion | undefined {
    const f = this.db.prepare('SELECT * FROM derivaciones WHERE id = ?').get(id) as Fila | undefined;
    return f ? aDerivacion(f) : undefined;
  }

  derivaciones(estado: Derivacion['estado'], limite: number): Derivacion[] {
    return (this.db
      .prepare('SELECT * FROM derivaciones WHERE estado = ? ORDER BY actualizada DESC, id DESC LIMIT ?')
      .all(estado, limite) as Fila[]).map(aDerivacion);
  }

  cerrarDerivacion(id: number, ahora: string): boolean {
    const r = this.db
      .prepare(`UPDATE derivaciones SET estado = 'atendida', actualizada = ? WHERE id = ? AND estado = 'pendiente'`)
      .run(ahora, id);
    return Number(r.changes) > 0;
  }

  // ---------- Mensajes ----------

  guardarMensaje(m: Omit<Mensaje, 'id'>): void {
    this.db
      .prepare(`INSERT OR IGNORE INTO mensajes
                (mensaje_id, telefono, direccion, tipo, texto, archivo_id, archivo_mime, derivacion_id, creado)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(m.mensajeId, m.telefono, m.direccion, m.tipo, m.texto, m.archivoId, m.archivoMime, m.derivacionId, m.creado);
  }

  mensajes(telefono: string, limite: number): Mensaje[] {
    const filas = this.db
      .prepare('SELECT * FROM (SELECT * FROM mensajes WHERE telefono = ? ORDER BY id DESC LIMIT ?) ORDER BY id')
      .all(telefono, limite) as Fila[];
    return filas.map(aMensaje);
  }

  mensajesDeDerivacion(derivacionId: number, limite = 50): Mensaje[] {
    const filas = this.db
      .prepare(`SELECT * FROM (SELECT * FROM mensajes WHERE derivacion_id = ? AND direccion = 'entrante'
                ORDER BY id DESC LIMIT ?) ORDER BY id`)
      .all(derivacionId, limite) as Fila[];
    return filas.map(aMensaje);
  }

  /** Archivos del cliente que pasaron por la IA desde la fecha (para el tope diario de gasto). */
  archivosProcesados(telefono: string, desde: string): number {
    const f = this.db
      .prepare(`SELECT COUNT(*) AS n FROM mensajes WHERE telefono = ? AND direccion = 'entrante'
                AND tipo IN ('audio', 'imagen', 'pdf') AND creado >= ?`)
      .get(telefono, desde) as Fila;
    return Number(f.n);
  }

  /** Para el panel: solo se pueden pedir archivos que llegaron en algún mensaje (no cualquier id). */
  archivoConocido(archivoId: string): { mime: string; tipo: string } | undefined {
    const f = this.db
      .prepare(`SELECT archivo_mime, tipo FROM mensajes WHERE archivo_id = ? AND direccion = 'entrante' LIMIT 1`)
      .get(archivoId) as Fila | undefined;
    return f ? { mime: String(f.archivo_mime ?? ''), tipo: String(f.tipo) } : undefined;
  }
}
