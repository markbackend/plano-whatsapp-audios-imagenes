// Primera vez con un cliente real: errores de Meta explicados con el paso exacto, y una configuración
// equivocada frena el arranque diciendo EL VALOR exacto a poner ("Arreglo: poné ...").
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { cargarConfig } from '../src/config.ts';
import { ErrorProceso } from '../src/errores.ts';
import type { Fetch } from '../src/http.ts';
import { WhatsAppGraph } from '../src/whatsapp/cliente.ts';
import { explicarErrorMeta } from '../src/whatsapp/errores-meta.ts';

const json = (cuerpo: unknown, estado = 200) =>
  new Response(JSON.stringify(cuerpo), { status: estado, headers: { 'content-type': 'application/json' } });

/** Respuestas de error con el formato real de la Graph API. */
const errorMeta = (code: number, message: string, type = 'OAuthException') =>
  ({ error: { message, type, code, error_data: { messaging_product: 'whatsapp', details: message }, fbtrace_id: 'Az8or2yhqkZfEZ-_4Qn_Bam' } });

function graph(responder: () => Response) {
  const f = (async () => responder()) as unknown as Fetch;
  return new WhatsAppGraph({ token: 'T', phoneNumberId: '106540352242922', version: 'v27.0', hostsPermitidos: ['lookaside.fbsbx.com'], timeoutMs: 2000, fetch: f });
}

const mensajeDe = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return (e as Error).message;
  }
  return '';
};

describe('errores de Meta en castellano', () => {
  test('cada código conocido trae qué pasó y el paso exacto', () => {
    for (const c of [0, 3, 4, 10, 100, 190, 200, 250, 368, 80007, 130429, 131000, 131005, 131026, 131030, 131031, 131047,
      131052, 131053, 131056, 131062, 132001, 133010]) {
      const x = explicarErrorMeta(c);
      assert.ok(x, `falta explicar el código ${c}`);
      assert.ok(x.que.length > 10 && x.arreglo.length > 10, `código ${c} sin explicación`);
    }
    assert.match(explicarErrorMeta(190)!.arreglo, /Usuarios del sistema[\s\S]*whatsapp_business_messaging/);
    assert.match(explicarErrorMeta(131030)!.arreglo, /Administrar lista de números/);
    assert.equal(explicarErrorMeta(130429)!.transitorio, true);
    assert.equal(explicarErrorMeta(999999), undefined);
  });

  test('enviar con token vencido (190): el error dice qué hacer y no se reintenta', async () => {
    const g = graph(() => json(errorMeta(190, 'Error validating access token: Session has expired'), 401));
    await assert.rejects(g.enviarTexto('5491122334455', 'hola'), (e) => e instanceof ErrorProceso && !e.transitorio
      && e.codigoMeta === 190 && /token permanente/.test(e.message));
  });

  test('número de prueba con destinatario no permitido (131030) explicado', async () => {
    const g = graph(() => json(errorMeta(131030, '(#131030) Recipient phone number not in allowed list'), 400));
    await assert.rejects(g.enviarTexto('5491122334455', 'hola'), (e) => e instanceof ErrorProceso && e.codigoMeta === 131030
      && /lista permitida/.test(e.message));
  });

  test('límite de envíos (130429) en un 400: se reintenta', async () => {
    const g = graph(() => json(errorMeta(130429, '(#130429) Rate limit hit'), 400));
    await assert.rejects(g.enviarTexto('5491122334455', 'hola'), (e) => e instanceof ErrorProceso && e.transitorio);
  });

  test('token vencido al pedir un archivo (400 + 190) NO se confunde con "archivo vencido"', async () => {
    const g = graph(() => json(errorMeta(190, 'Error validating access token: Session has expired'), 400));
    await assert.rejects(g.bajarArchivo('1908647269898587', 1000), (e) => e instanceof ErrorProceso
      && e.motivo !== 'archivo_vencido' && e.codigoMeta === 190);
  });

  test('archivo que Meta ya no tiene (400 + 100) sigue siendo "archivo vencido"', async () => {
    const g = graph(() => json(errorMeta(100, 'Unsupported get request. Object with ID does not exist', 'GraphMethodException'), 400));
    await assert.rejects(g.bajarArchivo('1908647269898587', 1000), (e) => e instanceof ErrorProceso && e.motivo === 'archivo_vencido');
  });
});

