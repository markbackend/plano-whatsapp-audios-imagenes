// npm run verificar: pedidos de solo lectura contra respuestas que imitan las reales de Meta, OpenAI y Anthropic.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { describe, test } from 'node:test';
import type { Fetch } from '../src/http.ts';
import { informe, type Linea, verificar } from '../src/verificar.ts';

const TOKEN = 'EAAJBtokenFalsoQueNoDebeAparecer123';
const OPENAI = 'sk-proj-claveFalsaQueNoDebeAparecer';
const ANTHROPIC = 'sk-ant-claveFalsaQueNoDebeAparecer';
const NUMERO_ID = '106540352242922';
const WABA = '102290129340398';

const ENV_BUENO: Record<string, string> = {
  MODO: 'real',
  WHATSAPP_TOKEN: TOKEN,
  WHATSAPP_PHONE_NUMBER_ID: NUMERO_ID,
  WHATSAPP_VERIFY_TOKEN: 'verificacion-del-webhook-123',
  WHATSAPP_APP_SECRET: 'secreto-de-la-app',
  OPENAI_API_KEY: OPENAI,
  ANTHROPIC_API_KEY: ANTHROPIC,
  ADMIN_CLAVE: 'clave-del-panel-larga-123',
  AGENTE_TELEFONO: '5491122334455',
};

const json = (cuerpo: unknown, estado = 200) =>
  new Response(JSON.stringify(cuerpo), { status: estado, headers: { 'content-type': 'application/json' } });
const errorMeta = (code: number, message: string, type = 'OAuthException') =>
  json({ error: { message, type, code, fbtrace_id: 'AbCdEf123' } }, code === 190 ? 401 : 400);

type Ruta = (url: URL, init: RequestInit) => Response | undefined;

/** API falsa: cada ruta puede cambiarse para simular un error; anota los pedidos. */
function apiFalsa(cambios: Partial<Record<'numero' | 'token' | 'suscripcion' | 'openai' | 'anthropic', Ruta>> = {}) {
  const pedidos: { url: string; metodo: string; headers: Record<string, string> }[] = [];
  const normal: Record<string, Ruta> = {
    numero: () => json({ display_phone_number: '+54 9 11 5555-0000', verified_name: 'Ferretería El Tornillo', quality_rating: 'GREEN',
      code_verification_status: 'VERIFIED', name_status: 'APPROVED', id: NUMERO_ID }),
    token: () => json({ data: { app_id: '123', type: 'SYSTEM_USER', application: 'Mi app', expires_at: 0, is_valid: true,
      scopes: ['whatsapp_business_management', 'whatsapp_business_messaging'],
      granular_scopes: [{ scope: 'whatsapp_business_management', target_ids: [WABA] }, { scope: 'whatsapp_business_messaging', target_ids: [WABA] }] } }),
    suscripcion: () => json({ data: [{ whatsapp_business_api_data: { id: '123', name: 'Mi app', link: 'https://www.facebook.com/games/?app_id=123' } }] }),
    openai: () => json({ id: 'gpt-transcribe', object: 'model', created: 1, owned_by: 'openai' }),
    anthropic: () => json({ type: 'model', id: 'claude-haiku-5-5', display_name: 'Claude Haiku', created_at: '2026-01-01T00:00:00Z' }),
  };
  const r = { ...normal, ...cambios } as Record<string, Ruta>;
  const f = (async (entrada: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(entrada));
    pedidos.push({ url: url.toString(), metodo: init.method ?? 'GET', headers: { ...(init.headers as Record<string, string>) } });
    const p = url.pathname;
    let res: Response | undefined;
    if (url.host === 'graph.facebook.com') {
      if (p.endsWith('/debug_token')) res = r.token!(url, init);
      else if (p.endsWith('/subscribed_apps')) res = r.suscripcion!(url, init);
      else if (p.endsWith(`/${NUMERO_ID}`)) res = r.numero!(url, init);
    } else if (url.host === 'api.openai.com') res = r.openai!(url, init);
    else if (url.host === 'api.anthropic.com') res = r.anthropic!(url, init);
    return res ?? json({ error: { message: 'no encontrado' } }, 404);
  }) as Fetch;
  return { f, pedidos };
}

