// La lógica del asistente: entender cada mensaje (texto, audio, foto, PDF), responderle al cliente lo que
// entendió y pasar el chat a una persona con un resumen. La IA entiende; las decisiones las toma este código.
import type { Almacen, Derivacion, TrabajoCola } from './almacen.ts';
import type { Config } from './config.ts';
import { ErrorApi, ErrorProceso, type MotivoRechazo } from './errores.ts';
import type { Analisis, Analizador } from './ia/analizador.ts';
import type { Transcriptor } from './ia/transcriptor.ts';
import type { Logger } from './logger.ts';
import { clasificar, IMAGEN_CLAUDE, limitePara, mb, sha256Coincide, tipoSegunContenido } from './medios/politica.ts';
import type { Entrante } from './whatsapp/avisos.ts';
import type { ApiWhatsApp } from './whatsapp/cliente.ts';
import { mostrar } from './whatsapp/destinatario.ts';
import { explicarErrorMeta } from './whatsapp/errores-meta.ts';

export type TipoEntendido = 'texto' | 'audio' | 'imagen' | 'pdf' | 'documento' | 'sticker' | 'reaccion' | 'no_soportado'
  | 'rechazado';

/** Tipos que no abren un chat ni se contestan (se guardan en el historial si ya hay un chat abierto). */
const SILENCIOSOS = new Set<TipoEntendido>(['sticker', 'reaccion']);

/** Lo que se entendió de un mensaje. Se guarda en la cola para no volver a pagar la IA si hay que reintentar. */
export interface Entendido {
  tipo: TipoEntendido;
  linea: string; // una línea para el resumen de la persona que atiende
  respuesta?: string; // qué contestarle al cliente (sin el cierre)
  cierre?: boolean; // agregar "ya se lo pasé a una persona" / "lo sumé a tu consulta"
  motivo?: MotivoRechazo;
}

export interface Dependencias {
  almacen: Almacen;
  whatsapp: ApiWhatsApp;
  transcriptor: Transcriptor;
  analizador: Analizador;
  config: Config;
  log: Logger;
  reloj?: () => Date;
}

// Nombre de cada tipo de mensaje y si es femenino (para "esa imagen" / "ese audio").
const NOMBRES: Record<string, [string, boolean]> = {
  audio: ['audio', false], image: ['imagen', true], document: ['archivo', false], video: ['video', false],
  sticker: ['sticker', false], location: ['ubicación', true], contacts: ['contacto', false],
  reaction: ['reacción', true], unsupported: ['mensaje', false],
};
const NOMBRE_TIPO: Record<string, string> = Object.fromEntries(Object.entries(NOMBRES).map(([k, [n]]) => [k, n]));
const femenino = (tipo: string) => NOMBRES[tipo]?.[1] ?? false;

/** Recorta para WhatsApp sin cortar en la mitad de una palabra. */
export function recortar(texto: string, max: number): string {
  const t = texto.replace(/\s+/g, ' ').trim();
  // Se cuenta por caracteres reales (un emoji son 2 unidades de JS): así no se parte uno a la mitad.
  const letras = Array.from(t);
  if (letras.length <= max) return t;
  const corte = letras.slice(0, max - 1).join('');
  const espacio = corte.lastIndexOf(' ');
  return `${(espacio > max * 0.6 ? corte.slice(0, espacio) : corte).trim()}…`;
}

function datosEnTexto(datos: Record<string, string>, max = 4): string {
  const pares = Object.entries(datos).slice(0, max).map(([k, v]) => `${k.replace(/_/g, ' ')}: ${v}`);
  return pares.length ? pares.join(', ') : '';
}

export class Asistente {
  private readonly d: Dependencias;
  private readonly reloj: () => Date;
  private readonly formato: Intl.DateTimeFormat;

  constructor(d: Dependencias) {
    this.d = d;
    this.reloj = d.reloj ?? (() => new Date());
    this.formato = new Intl.DateTimeFormat('es-AR', {
      timeZone: d.config.ZONA_HORARIA, day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    });
  }