describe('configuración del cliente: el error dice el valor exacto', () => {
  const casos: [Record<string, string>, RegExp][] = [
    [{ MAX_MB_AUDIO: '20' }, /Arreglo: poné MAX_MB_AUDIO=16/],
    [{ MAX_MB_IMAGEN: '50' }, /Arreglo: poné MAX_MB_IMAGEN=5/],
    [{ MAX_MB_PDF: '100' }, /Arreglo: poné MAX_MB_PDF=90/],
    [{ VISION_MAX_TOKENS: '50' }, /Arreglo: poné VISION_MAX_TOKENS=100/],
    [{ MAX_MB_AUDIO: '16MB' }, /Arreglo: poné MAX_MB_AUDIO=16/],
    [{ GRAPH_VERSION: '27' }, /Arreglo: poné GRAPH_VERSION=v27\.0/],
    [{ GRAPH_VERSION: 'v28' }, /Arreglo: poné GRAPH_VERSION=v28\.0/],
    [{ ZONA_HORARIA: 'America/Bs_As' }, /Arreglo: poné ZONA_HORARIA=America\/Argentina\/Buenos_Aires/],
    [{ ZONA_HORARIA: 'Mexico City' }, /Arreglo: poné ZONA_HORARIA=America\/Mexico_City/],
    [{ AGENTE_TELEFONO: '+54 9 11 2233-4455' }, /Arreglo: poné AGENTE_TELEFONO=5491122334455/],
    [{ MODO: 'Real' }, /Arreglo: poné MODO=real/],
    [{ ACUSE_RECIBO: 'Sí' }, /Arreglo: poné ACUSE_RECIBO=si\b/],
    [{ ACUSE_RECIBO: 'yes' }, /Arreglo: poné ACUSE_RECIBO=1\b/],
    [{ MEDIA_HOSTS: 'fbcdn.net' }, /Arreglo: poné MEDIA_HOSTS=fbcdn\.net,lookaside\.fbsbx\.com/],
    [{ NOMBRE_NEGOCIO: 'x'.repeat(90) }, new RegExp(`Arreglo: poné NOMBRE_NEGOCIO=${'x'.repeat(80)}\\b`)],
    [{ ADMIN_CLAVE: 'corta' }, /16 caracteres[\s\S]*Arreglo: poné ADMIN_CLAVE=[A-Za-z0-9_-]{24}/],
    [{ OPENAI_URL: 'api.openai.com' }, /Arreglo: poné OPENAI_URL=https:\/\/api\.openai\.com\/v1/],
    [{ PORT: 'tres mil' }, /Arreglo: poné PORT=3000/],
    [{ MODO: 'real', WHATSAPP_PHONE_NUMBER_ID: '+54 9 11 5555-0000' }, /WHATSAPP_PHONE_NUMBER_ID[\s\S]*Identificador de número de teléfono/],
    [{ WHATSAPP_TOKEN: 'Bearer EAAJBxxx' }, /WHATSAPP_TOKEN[\s\S]*sin "Bearer "/],
  ];
  for (const [env, esperado] of casos) {
    test(`${Object.keys(env)[0]}=${Object.values(env)[0]!.slice(0, 20)}`, () => {
      const m = mensajeDe(() => cargarConfig(env));
      assert.match(m, /Configuración inválida/);
      assert.match(m, esperado);
    });
  }

  test('MODO=real sin claves: cada una dice de dónde sacarla, y el error nunca muestra un token', () => {
    const m = mensajeDe(() => cargarConfig({ MODO: 'real', WHATSAPP_TOKEN: 'Bearer EAA-SECRETO-NO-MOSTRAR' }));
    assert.match(m, /WHATSAPP_PHONE_NUMBER_ID[^\n]*Arreglo:[^\n]*Configuración de la API/);
    assert.match(m, /WHATSAPP_VERIFY_TOKEN[^\n]*Arreglo: poné WHATSAPP_VERIFY_TOKEN=[A-Za-z0-9_-]{24}/);
    assert.match(m, /OPENAI_API_KEY[^\n]*platform\.openai\.com/);
    assert.match(m, /ANTHROPIC_API_KEY[^\n]*console\.anthropic\.com/);
    assert.doesNotMatch(m, /SECRETO-NO-MOSTRAR/);
  });

  test('los valores correctos siguen pasando igual que antes', () => {
    const c = cargarConfig({ GRAPH_VERSION: 'v28.0', MEDIA_HOSTS: 'lookaside.fbsbx.com', AGENTE_TELEFONO: '5491122334455',
      WHATSAPP_PHONE_NUMBER_ID: '106540352242922', WHATSAPP_TOKEN: 'EAAJB123' });
    assert.equal(c.GRAPH_VERSION, 'v28.0');
    assert.deepEqual(c.MEDIA_HOSTS, ['lookaside.fbsbx.com']);
  });
});
