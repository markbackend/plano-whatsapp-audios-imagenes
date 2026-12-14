// Versiones falsas de WhatsApp, transcripción y visión: todo funciona sin internet ni cuentas.
// Convención para pruebas y demo: si el archivo contiene "TEXTO:<algo>", el falso "entiende" <algo>.
import { createHash } from 'node:crypto';
import { ErrorProceso } from './errores.ts';
import { tipoImagenParaClaude, type Analisis, type Analizador } from './ia/analizador.ts';
import { formatoParaOpenAI, type Transcriptor } from './ia/transcriptor.ts';
import { mb } from './medios/politica.ts';
import type { ApiWhatsApp, ArchivoBajado } from './whatsapp/cliente.ts';

function textoEmbebido(bytes: Buffer): string | undefined {
  const s = bytes.toString('utf8');
  const i = s.indexOf('TEXTO:');
  if (i < 0) return undefined;
  return s.slice(i + 6).split('\n')[0]!.replace(/[\u0000-\u001f]/g, '').trim();
}

/** Programa fallas: `fallar(2, error)` hace que las próximas 2 llamadas fallen con ese error. */
class ConFallas {
  private fallas: Error[] = [];
  llamadas = 0;
  fallar(veces: number, error: Error): void {
    for (let i = 0; i < veces; i++) this.fallas.push(error);
  }
  protected antes(): void {
    this.llamadas++;
    const e = this.fallas.shift();
    if (e) throw e;
  }
}

export interface Enviado {
  para: string;
  texto: string;
}

export class WhatsAppFalso extends ConFallas implements ApiWhatsApp {
  readonly archivos = new Map<string, ArchivoBajado>();
  readonly enviados: Enviado[] = [];
  private fallasEnvio: Error[] = [];

  /** Simula que el cliente subió un archivo a Meta. Devuelve el sha256 en hex (como lo mandaría el aviso). */
  subir(id: string, bytes: Buffer, mime: string): string {
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    this.archivos.set(id, { bytes, mime, sha256 });
    return sha256;
  }

  fallarEnvio(veces: number, error: Error): void {
    for (let i = 0; i < veces; i++) this.fallasEnvio.push(error);
  }

  async bajarArchivo(mediaId: string, maxBytes: number): Promise<ArchivoBajado> {
    this.antes();
    const a = this.archivos.get(mediaId);
    if (!a) throw new ErrorProceso(`No existe el archivo ${mediaId}`, { transitorio: false, motivo: 'archivo_vencido' });
    if (a.bytes.length > maxBytes) {
      throw new ErrorProceso(`El archivo pesa ${a.bytes.length} bytes (máximo ${maxBytes})`, { transitorio: false, motivo: 'muy_grande' });
    }
    return { ...a, bytes: Buffer.from(a.bytes) };
  }

  async enviarTexto(para: string, texto: string): Promise<string> {
    const e = this.fallasEnvio.shift();
    if (e) throw e;
    this.enviados.push({ para, texto });
    return `wamid.falso.${this.enviados.length}`;
  }
}

export class TranscriptorFalso extends ConFallas implements Transcriptor {
  readonly nombre = 'falso';
  /** Formato con que se habría mandado a OpenAI (para las pruebas). */
  ultimoFormato?: { extension: string; mime: string };
  async transcribir({ bytes, mime }: { bytes: Buffer; mime: string }): Promise<{ texto: string }> {
    // Mismos controles que el proveedor real: lo que OpenAI no acepta tampoco pasa en modo falso.
    this.ultimoFormato = formatoParaOpenAI(bytes, mime);
    this.antes();
    return { texto: textoEmbebido(bytes) ?? `(audio de ${mb(bytes.length)} sin texto de prueba)` };
  }
}

export class AnalizadorFalso extends ConFallas implements Analizador {
  readonly nombre = 'falso';

  private analizar(bytes: Buffer, que: string): Analisis {
    const texto = textoEmbebido(bytes);
    const datos: Record<string, string> = {};
    const monto = texto?.match(/\$\s?[\d.]+(,\d+)?/);
    if (monto) datos.monto = monto[0];
    const fecha = texto?.match(/\d{2}\/\d{2}\/\d{4}/);
    if (fecha) datos.fecha = fecha[0];
    const tipo = /transferencia|comprobante|pago/i.test(texto ?? '') ? 'comprobante_pago' : 'otro';
    return { descripcion: texto || `${que} de ${mb(bytes.length)} (IA falsa: sin texto de prueba)`, tipo, datos };
  }

  /** media_type con que se habría mandado a Claude (para las pruebas). */
  ultimoTipo?: string;
  async analizarImagen({ bytes, mime }: { bytes: Buffer; mime: string; leyenda?: string }): Promise<Analisis> {
    this.ultimoTipo = tipoImagenParaClaude(bytes, mime);
    this.antes();
    return this.analizar(bytes, 'Imagen');
  }

  async analizarPdf({ bytes }: { bytes: Buffer; nombre?: string; leyenda?: string }): Promise<Analisis> {
    this.antes();
    return this.analizar(bytes, 'PDF');
  }
}

/** Archivos de ejemplo chiquitos pero con cabeceras reales (pasan el control de "números mágicos"). */
export const ejemplos = {
  notaDeVoz: (texto: string) => Buffer.concat([Buffer.from('OggS\u0000\u0002', 'latin1'), Buffer.alloc(20), Buffer.from(`TEXTO:${texto}\n`)]),
  png: (texto: string) =>
    Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(16), Buffer.from(`TEXTO:${texto}\n`)]),
  jpeg: (texto: string) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(16), Buffer.from(`TEXTO:${texto}\n`)]),
  pdf: (texto: string) => Buffer.from(`%PDF-1.4\n%falso\nTEXTO:${texto}\n%%EOF\n`),
};