  /** "27/11 12:00" en la zona horaria del negocio (en la base todo queda en UTC). */
  private hora(fecha: string): string {
    const p = Object.fromEntries(this.formato.formatToParts(new Date(fecha)).map((x) => [x.type, x.value]));
    return `${p.day}/${p.month} ${p.hour}:${p.minute}`;
  }

  private ahora(): string {
    return this.reloj().toISOString();
  }

  // ---------------- Entender ----------------

  /** Convierte el mensaje en "Entendido". Los errores permanentes se vuelven un rechazo amable; los
   *  transitorios (red, 429, 5xx) se lanzan para que la cola reintente. */
  async entender(e: Entrante): Promise<Entendido> {
    if (e.error) return this.rechazoPorErrorMeta(e);
    if (e.texto !== undefined && !e.archivo) return { tipo: 'texto', linea: `Texto: ${recortar(e.texto, 500)}` };
    if (e.tipo === 'sticker') return { tipo: 'sticker', linea: 'Sticker' };
    // Un 👍 a la respuesta del bot no es una consulta nueva (y quitar una reacción también llega como aviso).
    if (e.tipo === 'reaction') return { tipo: 'reaccion', linea: 'Reaccionó a un mensaje' };
    if (!e.archivo) {
      const que = NOMBRE_TIPO[e.tipo] ?? 'mensaje';
      return {
        tipo: 'no_soportado',
        linea: `Mandó ${femenino(e.tipo) ? 'una' : 'un'} ${que} (no se procesa automáticamente)`,
        respuesta: `Recibí tu ${que}. Por ahora puedo entender texto, audios, fotos y PDF; una persona lo va a revisar.`,
      };
    }

    const a = e.archivo;
    const clase = clasificar(e.tipo, a.mime);
    if (e.tipo === 'video') {
      return {
        tipo: 'no_soportado',
        linea: `Video${a.leyenda ? ` con texto: ${recortar(a.leyenda, 200)}` : ''} (no se procesa automáticamente)`,
        respuesta: 'Recibí tu video. Por ahora no puedo verlos, pero una persona del equipo lo va a revisar.',
      };
    }
    if (clase === 'otro_documento') {
      const nombre = a.nombre ? `"${recortar(a.nombre, 80)}"` : '';
      return {
        tipo: 'documento',
        linea: `Documento ${nombre} (${a.mime})${a.leyenda ? `, con texto: ${recortar(a.leyenda, 200)}` : ''}`,
        respuesta: `Recibí tu archivo ${nombre}. Una persona del equipo lo va a revisar.`.replace('  ', ' '),
      };
    }
    if (!clase) return this.rechazo('tipo_no_permitido', e);

    // Tope de gasto: pasado MAX_ARCHIVOS_DIA archivos del mismo cliente en 24 h, los ve una persona.
    const desde = new Date(this.reloj().getTime() - 86_400_000).toISOString();
    if (this.d.almacen.archivosProcesados(e.de, desde) >= this.d.config.MAX_ARCHIVOS_DIA) {
      this.d.log.warn('tope diario de archivos', { mensaje: e.id, maximo: this.d.config.MAX_ARCHIVOS_DIA });
      return this.rechazo('tope_diario', e);
    }

    try {
      const bajado = await this.d.whatsapp.bajarArchivo(a.id, limitePara(clase, this.d.config.limites));
      // Se mira el contenido, no solo el MIME: un audio declarado mp3 que es m4a se manda como m4a; un .exe con
      // nombre de foto no pasa.
      const real = tipoSegunContenido(clase, bajado.bytes);
      if (!real) {
        throw new ErrorProceso('El contenido no coincide con el tipo declarado', { transitorio: false, motivo: 'contenido_no_coincide' });
      }
      if (this.d.config.VERIFICAR_SHA256 && !sha256Coincide(bajado.bytes, a.sha256 ?? bajado.sha256)) {
        throw new ErrorProceso('El sha256 no coincide (descarga incompleta)', { transitorio: true, motivo: 'integridad' });
      }

      if (clase === 'audio') {
        const { texto } = await this.d.transcriptor.transcribir({ bytes: bajado.bytes, mime: real.mime });
        const etiqueta = a.notaDeVoz ? 'Nota de voz' : 'Audio';
        if (!texto.trim()) {
          return {
            tipo: 'audio',
            linea: `${etiqueta}: (no se entendió nada)`,
            respuesta: 'No llegué a entender el audio. ¿Me lo podés repetir o escribir?',
          };
        }
        return {
          tipo: 'audio',
          linea: `${etiqueta}: «${recortar(texto, 1000)}»`,
          respuesta: `Escuché tu audio: «${recortar(texto, 600)}».`,
          cierre: true,
        };
      }

      const analisis: Analisis = clase === 'imagen'
        ? await this.d.analizador.analizarImagen({ bytes: bajado.bytes, mime: real.mime, leyenda: a.leyenda })
        : await this.d.analizador.analizarPdf({ bytes: bajado.bytes, nombre: a.nombre, leyenda: a.leyenda });
      const datos = datosEnTexto(analisis.datos, 8);
      const datosCortos = datosEnTexto(analisis.datos);
      const que = clase === 'imagen' ? 'Imagen' : `PDF${a.nombre ? ` "${recortar(a.nombre, 80)}"` : ''}`;
      return {
        tipo: clase,
        linea: `${que} (${analisis.tipo.replace(/_/g, ' ')}): ${recortar(analisis.descripcion, 400)}`
          + `${datos ? ` | Datos: ${datos}` : ''}${a.leyenda ? ` | Escribió: ${recortar(a.leyenda, 200)}` : ''}`,
        respuesta: `${clase === 'imagen' ? 'Vi tu imagen' : 'Leí tu PDF'}: ${recortar(analisis.descripcion, 400)}`
          + `${datosCortos ? `\nDatos que leí: ${datosCortos}.` : ''}`,
        cierre: true,
      };
    } catch (err) {
      if (err instanceof ErrorProceso && !err.transitorio) {
        this.d.log.warn('archivo rechazado', { mensaje: e.id, motivo: err.motivo, error: err.message });
        return this.rechazo(err.motivo, e);
      }
      throw err;
    }
  }

