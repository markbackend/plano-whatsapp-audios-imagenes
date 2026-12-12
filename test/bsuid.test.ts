// Usuarios con nombre de usuario de WhatsApp: llegan solo con BSUID (from_user_id) y se les contesta con 'recipient'.
// Doc: https://developers.facebook.com/documentation/business-messaging/whatsapp/business-scoped-user-ids (consultada 2026-12-12)
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { ErrorProceso } from '../src/errores.ts';
import { ejemplos } from '../src/falsos.ts';
import type { Fetch } from '../src/http.ts';
import { WhatsAppGraph } from '../src/whatsapp/cliente.ts';
import { admin, crearEntorno, type Entorno, idMensaje, postWebhook } from './ayudante.ts';

const BSUID = 'US.13491208655302741918'; // el ejemplo de la doc de Meta

function graphQueAnota() {
  const cuerpos: Record<string, unknown>[] = [];
  const f = (async (_url: string | URL | Request, init: RequestInit = {}) => {
    cuerpos.push(JSON.parse(String(init.body)));
    return new Response(JSON.stringify({ messaging_product: 'whatsapp', messages: [{ id: 'wamid.X' }] }),
      { status: 200, headers: { 'content-type': 'application/json' } });
  }) as Fetch;
  const g = new WhatsAppGraph({ token: 'T', phoneNumberId: 'PHONE_ID', version: 'v27.0', hostsPermitidos: [], timeoutMs: 2000, fetch: f });
  return { g, cuerpos };
}

/** Aviso como el de la doc para un usuario con nombre de usuario y sin teléfono disponible. */
function avisoSoloBsuid(mensaje: Record<string, unknown>) {
  return {
    object: 'whatsapp_business_account',
    entry: [{ id: 'WABA_ID', changes: [{ field: 'messages', value: {
      messaging_product: 'whatsapp',
      metadata: { display_phone_number: '5491100000000', phone_number_id: 'PHONE_ID' },
      contacts: [{ profile: { name: 'Sheena', username: '@sheena' }, user_id: BSUID }],
      messages: [{ from_user_id: BSUID, id: idMensaje(), timestamp: '1795791600', ...mensaje }],
    } }] }],
  };
}

describe('BSUID: envío', () => {
  test('a un teléfono manda "to"; a un BSUID manda "recipient" y no "to"', async () => {
    const { g, cuerpos } = graphQueAnota();
    await g.enviarTexto('5491122334455', 'hola');
    await g.enviarTexto(BSUID, 'hola');
    await g.enviarTexto('ENT.AR.ABC123', 'hola'); // BSUID "padre"
    assert.equal(cuerpos[0]!.to, '5491122334455');
    assert.equal(cuerpos[0]!.recipient, undefined);
    assert.equal(cuerpos[1]!.recipient, BSUID);
    assert.equal(cuerpos[1]!.to, undefined);
    assert.equal(cuerpos[2]!.recipient, 'ENT.AR.ABC123');
  });
});

describe('BSUID: de punta a punta', () => {
  let e: Entorno;
  beforeEach(async () => { e = await crearEntorno(); });
  afterEach(async () => { await e.cerrar(); });

  test('un audio de alguien sin teléfono se responde a su BSUID y el panel abre y contesta ese chat', async () => {
    e.whatsapp.subir('AUD-B', ejemplos.notaDeVoz('quiero un presupuesto'), 'audio/ogg');
    await postWebhook(e.url, avisoSoloBsuid({ type: 'audio', audio: { id: 'AUD-B', mime_type: 'audio/ogg; codecs=opus', voice: true } }));
    await e.procesar();
    assert.match(e.whatsapp.enviados.find((m) => m.para === BSUID)?.texto ?? '', /quiero un presupuesto/);

    const conv = await admin(e.url, `/conversaciones/${BSUID}`);
    assert.equal(conv.status, 200);
    const resp = await admin(e.url, `/conversaciones/${BSUID}/responder`, { method: 'POST', body: JSON.stringify({ texto: 'Te paso el presupuesto' }) });
    assert.equal(resp.status, 200);
    assert.ok(e.whatsapp.enviados.some((m) => m.para === BSUID && m.texto === 'Te paso el presupuesto'));
  });

  test('el aviso al agente no le pone "+" a un BSUID', async () => {
    await postWebhook(e.url, avisoSoloBsuid({ type: 'text', text: { body: 'hola' } }));
    await e.procesar();
    const aviso = e.whatsapp.enviados.find((m) => m.texto.startsWith('Chat nuevo'));
    if (aviso) {
      assert.doesNotMatch(aviso.texto, /\+US\./);
      assert.match(aviso.texto, /US\.13491208655302741918/);
    }
  });

  test('si Meta rechaza la respuesta del panel, el 502 explica el código y el paso (ej. 131030 del número de prueba)', async () => {
    await postWebhook(e.url, avisoSoloBsuid({ type: 'text', text: { body: 'hola' } }));
    await e.procesar();
    e.whatsapp.fallarEnvio(1, new ErrorProceso('Meta (enviar) respondió 400', { transitorio: false, codigoMeta: 131030 }));
    const r = await admin(e.url, `/conversaciones/${BSUID}/responder`, { method: 'POST', body: JSON.stringify({ texto: 'hola' }) });
    assert.equal(r.status, 502);
    assert.match((await r.json()).error.mensaje, /error 131030[\s\S]*Administrar lista de números/);
  });

  test('el panel sigue rechazando identificadores raros', async () => {
    assert.equal((await admin(e.url, '/conversaciones/..%2Fsecreto')).status, 422);
    assert.equal((await admin(e.url, '/conversaciones/us.123')).status, 422);
  });
});
