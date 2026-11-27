// Webhook de Meta: verificación, firma, respuesta inmediata (sin procesar adentro) y duplicados.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { ejemplos } from '../src/falsos.ts';
import { aviso, crearEntorno, type Entorno, msg, postWebhook, VERIFY } from './ayudante.ts';

describe('webhook', () => {
  let e: Entorno;
  before(async () => { e = await crearEntorno(); });
  after(async () => { await e.cerrar(); });

  test('GET de verificación devuelve el challenge solo con el token correcto', async () => {
    const ok = await fetch(`${e.url}/webhook?hub.mode=subscribe&hub.verify_token=${VERIFY}&hub.challenge=1158201444`);
    assert.equal(ok.status, 200);
    assert.equal(await ok.text(), '1158201444');
    const mal = await fetch(`${e.url}/webhook?hub.mode=subscribe&hub.verify_token=otro&hub.challenge=1`);
    assert.equal(mal.status, 403);
    const sinModo = await fetch(`${e.url}/webhook?hub.verify_token=${VERIFY}&hub.challenge=1`);
    assert.equal(sinModo.status, 403);
  });

  test('el challenge no se refleja si trae HTML (evita XSS reflejado)', async () => {
    const r = await fetch(`${e.url}/webhook?hub.mode=subscribe&hub.verify_token=${VERIFY}&hub.challenge=%3Cscript%3E`);
    assert.equal(r.status, 403);
  });

  test('POST sin firma o con firma de otro secreto → 401 y no encola nada', async () => {
    const cuerpo = aviso([msg.texto('hola')]);
    assert.equal((await postWebhook(e.url, cuerpo, { firma: '' })).status, 401);
    assert.equal((await postWebhook(e.url, cuerpo, { secreto: 'otro' })).status, 401);
    assert.equal(e.almacen.estadoCola().pendiente, 0);
  });

  test('firma válida pero JSON roto → 400', async () => {
    const r = await postWebhook(e.url, '{"entry": [', {});
    assert.equal(r.status, 400);
    assert.equal((await r.json()).error.codigo, 'JSON_INVALIDO');
  });

  test('cuerpo de más de 3 MB → 413', async () => {
    const r = await postWebhook(e.url, JSON.stringify({ relleno: 'x'.repeat(3.2 * 1024 * 1024) }));
    assert.equal(r.status, 413);
  });

  test('responde 200 al instante y deja el trabajo en la cola (no llama a la IA dentro del webhook)', async () => {
    e.whatsapp.subir('MEDIA-1', ejemplos.notaDeVoz('hola'), 'audio/ogg');
    const r = await postWebhook(e.url, aviso([msg.audio('MEDIA-1')]));
    assert.equal(r.status, 200);
    assert.equal(e.transcriptor.llamadas, 0);
    assert.equal(e.whatsapp.llamadas, 0);
    assert.equal(e.almacen.estadoCola().pendiente, 1);
  });

  test('el mismo aviso repetido (reintento de Meta) se encola una sola vez', async () => {
    const m = msg.texto('repetido');
    const antes = e.almacen.estadoCola().pendiente;
    for (let i = 0; i < 3; i++) assert.equal((await postWebhook(e.url, aviso([m]))).status, 200);
    assert.equal(e.almacen.estadoCola().pendiente, antes + 1);
  });

  test('avisos de estados (entregado, leído) responden 200 y no encolan', async () => {
    const antes = e.almacen.estadoCola().pendiente;
    const estados = { entry: [{ changes: [{ value: { statuses: [{ id: 'wamid.x', status: 'delivered' }] } }] }] };
    assert.equal((await postWebhook(e.url, estados)).status, 200);
    assert.equal(e.almacen.estadoCola().pendiente, antes);
  });

  test('salud, 404 uniforme y encabezados de seguridad', async () => {
    const s = await fetch(`${e.url}/salud`);
    const j = await s.json();
    assert.equal(j.ok, true);
    assert.deepEqual(j.proveedores, { transcripcion: 'falso', vision: 'falso' });
    assert.equal(s.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(s.headers.get('x-powered-by'), null);
    const n = await fetch(`${e.url}/no-existe`);
    assert.equal(n.status, 404);
    const cuerpo = await n.json();
    assert.equal(cuerpo.error.codigo, 'NO_ENCONTRADO');
    assert.ok(cuerpo.error.idPedido);
  });
});