  private rechazoPorErrorMeta(e: Entrante): Entendido {
    const muyGrande = e.error?.codigo === 131052;
    return {
      tipo: 'rechazado',
      motivo: muyGrande ? 'muy_grande' : 'proveedor',
      linea: `Mensaje con error de WhatsApp ${e.error?.codigo} (${e.error?.titulo ?? ''})`,
      respuesta: muyGrande
        ? 'El archivo es demasiado pesado para recibirlo por WhatsApp. ¿Lo podés mandar más liviano o escribirme lo que necesitás?'
        : 'No pude recibir tu mensaje. ¿Lo podés volver a mandar?',
    };
  }

  private rechazo(motivo: MotivoRechazo, e: Entrante): Entendido {
    const que = NOMBRE_TIPO[e.tipo] ?? 'archivo';
    const f = femenino(e.tipo);
    const [el, ese, lo, o] = f ? ['La', 'esa', 'la', 'a'] : ['El', 'ese', 'lo', 'o'];
    const lim = this.d.config.limites;
    const clase = e.archivo ? clasificar(e.tipo, e.archivo.mime) : null;
    const max = clase === 'audio' ? lim.audio : clase === 'imagen' ? lim.imagen : lim.pdf;
    const respuestas: Record<MotivoRechazo, string> = {
      tipo_no_permitido: `No puedo abrir ese tipo de ${que}. ¿Me lo podés mandar como foto, PDF o audio, o escribirme lo que necesitás?`,
      muy_grande: `${el} ${que} es muy pesad${o} para procesar${lo} (máximo ${mb(max)}). ¿Me ${lo} podés mandar más livian${o} o escribirme lo que necesitás?`,
      contenido_no_coincide: `No pude abrir ${ese} ${que}. ¿Me ${lo} podés volver a mandar como foto, PDF o audio?`,
      archivo_vencido: `No pude bajar ${ese} ${que}. ¿Me ${lo} podés volver a mandar?`,
      integridad: `No pude bajar ${ese} ${que} complet${o}. ¿Me ${lo} podés volver a mandar?`,
      proveedor: `Tuve un problema para procesar tu ${que}. Una persona del equipo ${lo} va a revisar.`,
      tope_diario: `Recibí tu ${que}. Una persona del equipo ${lo} va a revisar.`,
      formato_no_soportado: clase === 'audio'
        ? 'No puedo escuchar ese formato de audio. ¿Me mandás una nota de voz (manteniendo apretado el micrófono) o me escribís lo que necesitás?'
        : `No puedo abrir ${ese} ${que}. ¿Me ${lo} podés mandar como foto, PDF o audio?`,
      dimensiones: `${el} ${que} es demasiado grande en píxeles para procesar${lo} (máximo ${IMAGEN_CLAUDE.maxLado} x ${IMAGEN_CLAUDE.maxLado}). `
        + `¿Me ${lo} podés mandar como foto común o una captura?`,
    };
    return {
      tipo: 'rechazado',
      motivo,
      linea: `${que[0]!.toUpperCase()}${que.slice(1)} no procesad${o} (${motivo.replace(/_/g, ' ')}, ${e.archivo?.mime ?? 'sin tipo'})`,
      respuesta: respuestas[motivo],
    };
  }

