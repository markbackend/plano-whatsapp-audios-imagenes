// Cola persistente en SQLite: el webhook guarda y responde 200 al instante; esto procesa en segundo plano.
// Si el proceso se reinicia, lo pendiente sigue ahí. Reintentos con espera creciente (con azar) y tope.
import type { Almacen, TrabajoCola } from './almacen.ts';
import { esTransitorio, ErrorProceso } from './errores.ts';
import type { Logger } from './logger.ts';

export type Procesador = (t: TrabajoCola) => Promise<void>;
export type AlFallar = (t: TrabajoCola, error: unknown) => Promise<void>;

export interface OpcionesCola {
  concurrencia: number;
  maxIntentos: number;
  esperaBaseMs: number;
  intervaloMs?: number;
  retencionDias?: number;
  reloj?: () => Date;
  azar?: () => number;
}

export class Cola {
  private readonly almacen: Almacen;
  private readonly procesar: Procesador;
  private readonly alFallar: AlFallar;
  private readonly log: Logger;
  private readonly o: Required<OpcionesCola>;
  private temporizador?: NodeJS.Timeout;
  private corriendo?: Promise<number>;
  private repetir = false;
  private ultimaLimpieza = 0;

  constructor(almacen: Almacen, procesar: Procesador, alFallar: AlFallar, log: Logger, o: OpcionesCola) {
    this.almacen = almacen;
    this.procesar = procesar;
    this.alFallar = alFallar;
    this.log = log;
    // Ojo: con un spread, un `reloj: undefined` explícito pisaría el valor por defecto.
    this.o = {
      ...o,
      intervaloMs: o.intervaloMs ?? 500,
      retencionDias: o.retencionDias ?? 30,
      reloj: o.reloj ?? (() => new Date()),
      azar: o.azar ?? Math.random,
    };
  }

  private ahora(): string {
    return this.o.reloj().toISOString();
  }

  /** Guarda el trabajo. false = ya estaba (aviso duplicado de Meta). */
  encolar(mensajeId: string, telefono: string, datos: unknown): boolean {
    const nuevo = this.almacen.encolar(mensajeId, telefono, JSON.stringify(datos), this.ahora());
    if (nuevo && this.temporizador) setImmediate(() => this.tic());
    return nuevo;
  }

  /** Espera de un reintento: base·2^(n-1) con azar entre 50% y 100%, o lo que pida el proveedor si es más. */
  espera(intento: number, pedida?: number): number {
    const exp = this.o.esperaBaseMs * 2 ** Math.max(0, intento - 1);
    return Math.max(pedida ?? 0, Math.round(exp * (0.5 + this.o.azar() * 0.5)));
  }

  private async ejecutar(t: TrabajoCola): Promise<void> {
    try {
      await this.procesar(t);
      this.almacen.terminar(t.id, this.ahora());
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (esTransitorio(e) && t.intentos < this.o.maxIntentos) {
        const ms = this.espera(t.intentos, e instanceof ErrorProceso ? e.esperaMs : undefined);
        const proximo = new Date(this.o.reloj().getTime() + ms).toISOString();
        this.almacen.reprogramar(t.id, proximo, msg, this.ahora());
        this.log.warn('trabajo reprogramado', { trabajo: t.id, intento: t.intentos, esperaMs: ms, error: msg });
        return;
      }
      this.almacen.marcarFallido(t.id, msg, this.ahora());
      this.log.error('trabajo fallido', { trabajo: t.id, intentos: t.intentos, error: msg });
      try {
        await this.alFallar(t, e);
      } catch (e2) {
        this.log.error('falló también el aviso de error', { trabajo: t.id, error: e2 });
      }
    }
  }

  /** Procesa todo lo que esté listo ahora (con N en paralelo) y devuelve cuántos trabajos corrió. */
  async procesarListos(): Promise<number> {
    let hechos = 0;
    const trabajador = async () => {
      for (;;) {
        const t = this.almacen.tomarSiguiente(this.ahora());
        if (!t) return;
        await this.ejecutar(t);
        hechos++;
      }
    };
    await Promise.all(Array.from({ length: this.o.concurrencia }, trabajador));
    return hechos;
  }

  /** Borra trabajos terminados más viejos que la retención. Se llama al iniciar y después una vez por hora. */
  limpiar(): number {
    this.ultimaLimpieza = this.o.reloj().getTime();
    const limite = new Date(this.ultimaLimpieza - this.o.retencionDias * 86_400_000).toISOString();
    const borrados = this.almacen.limpiarTrabajos(limite);
    if (borrados) this.log.info('trabajos viejos borrados', { borrados, retencionDias: this.o.retencionDias });
    return borrados;
  }

  private tic(): void {
    if (this.o.reloj().getTime() - this.ultimaLimpieza > 3_600_000) {
      try {
        this.limpiar();
      } catch (e) {
        this.log.error('no se pudo limpiar la cola', { error: e });
      }
    }
    if (this.corriendo) {
      this.repetir = true;
      return;
    }
    this.corriendo = this.procesarListos()
      .catch((e) => {
        this.log.error('error en la cola', { error: e });
        return 0;
      })
      .finally(() => {
        this.corriendo = undefined;
        if (this.repetir && this.temporizador) {
          this.repetir = false;
          setImmediate(() => this.tic());
        }
      });
  }

  iniciar(): void {
    const recuperados = this.almacen.recuperarColgados(this.ahora());
    if (recuperados) this.log.warn('trabajos recuperados tras un corte', { recuperados });
    this.temporizador = setInterval(() => this.tic(), this.o.intervaloMs);
    this.temporizador.unref();
    this.tic();
  }

  /** Deja de tomar trabajos nuevos y espera los que están en curso (apagado ordenado). */
  async detener(): Promise<void> {
    if (this.temporizador) clearInterval(this.temporizador);
    this.temporizador = undefined;
    await this.corriendo;
  }
}
