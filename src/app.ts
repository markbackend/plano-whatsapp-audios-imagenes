// Servidor HTTP: webhook de Meta, salud y API del panel para las personas que atienden.
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import express, { type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import type { Almacen } from './almacen.ts';
import type { Asistente } from './asistente.ts';
import type { Cola } from './cola.ts';
import type { Config } from './config.ts';
import { ErrorApi, ErrorProceso } from './errores.ts';
import type { Logger } from './logger.ts';
import { clasificar, extension, limitePara, mimeBase } from './medios/politica.ts';
import { leerMensajes } from './whatsapp/avisos.ts';
import type { ApiWhatsApp } from './whatsapp/cliente.ts';
import { esDestinatarioValido } from './whatsapp/destinatario.ts';
import { firmaValida } from './whatsapp/firma.ts';

export interface DepsApp {
  config: Config;
  almacen: Almacen;
  cola: Cola;
  asistente: Asistente;
  whatsapp: ApiWhatsApp;
  log: Logger;
  proveedores: { transcripcion: string; vision: string };
}

// Teléfono (solo números, con código de país) o BSUID (US.1234..., si el cliente no comparte el teléfono).
const TELEFONO = z.string().refine(esDestinatarioValido, 'Teléfono inválido (solo números, con código de país) o BSUID inválido (ej. US.13491208655302741918)');
const ID_ARCHIVO = z.string().regex(/^[A-Za-z0-9_.-]{1,128}$/);
const esquemaRespuesta = z.object({
  texto: z.string().trim().min(1).max(4096),
  cerrar: z.boolean().default(false),
});
const esquemaLista = z.object({
  estado: z.enum(['pendiente', 'atendida']).default('pendiente'),
  limite: z.coerce.number().int().min(1).max(200).default(50),
});

function sha(texto: string): Buffer {
  return createHash('sha256').update(texto).digest();
}

export function crearApp(d: DepsApp): express.Express {
  const { config, almacen, cola, asistente, log } = d;
  const app = express();
  app.disable('x-powered-by');
  if (config.TRUST_PROXY > 0) app.set('trust proxy', config.TRUST_PROXY);

  // Id de pedido + encabezados de seguridad básicos (la API no sirve HTML).
  app.use((req, res, next) => {
    const id = randomUUID();
    res.locals.idPedido = id;
    res.set({ 'X-Request-Id': id, 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer' });
    const inicio = performance.now();
    res.on('finish', () => {
      log.info('pedido', { id, metodo: req.method, ruta: req.path, estado: res.statusCode, ms: Math.round(performance.now() - inicio) });
    });
    next();
  });

  app.get('/salud', (_req, res) => {
    res.json({ ok: true, modo: config.MODO, proveedores: d.proveedores, cola: almacen.estadoCola() });
  });

  // ---------- Webhook de Meta ----------

  // Verificación: Meta llama con hub.mode=subscribe, hub.verify_token y hub.challenge.
  app.get('/webhook', (req, res) => {
    const modo = req.query['hub.mode'];
    const token = req.query['hub.verify_token'];
    const desafio = req.query['hub.challenge'];
    const esperado = config.WHATSAPP_VERIFY_TOKEN;
    const ok = modo === 'subscribe' && typeof token === 'string' && esperado !== ''
      && timingSafeEqual(sha(token), sha(esperado));
    if (ok && typeof desafio === 'string' && /^[\w-]{1,200}$/.test(desafio)) {
      res.type('text/plain').send(desafio);
      return;
    }
    res.sendStatus(403);
  });

  // Avisos: cuerpo CRUDO (la firma es sobre los bytes exactos), firma, encolar y 200 al instante.
  app.post('/webhook', express.raw({ type: '*/*', limit: '3mb' }), (req, res) => {
    const cuerpo = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    if (!firmaValida(cuerpo, req.get('x-hub-signature-256'), config.WHATSAPP_APP_SECRET)) {
      log.warn('webhook con firma inválida', { ip: req.ip });
      throw new ErrorApi(401, 'FIRMA_INVALIDA', 'Firma inválida');
    }
    let aviso: unknown;
    try {
      aviso = JSON.parse(cuerpo.toString('utf8'));
    } catch {
      throw new ErrorApi(400, 'JSON_INVALIDO', 'El cuerpo no es JSON');
    }
    let nuevos = 0;
    let repetidos = 0;
    let ignorados = 0;
    for (const m of leerMensajes(aviso)) {
      // Una app suscrita a un WABA recibe los avisos de TODOS sus números: solo se atiende el configurado.
      const otroNumero = config.WHATSAPP_PHONE_NUMBER_ID !== '' && m.numeroId !== undefined
        && m.numeroId !== config.WHATSAPP_PHONE_NUMBER_ID;
      // El agente le escribe al número para abrir la ventana de 24 h de los avisos: no es un cliente.
      const esAgente = config.AGENTE_TELEFONO !== '' && m.de === config.AGENTE_TELEFONO;
      if (otroNumero || esAgente) {
        ignorados++;
        continue;
      }
      if (cola.encolar(m.id, m.de, m)) nuevos++;
      else repetidos++;
    }
    if (nuevos || repetidos || ignorados) log.info('webhook', { nuevos, repetidos, ignorados });
    res.status(200).json({ ok: true });
  });

  // ---------- Panel (API para las personas que atienden) ----------

  const admin = express.Router();
  admin.use((req, _res, next: NextFunction) => {
    if (!config.ADMIN_CLAVE) throw new ErrorApi(503, 'PANEL_DESACTIVADO', 'Configurá ADMIN_CLAVE para usar el panel');
    const enviada = (req.get('authorization') ?? '').replace(/^Bearer\s+/i, '');
    if (!enviada || !timingSafeEqual(sha(enviada), sha(config.ADMIN_CLAVE))) {
      throw new ErrorApi(401, 'NO_AUTORIZADO', 'Falta la clave o es incorrecta');
    }
    next();
  });
  admin.use(express.json({ limit: '20kb' }));

  admin.get('/derivaciones', (req, res) => {
    const q = esquemaLista.safeParse(req.query);
    if (!q.success) throw new ErrorApi(422, 'DATOS_INVALIDOS', 'Parámetros inválidos', q.error.issues.map((i) => i.message));
    const lista = almacen.derivaciones(q.data.estado, q.data.limite).map((der) => ({ ...der, resumen: asistente.resumen(der) }));
    res.json({ derivaciones: lista });
  });

  admin.post('/derivaciones/:id/cerrar', (req, res) => {
    const id = z.coerce.number().int().positive().safeParse(req.params.id);
    if (!id.success || !almacen.derivacion(id.data)) throw new ErrorApi(404, 'NO_ENCONTRADO', 'No existe esa derivación');
    const cerrada = almacen.cerrarDerivacion(id.data, new Date().toISOString());
    res.json({ cerrada });
  });

  admin.get('/conversaciones/:telefono', (req, res) => {
    const tel = TELEFONO.safeParse(req.params.telefono);
    if (!tel.success) throw new ErrorApi(422, 'DATOS_INVALIDOS', tel.error.issues[0]?.message ?? 'Teléfono inválido');
    const limite = z.coerce.number().int().min(1).max(500).catch(100).parse(req.query.limite ?? 100);
    res.json({ telefono: tel.data, mensajes: almacen.mensajes(tel.data, limite) });
  });

  admin.post('/conversaciones/:telefono/responder', async (req, res) => {
    const tel = TELEFONO.safeParse(req.params.telefono);
    if (!tel.success) throw new ErrorApi(422, 'DATOS_INVALIDOS', tel.error.issues[0]?.message ?? 'Teléfono inválido');
    const cuerpo = esquemaRespuesta.safeParse(req.body);
    if (!cuerpo.success) {
      throw new ErrorApi(422, 'DATOS_INVALIDOS', 'Revisá los campos',
        cuerpo.error.issues.map((i) => ({ campo: i.path.join('.'), mensaje: i.message })));
    }
    if (almacen.mensajes(tel.data, 1).length === 0) throw new ErrorApi(404, 'NO_ENCONTRADO', 'No hay conversación con ese teléfono');
    const r = await asistente.responderComoAgente(tel.data, cuerpo.data.texto, cuerpo.data.cerrar);
    res.json({ enviado: true, ...r });
  });

  // Ver el archivo original que mandó el cliente (se baja de Meta en el momento; dura 7 días allá).
  admin.get('/archivos/:id', async (req, res) => {
    const id = ID_ARCHIVO.safeParse(req.params.id);
    const conocido = id.success ? almacen.archivoConocido(id.data) : undefined;
    if (!id.success || !conocido) throw new ErrorApi(404, 'NO_ENCONTRADO', 'No existe ese archivo');
    // La clase sale del MIME (el tipo guardado puede ser "rechazado" si no se pudo procesar en su momento).
    const clase = ['audio', 'image', 'document'].map((t) => clasificar(t, conocido.mime)).find((c) => c !== null) ?? null;
    if (!clase || clase === 'otro_documento') {
      throw new ErrorApi(415, 'TIPO_NO_DISPONIBLE', 'Este tipo de archivo se ve desde WhatsApp Business, no desde el panel');
    }
    try {
      const a = await d.whatsapp.bajarArchivo(id.data, limitePara(clase, config.limites));
      res.set({
        'Content-Type': mimeBase(conocido.mime),
        'Content-Disposition': `attachment; filename="archivo-${id.data.slice(0, 40)}.${extension(conocido.mime)}"`,
        'Cache-Control': 'no-store',
      });
      res.send(a.bytes);
    } catch (e) {
      if (e instanceof ErrorProceso && e.motivo === 'archivo_vencido') {
        throw new ErrorApi(410, 'ARCHIVO_VENCIDO', 'Meta ya no tiene el archivo (pasaron más de 7 días)');
      }
      throw new ErrorApi(502, 'META_NO_DISPONIBLE', 'No se pudo bajar el archivo de Meta, probá de nuevo');
    }
  });

  app.use('/admin', admin);

  // ---------- 404 y errores (formato uniforme, sin detalles internos) ----------

  app.use((_req, _res) => {
    throw new ErrorApi(404, 'NO_ENCONTRADO', 'Ruta inexistente');
  });

  app.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
    const idPedido = res.locals.idPedido as string | undefined;
    let e: ErrorApi;
    if (err instanceof ErrorApi) e = err;
    else if (typeof err === 'object' && err !== null && 'type' in err && err.type === 'entity.parse.failed') {
      e = new ErrorApi(400, 'JSON_INVALIDO', 'El cuerpo no es JSON válido');
    } else if (typeof err === 'object' && err !== null && 'type' in err && err.type === 'entity.too.large') {
      e = new ErrorApi(413, 'MUY_GRANDE', 'El cuerpo es demasiado grande');
    } else {
      log.error('error no controlado', { idPedido, ruta: req.path, error: err instanceof Error ? err : String(err) });
      e = new ErrorApi(500, 'ERROR_INTERNO', 'Error interno');
    }
    res.status(e.estado).json({ error: { codigo: e.codigo, mensaje: e.message, detalles: e.detalles, idPedido } });
  });

  return app;
}
