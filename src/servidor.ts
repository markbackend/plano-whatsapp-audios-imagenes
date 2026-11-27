// Punto de entrada: carga la config, arma todo, arranca la cola y abre el puerto. Apagado ordenado con SIGTERM.
import { armar } from './armar.ts';
import { cargarConfig } from './config.ts';
import { crearLogger } from './logger.ts';

const log = crearLogger(process.env.NIVEL_LOG === 'debug' ? 'debug' : 'info');

let config;
try {
  config = cargarConfig();
} catch (e) {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
}

const { app, cola, almacen } = armar(config, log);
cola.iniciar();

const servidor = app.listen(config.PORT, config.HOST, () => {
  const dir = servidor.address();
  const puerto = typeof dir === 'object' && dir ? dir.port : config.PORT;
  log.info('servidor listo', { puerto, modo: config.MODO });
  if (config.MODO === 'falso') log.warn('MODO=falso: WhatsApp e IA simulados, no se envía nada real');
});

let apagando = false;
async function apagar(senal: string) {
  if (apagando) return;
  apagando = true;
  log.info('apagando', { senal });
  servidor.close();
  servidor.closeIdleConnections();
  await cola.detener();
  almacen.cerrar();
  process.exit(0);
}
process.on('SIGTERM', () => void apagar('SIGTERM'));
process.on('SIGINT', () => void apagar('SIGINT'));