  // ---------------- Responder y derivar ----------------

  /** Lo que corre la cola por cada mensaje. */
  async procesar(t: TrabajoCola): Promise<void> {
    const e = JSON.parse(t.datos) as Entrante;
    let entendido: Entendido;
    if (t.resultado) entendido = JSON.parse(t.resultado) as Entendido;
    else {
      entendido = await this.entender(e);
      this.d.almacen.guardarResultado(t.id, JSON.stringify(entendido));
    }
    await this.registrarYResponder(e, entendido);
    this.d.log.info('mensaje procesado', { mensaje: e.id, tipo: entendido.tipo, intento: t.intentos });
  }

  /** Lo que corre la cola cuando un trabajo se quedó sin reintentos: avisar al cliente y pasarlo a una persona. */
  async alFallar(t: TrabajoCola, error: unknown): Promise<void> {
    const e = JSON.parse(t.datos) as Entrante;
    const que = NOMBRE_TIPO[e.tipo] ?? 'mensaje';
    await this.registrarYResponder(e, {
      tipo: 'rechazado',
      motivo: 'proveedor',
      linea: `${que[0]!.toUpperCase()}${que.slice(1)} que no se pudo procesar (falló varias veces)`
        + ` (${error instanceof Error ? recortar(error.message, 120) : 'error'})`,
      respuesta: `Tuvimos un problema para procesar tu ${que}. Una persona del equipo ${femenino(e.tipo) ? 'la' : 'lo'} va a revisar.`,
    });
  }

