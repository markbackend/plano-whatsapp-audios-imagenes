// Demo completa sin internet ni cuentas: levanta el servidor con WhatsApp e IA falsos, manda avisos firmados
// como los de Meta (nota de voz, foto de un comprobante, PDF, archivos inválidos), procesa la cola y usa el panel.
// Correr: npm run demo
import type { AddressInfo } from 'node:net';
import { Almacen } from '../src/almacen.ts';
import { armar } from '../src/armar.ts';
import { cargarConfig } from '../src/config.ts';
import { AnalizadorFalso, ejemplos, TranscriptorFalso, WhatsAppFalso } from '../src/falsos.ts';
import { crearLogger } from '../src/logger.ts';
import { firmar } from '../src/whatsapp/firma.ts';

const SECRETO = 'secreto-demo';
const CLAVE = 'clave-del-panel-demo-1234';
const CLIENTE = '5491155550000';
const AGENTE = '5491166660000';
const VERIFICACION = 'verificar-demo';

const inicio = performance.now();
const config = cargarConfig({
  MODO: 'falso', WHATSAPP_APP_SECRET: SECRETO, WHATSAPP_VERIFY_TOKEN: VERIFICACION, ADMIN_CLAVE: CLAVE,
  AGENTE_TELEFONO: AGENTE, NOMBRE_NEGOCIO: 'Ferretería El Tornillo', COLA_ESPERA_BASE_MS: '50',
});
const log = crearLogger('error'); // la demo muestra su propio relato; solo errores del servidor
const whatsapp = new WhatsAppFalso();
const r = armar(config, log, { almacen: new Almacen(':memory:'), whatsapp, transcriptor: new TranscriptorFalso(), analizador: new AnalizadorFalso() });
const servidor = r.app.listen(0, '127.0.0.1');
await new Promise((ok) => servidor.once('listening', ok));
const url = `http://127.0.0.1:${(servidor.address() as AddressInfo).port}`;

let n = 0;
const titulo = (t: string) => console.log(`\n=== ${t} ===`);
const enviadosAntes = { n: 0 };
function mostrarSalientes(desde = 'Bot') {
  for (const m of whatsapp.enviados.slice(enviadosAntes.n)) {
    const quien = m.para === AGENTE ? `${desde} → AGENTE ` : `${desde} → cliente`;
    console.log(`  ${quien}: ${m.texto.replace(/\n/g, '\n                 ')}`);
  }
  enviadosAntes.n = whatsapp.enviados.length;
}

async function webhook(mensaje: Record<string, unknown>, firma?: string) {
  const cuerpo = JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [{ id: 'WABA', changes: [{ field: 'messages', value: {
      messaging_product: 'whatsapp', contacts: [{ profile: { name: 'Marta' }, wa_id: CLIENTE }],
      messages: [{ from: CLIENTE, timestamp: String(Math.floor(Date.now() / 1000)), ...mensaje }],
    } }] }],
  });
  const t0 = performance.now();
  const res = await fetch(`${url}/webhook`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-hub-signature-256': firma ?? firmar(cuerpo, SECRETO) }, body: cuerpo,
  });
  return { estado: res.status, ms: Math.round(performance.now() - t0) };
}

async function clienteManda(descripcion: string, mensaje: Record<string, unknown>) {
  console.log(`  Cliente      : ${descripcion}`);
  const w = await webhook({ id: `wamid.demo.${++n}`, ...mensaje });
  console.log(`  (webhook respondió ${w.estado} en ${w.ms} ms; el trabajo quedó en la cola)`);
  await r.cola.procesarListos();
  mostrarSalientes();
}

const panel = (ruta: string, init: RequestInit = {}) =>
  fetch(`${url}/admin${ruta}`, { ...init, headers: { authorization: `Bearer ${CLAVE}`, 'content-type': 'application/json' } });