const de = (lineas: Linea[], estado: string) => lineas.filter((l) => l.estado === estado);
const todo = (lineas: Linea[]) => informe(lineas);

describe('npm run verificar', () => {
  test('todo bien: solo OK, solo pedidos GET, y nunca muestra claves', async () => {
    const { f, pedidos } = apiFalsa();
    const l = await verificar(ENV_BUENO, { fetch: f });
    assert.deepEqual(de(l, 'FALTA'), []);
    assert.deepEqual(de(l, 'AVISO'), []);
    assert.ok(pedidos.length >= 5);
    assert.ok(pedidos.every((p) => p.metodo === 'GET'), 'verificar no puede cambiar nada');
    assert.ok(pedidos.some((p) => p.url.includes(`/v27.0/${WABA}/subscribed_apps`)), 'la WABA sale del token');
    assert.equal(pedidos.find((p) => p.url.includes('anthropic'))?.headers['x-api-key'], ANTHROPIC);
    const texto = todo(l);
    assert.match(texto, /Ferretería El Tornillo/);
    assert.match(texto, /permanente/);
    assert.match(texto, /Listo para la primera prueba real/);
    for (const secreto of [TOKEN, OPENAI, ANTHROPIC]) assert.ok(!texto.includes(secreto));
  });

  test('token vencido (190): FALTA con el paso para sacar un token permanente', async () => {
    const vencido = () => errorMeta(190, 'Error validating access token: Session has expired on Friday, 11-Dec-26 10:00:00 PST.');
    const { f } = apiFalsa({ numero: vencido, token: vencido, suscripcion: vencido });
    const l = await verificar(ENV_BUENO, { fetch: f });
    const faltas = de(l, 'FALTA');
    assert.ok(faltas.some((x) => /error 190/.test(x.texto) && /Usuarios del sistema[\s\S]*Nunca/.test(x.arreglo ?? '')));
    assert.match(todo(l), /Faltan \d+ cosa/);
  });

  test('phone_number_id equivocado (100): FALTA que dice qué número copiar', async () => {
    const { f } = apiFalsa({ numero: () => errorMeta(100, "Unsupported get request. Object with ID '106540352242922' does not exist", 'GraphMethodException') });
    const l = await verificar(ENV_BUENO, { fetch: f });
    const x = de(l, 'FALTA').find((y) => y.texto.includes('WHATSAPP_PHONE_NUMBER_ID'));
    assert.ok(x);
    assert.match(x.arreglo ?? '', /Identificador de número de teléfono/);
  });

  test('si name_status no se acepta (100), repite con campos básicos y no da FALTA', async () => {
    const { f, pedidos } = apiFalsa({
      numero: (url) => url.searchParams.get('fields')?.includes('name_status')
        ? errorMeta(100, '(#100) Tried accessing nonexisting field (name_status)')
        : json({ display_phone_number: '+54 9 11 5555-0000', verified_name: 'Tornillo', quality_rating: 'GREEN', id: NUMERO_ID }),
    });
    const l = await verificar(ENV_BUENO, { fetch: f });
    assert.deepEqual(de(l, 'FALTA'), []);
    assert.equal(pedidos.filter((p) => p.url.includes(`/${NUMERO_ID}?`)).length, 2);
  });

  test('token sin whatsapp_business_messaging y temporal: FALTA y AVISO con la fecha', async () => {
    const { f } = apiFalsa({ token: () => json({ data: { is_valid: true, expires_at: 1797000000, scopes: ['whatsapp_business_management'],
      granular_scopes: [{ scope: 'whatsapp_business_management', target_ids: [WABA] }] } }) });
    const l = await verificar(ENV_BUENO, { fetch: f });
    assert.ok(de(l, 'FALTA').some((x) => /whatsapp_business_messaging/.test(x.texto)));
    assert.ok(de(l, 'AVISO').some((x) => /temporal: vence el 2026-/.test(x.texto)));
  });

  test('debug_token no disponible para este token: solo AVISO, y usa WHATSAPP_WABA_ID', async () => {
    const { f, pedidos } = apiFalsa({ token: () => errorMeta(190, '(#190) This method must be called with an app access token') });
    const l = await verificar({ ...ENV_BUENO, WHATSAPP_WABA_ID: WABA }, { fetch: f });
    assert.deepEqual(de(l, 'FALTA'), []);
    assert.ok(de(l, 'AVISO').some((x) => /permisos del token/.test(x.texto)));
    assert.ok(pedidos.some((p) => p.url.includes(`/${WABA}/subscribed_apps`)));
  });

  test('app sin suscribir a la cuenta: FALTA con el comando exacto (sin el token real)', async () => {
    const { f } = apiFalsa({ suscripcion: () => json({ data: [] }) });
    const l = await verificar(ENV_BUENO, { fetch: f });
    const x = de(l, 'FALTA').find((y) => /NO van a llegar/.test(y.texto));
    assert.ok(x);
    assert.match(x.arreglo ?? '', new RegExp(`POST "https://graph.facebook.com/v27.0/${WABA}/subscribed_apps"`));
    assert.ok(!(x.arreglo ?? '').includes(TOKEN));
  });

  test('OpenAI con clave mala (401) y Anthropic con modelo inexistente: sugiere el modelo exacto de la lista', async () => {
    const { f } = apiFalsa({
      openai: () => json({ error: { message: 'Incorrect API key provided', type: 'invalid_request_error', code: 'invalid_api_key' } }, 401),
      anthropic: (url) => url.pathname.endsWith('/models')
        ? json({ data: [{ type: 'model', id: 'claude-sonnet-5-5' }, { type: 'model', id: 'claude-haiku-5-6' }], has_more: false })
        : json({ type: 'error', error: { type: 'not_found_error', message: 'model: claude-haiku-5-5' } }, 404),
    });
    const l = await verificar(ENV_BUENO, { fetch: f });
    assert.ok(de(l, 'FALTA').some((x) => /OPENAI_API_KEY/.test(x.texto) && /platform\.openai\.com/.test(x.arreglo ?? '')));
    assert.ok(de(l, 'FALTA').some((x) => x.arreglo === 'poné VISION_MODELO=claude-haiku-5-6'));
  });

  test('variables mal puestas: FALTA con el valor exacto, sin llamar a Meta con datos rotos', async () => {
    const { f, pedidos } = apiFalsa();
    const l = await verificar({ ...ENV_BUENO, WHATSAPP_PHONE_NUMBER_ID: '+54 9 11 5555-0000', MAX_MB_AUDIO: '20', MODO: 'falso' }, { fetch: f });
    assert.ok(de(l, 'FALTA').some((x) => x.texto.startsWith('MAX_MB_AUDIO') && x.arreglo === 'poné MAX_MB_AUDIO=16'));
    assert.ok(de(l, 'FALTA').some((x) => x.texto.startsWith('WHATSAPP_PHONE_NUMBER_ID')));
    assert.ok(de(l, 'AVISO').some((x) => /MODO=falso/.test(x.texto) && x.arreglo === 'Cuando todo esté OK, poné MODO=real.'));
    assert.ok(!pedidos.some((p) => p.url.includes('graph.facebook.com')));
  });

  test('AGENTE_TELEFONO argentino sin el 9: AVISO con el número exacto', async () => {
    const { f } = apiFalsa();
    const l = await verificar({ ...ENV_BUENO, AGENTE_TELEFONO: '541122334455' }, { fetch: f });
    assert.ok(de(l, 'AVISO').some((x) => x.arreglo === 'poné AGENTE_TELEFONO=5491122334455'));
  });

  test('sin internet: FALTA clara, no se cuelga', async () => {
    const f = (async () => { throw new TypeError('fetch failed'); }) as unknown as Fetch;
    const l = await verificar(ENV_BUENO, { fetch: f });
    assert.ok(de(l, 'FALTA').some((x) => /Sin conexión con graph\.facebook\.com/.test(x.texto)));
  });

  test('el comando de verdad (sin .env) sale con código 1 y lista lo que falta', () => {
    const r = spawnSync(process.execPath, ['scripts/verificar.ts'], {
      env: { PATH: process.env.PATH ?? '', SYSTEMROOT: process.env.SYSTEMROOT ?? '' }, encoding: 'utf8',
    });
    assert.equal(r.status, 1);
    assert.match(r.stdout, /FALTA WHATSAPP_TOKEN/);
    assert.match(r.stdout, /Faltan \d+ cosa/);
  });
});