  private async registrarYResponder(e: Entrante, en: Entendido): Promise<void> {
    const { almacen, config } = this.d;
    const ahora = this.ahora();
    const base = {
      telefono: e.de, tipo: en.tipo, archivoId: e.archivo?.id ?? null, archivoMime: e.archivo?.mime ?? null, creado: ahora,
    };
    // El mensaje del cliente se guarda con la hora en que lo mandó (si la cola se atrasó, el resumen no miente).
    const entrante = { ...base, mensajeId: e.id, direccion: 'entrante' as const, texto: en.linea, creado: e.fecha };

    if (SILENCIOSOS.has(en.tipo)) {
      const abierta = almacen.pendienteDe(e.de);
      almacen.guardarMensaje({ ...entrante, derivacionId: abierta?.id ?? null });
      return;
    }

    const der = almacen.abrirDerivacion(e.de, e.nombre, e.id, ahora);
    const nueva = der.mensajeOrigen === e.id;
    almacen.guardarMensaje({ ...entrante, derivacionId: der.id });

    if (nueva && !der.avisada) await this.avisarAgente(der, e, en);

    let respuesta = en.respuesta;
    if (en.tipo === 'texto') {
      // Al texto no se le repite lo que dijo: solo un acuse la primera vez.
      respuesta = nueva && config.ACUSE_RECIBO
        ? `Hola${e.nombre ? ` ${recortar(e.nombre, 40)}` : ''}, recibimos tu mensaje. Una persona del equipo de ${config.NOMBRE_NEGOCIO} te responde a la brevedad.`
        : undefined;
    } else if (respuesta && en.cierre) {
      respuesta += nueva
        ? ` Ya se lo pasé a una persona del equipo de ${config.NOMBRE_NEGOCIO}, te responde a la brevedad.`
        : ' Lo sumé a tu consulta.';
    }
    if (!respuesta) return;
    await this.d.whatsapp.enviarTexto(e.de, respuesta);
    almacen.guardarMensaje({ ...base, tipo: 'texto', archivoId: null, archivoMime: null, mensajeId: null, direccion: 'bot', texto: respuesta, derivacionId: der.id });
  }

  /** Aviso a la persona que atiende (si hay AGENTE_TELEFONO). Si falla, no frena la respuesta al cliente. */
  private async avisarAgente(der: Derivacion, e: Entrante, en: Entendido): Promise<void> {
    const tel = this.d.config.AGENTE_TELEFONO;
    if (!tel) return;
    const texto = [
      `Chat nuevo para atender (#${der.id})`,
      `Cliente: ${e.nombre ? `${recortar(e.nombre, 40)} ` : ''}${mostrar(e.de)}`,
      `${this.hora(e.fecha)} - ${recortar(en.linea, 900)}`,
    ].join('\n');
    try {
      await this.d.whatsapp.enviarTexto(tel, texto);
      this.d.almacen.marcarAvisada(der.id);
    } catch (err) {
      this.d.log.warn('no se pudo avisar al agente', { derivacion: der.id, error: err });
    }
  }

  // ---------------- Para el panel ----------------

  /** Resumen para la persona: una línea por mensaje del cliente, con hora local. */
  resumen(der: Derivacion): string {
    return this.d.almacen
      .mensajesDeDerivacion(der.id)
      .map((m) => `[${this.hora(m.creado)}] ${m.texto}`)
      .join('\n');
  }

  async responderComoAgente(telefono: string, texto: string, cerrar: boolean): Promise<{ derivacionCerrada: boolean }> {
    const { almacen, whatsapp } = this.d;
    try {
      await whatsapp.enviarTexto(telefono, texto);
    } catch (err) {
      this.d.log.warn('no se pudo enviar la respuesta del agente', { telefono, error: err });
      const x = err instanceof ErrorProceso ? explicarErrorMeta(err.codigoMeta) : undefined;
      throw new ErrorApi(502, 'WHATSAPP_RECHAZO', x
        ? `WhatsApp no aceptó el mensaje (error ${x.codigo}). ${x.que} Arreglo: ${x.arreglo}`
        : 'WhatsApp no aceptó el mensaje. Si pasaron más de 24 h desde el último mensaje del cliente, hace falta una plantilla aprobada.');
    }
    const der = almacen.pendienteDe(telefono);
    almacen.guardarMensaje({
      mensajeId: null, telefono, direccion: 'agente', tipo: 'texto', texto, archivoId: null, archivoMime: null,
      derivacionId: der?.id ?? null, creado: this.ahora(),
    });
    const derivacionCerrada = cerrar && der ? almacen.cerrarDerivacion(der.id, this.ahora()) : false;
    return { derivacionCerrada };
  }
}