try {
  titulo('1. Meta verifica el webhook');
  const v = await fetch(`${url}/webhook?hub.mode=subscribe&hub.verify_token=verificar-demo&hub.challenge=4242`);
  console.log(`  GET /webhook → ${v.status} "${await v.text()}"`);

  titulo('2. Nota de voz');
  whatsapp.subir('AUD-1', ejemplos.notaDeVoz('Hola, necesito 3 metros de caño de 1 pulgada y un codo, ¿tienen?'), 'audio/ogg');
  await clienteManda('[nota de voz 0:07]', { type: 'audio', audio: { id: 'AUD-1', mime_type: 'audio/ogg; codecs=opus', voice: true } });

  titulo('3. Foto del comprobante de pago');
  const sha = whatsapp.subir('IMG-1', ejemplos.jpeg('Comprobante de transferencia a Ferretería El Tornillo por $ 48.300,00 del 27/11/2026'), 'image/jpeg');
  await clienteManda('[foto] "ahí te pagué"', { type: 'image', image: { id: 'IMG-1', mime_type: 'image/jpeg', sha256: sha, caption: 'ahí te pagué' } });

  titulo('4. PDF de un presupuesto');
  whatsapp.subir('PDF-1', ejemplos.pdf('Presupuesto de otra ferretería: total $ 52.000 con envío'), 'application/pdf');
  await clienteManda('[PDF presupuesto-competencia.pdf]', { type: 'document', document: { id: 'PDF-1', mime_type: 'application/pdf', filename: 'presupuesto-competencia.pdf' } });

  titulo('5. Archivos que no pasan los controles');
  whatsapp.subir('IMG-G', Buffer.concat([ejemplos.jpeg('x'), Buffer.alloc(6 * 1024 * 1024)]), 'image/jpeg');
  await clienteManda('[foto de 6 MB]', { type: 'image', image: { id: 'IMG-G', mime_type: 'image/jpeg' } });
  whatsapp.subir('IMG-X', Buffer.from('MZ\x90\x00 esto es un programa'), 'image/jpeg');
  await clienteManda('[un .exe renombrado a .jpg]', { type: 'image', image: { id: 'IMG-X', mime_type: 'image/jpeg' } });

  titulo('6. Seguridad del webhook');
  const repetido = await webhook({ id: 'wamid.demo.1', type: 'text', text: { body: 'repetido' } });
  await r.cola.procesarListos();
  console.log(`  Aviso repetido por Meta → ${repetido.estado}, no se procesa de nuevo (mensajes nuevos al cliente: ${whatsapp.enviados.length - enviadosAntes.n})`);
  const falsa = await webhook({ id: 'wamid.demo.falso', type: 'text', text: { body: 'hola' } }, 'sha256=firma-falsa');
  console.log(`  Aviso con firma falsa → ${falsa.estado} (rechazado)`);

  titulo('7. La persona del equipo abre el panel');
  const { derivaciones } = await (await panel('/derivaciones')).json();
  for (const d of derivaciones) {
    console.log(`  Chat #${d.id} - ${d.nombre} (+${d.telefono}) - ${d.estado}`);
    for (const linea of String(d.resumen).split('\n')) console.log(`    ${linea}`);
  }
  const resp = await panel(`/conversaciones/${CLIENTE}/responder`, {
    method: 'POST',
    body: JSON.stringify({ texto: 'Hola Marta, soy Juan. Sí, tenemos el caño y el codo; el pago de $ 48.300 ya figura. Te lo mandamos mañana.', cerrar: true }),
  });
  console.log(`  POST responder → ${resp.status} ${JSON.stringify(await resp.json())}`);
  mostrarSalientes('Juan');

  const salud = await (await fetch(`${url}/salud`)).json();
  titulo('Resumen');
  console.log(`  Cola: ${JSON.stringify(salud.cola)}`);
  console.log(`  Mensajes enviados por WhatsApp (falso): ${whatsapp.enviados.length}`);
  console.log(`  Demo terminada en ${Math.round(performance.now() - inicio)} ms, sin internet ni claves.`);
} finally {
  servidor.closeAllConnections();
  servidor.close();
  r.almacen.cerrar();
}
