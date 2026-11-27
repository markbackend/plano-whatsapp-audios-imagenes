// Arranque como en producción: armar() sin reloj ni falsos inyectados, cola con temporizador real,
// base en un archivo temporal, y el proceso de verdad (npm start) con su apagado ordenado.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { armar } from '../src/armar.ts';
import { ejemplos, type WhatsAppFalso } from '../src/falsos.ts';
import { loggerMudo } from '../src/logger.ts';
import { firmar } from '../src/whatsapp/firma.ts';
import { aviso, CLIENTE, configPrueba, msg, SECRETO } from './ayudante.ts';

describe('arranque real', () => {
  test('armar() con valores por defecto: la cola procesa sola con su temporizador y la base persiste', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'plano-wa-'));
    const ruta = join(dir, 'datos', 'asistente.db');
    try {
      const r = armar(configPrueba({ RUTA_BASE: ruta }), loggerMudo());
      const wa = r.whatsapp as WhatsAppFalso;
      wa.subir('AUD-1', ejemplos.notaDeVoz('hola'), 'audio/ogg');
      r.cola.iniciar();
      const srv = r.app.listen(0, '127.0.0.1');
      await new Promise((ok) => srv.once('listening', ok));
      const cuerpo = JSON.stringify(aviso([msg.audio('AUD-1')]));
      const res = await fetch(`http://127.0.0.1:${(srv.address() as AddressInfo).port}/webhook`, {
        method: 'POST', headers: { 'x-hub-signature-256': firmar(cuerpo, SECRETO), 'content-type': 'application/json' }, body: cuerpo,
      });
      assert.equal(res.status, 200);
      for (let i = 0; i < 50 && wa.enviados.filter((m) => m.para === CLIENTE).length === 0; i++) {
        await new Promise((ok) => setTimeout(ok, 20));
      }
      assert.match(wa.enviados.find((m) => m.para === CLIENTE)?.texto ?? '', /Escuché tu audio: «hola»/);
      await r.cola.detener();
      srv.closeAllConnections();
      srv.close();
      r.almacen.cerrar();

      // Reabrir la base: el chat sigue ahí.
      const r2 = armar(configPrueba({ RUTA_BASE: ruta }), loggerMudo());
      assert.equal(r2.almacen.derivaciones('pendiente', 10).length, 1);
      r2.almacen.cerrar();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('npm start: arranca, responde /salud y con config inválida sale con error claro', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'plano-wa-'));
    const correr = (env: Record<string, string>) => spawn(process.execPath, ['src/servidor.ts'], {
      env: { PATH: process.env.PATH ?? '', SYSTEMROOT: process.env.SYSTEMROOT ?? '', ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    try {
      const p = correr({ PORT: '0', HOST: '127.0.0.1', RUTA_BASE: join(dir, 'a.db') });
      const puerto = await new Promise<number>((ok, mal) => {
        let salida = '';
        p.stdout.on('data', (b) => {
          salida += b;
          const m = salida.match(/"msg":"servidor listo","puerto":(\d+)/);
          if (m) ok(Number(m[1]));
        });
        p.on('exit', () => mal(new Error(`salió antes de tiempo: ${salida}`)));
      });
      const s = await (await fetch(`http://127.0.0.1:${puerto}/salud`)).json();
      assert.equal(s.ok, true);
      assert.equal(s.modo, 'falso');
      p.kill('SIGTERM');
      await new Promise((ok) => p.once('exit', ok));

      const mala = correr({ MODO: 'real', RUTA_BASE: join(dir, 'b.db') });
      let err = '';
      mala.stderr.on('data', (b) => { err += b; });
      const codigo = await new Promise((ok) => mala.once('exit', ok));
      assert.equal(codigo, 1);
      assert.match(err, /Configuración inválida[\s\S]*WHATSAPP_TOKEN/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
