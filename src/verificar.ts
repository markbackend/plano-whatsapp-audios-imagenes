// Primera conexión real: revisa el .env del cliente con pedidos de SOLO LECTURA (GET) a Meta, OpenAI y Anthropic
// y dice en castellano qué está bien (OK), qué falta (FALTA, con el paso exacto) y qué conviene mirar (AVISO).
// No envía mensajes, no cambia nada en las cuentas y nunca muestra claves.
// Uso: npm run verificar   (lee el .env de la carpeta)
//
// Doc consultada 2026-12-12:
// - Números (campos y name_status): https://developers.facebook.com/documentation/business-messaging/whatsapp/business-phone-numbers/phone-numbers
// - Errores: https://developers.facebook.com/documentation/business-messaging/whatsapp/support/error-codes
// - debug_token: https://developers.facebook.com/docs/graph-api/reference/debug_token
// - subscribed_apps: endpoint de la Graph API (GET lista las apps suscriptas a la WABA); no se re-verificó la página.
import { cargarConfig } from './config.ts';
import type { Fetch } from './http.ts';
import { explicarErrorMeta, leerErrorMeta } from './whatsapp/errores-meta.ts';

export type Estado = 'OK' | 'FALTA' | 'AVISO';
export interface Linea {
  estado: Estado;
  texto: string;
  arreglo?: string;
}

export interface OpcionesVerificar {
  fetch?: Fetch;
  graphUrl?: string;
  timeoutMs?: number;
}

const GRAPH = 'https://graph.facebook.com';

interface Respuesta {
  ok: boolean;
  status: number;
  json: Record<string, unknown>;
  texto: string;
}

export async function verificar(env: Record<string, string | undefined>, o: OpcionesVerificar = {}): Promise<Linea[]> {
  const f = o.fetch ?? fetch;
  const timeout = o.timeoutMs ?? 15000;
  const lineas: Linea[] = [];
  const ok = (texto: string) => lineas.push({ estado: 'OK', texto });
  const falta = (texto: string, arreglo?: string) => lineas.push({ estado: 'FALTA', texto, arreglo });
  const aviso = (texto: string, arreglo?: string) => lineas.push({ estado: 'AVISO', texto, arreglo });

  async function get(url: string, headers: Record<string, string>): Promise<Respuesta | undefined> {
    try {
      const r = await f(url, { headers, signal: AbortSignal.timeout(timeout) });
      const texto = await r.text();
      let json: Record<string, unknown> = {};
      try {
        json = JSON.parse(texto) as Record<string, unknown>;
      } catch {
        /* no es JSON */
      }
      return { ok: r.ok, status: r.status, json, texto };
    } catch (e) {
      falta(`Sin conexión con ${new URL(url).host} (${e instanceof Error ? e.name : 'error de red'}).`,
        'Revisá internet / el firewall del servidor y volvé a correr npm run verificar.');
      return undefined;
    }
  }

  /** FALTA con la explicación del código de Meta (o el texto crudo si el código no es conocido). */
  function faltaMeta(que: string, r: Respuesta) {
    const e = leerErrorMeta(r.texto);
    const x = explicarErrorMeta(e?.codigo);
    if (x) falta(`${que}: error ${x.codigo} de Meta. ${x.que}`, x.arreglo);
    else falta(`${que}: Meta respondió ${r.status}${e?.codigo ? ` (código ${e.codigo})` : ''}: ${(e?.mensaje ?? r.texto).slice(0, 200)}`);
  }

  // ---------- 1. Variables del .env (como si fuera MODO=real) ----------
  const limpio = Object.fromEntries(Object.entries(env).filter(([, v]) => v !== undefined && v !== ''));
  try {
    cargarConfig({ ...limpio, MODO: 'real' });
    ok('Variables del .env completas y con valores válidos para MODO=real.');
  } catch (e) {
    for (const l of (e instanceof Error ? e.message : String(e)).split('\n').filter((x) => x.startsWith('- '))) {
      const [texto, arreglo] = l.slice(2).split('. Arreglo: ');
      falta(texto!, arreglo);
    }
  }
  if (env.MODO !== 'real') aviso(`MODO=${env.MODO || 'falso'}: así no manda nada real.`, 'Cuando todo esté OK, poné MODO=real.');

  const token = (env.WHATSAPP_TOKEN ?? '').trim();
  const numeroId = (env.WHATSAPP_PHONE_NUMBER_ID ?? '').trim();
  const version = /^v\d+\.\d+$/.test(env.GRAPH_VERSION ?? '') ? env.GRAPH_VERSION! : 'v27.0';
  const base = `${(o.graphUrl ?? GRAPH).replace(/\/+$/, '')}/${version}`;
  const auth = { Authorization: `Bearer ${token}` };

  // ---------- 2. Meta: el número ----------
  let numeroOk = false;
  if (token && /^\d{10,20}$/.test(numeroId) && !/\s/.test(token)) {
    // name_status es un campo "beta" en la doc: si Meta no lo acepta (código 100), se repite con los campos básicos.
    let r = await get(`${base}/${numeroId}?fields=display_phone_number,verified_name,quality_rating,code_verification_status,name_status`, auth);
    if (r && !r.ok && leerErrorMeta(r.texto)?.codigo === 100) {
      r = await get(`${base}/${numeroId}?fields=display_phone_number,verified_name,quality_rating`, auth);
    }
    numeroOk = r?.ok === true;
    if (r && !r.ok) faltaMeta('Número de WhatsApp (WHATSAPP_PHONE_NUMBER_ID)', r);
    else if (r) {
      const n = r.json;
      ok(`Número de WhatsApp: ${String(n.display_phone_number ?? '?')} "${String(n.verified_name ?? '?')}" (calidad ${String(n.quality_rating ?? '?')}).`);
      if (n.quality_rating === 'RED') aviso('La calidad del número está en ROJO: Meta puede limitar los envíos.', 'Revisá WhatsApp Manager > Números de teléfono > Calidad.');
      if (n.name_status !== undefined && !['APPROVED', 'AVAILABLE_WITHOUT_REVIEW'].includes(String(n.name_status))) {
        aviso(`El nombre visible del número está en estado ${String(n.name_status)} (no aprobado todavía).`,
          'WhatsApp Manager > Números de teléfono > Nombre visible: esperá la aprobación o corregilo.');
      }
    }

    // ---------- 3. Meta: el token (permisos, vencimiento, cuenta WABA) ----------
    let waba = (env.WHATSAPP_WABA_ID ?? '').trim();
    const t = await get(`${base}/debug_token?input_token=${encodeURIComponent(token)}`, auth);
    const d = t?.ok ? ((t.json.data ?? {}) as Record<string, unknown>) : undefined;
    if (t && !d) {
      const e = leerErrorMeta(t.texto);
      // Si el número respondió bien, el token anda: debug_token puede no aceptar tokens de usuario del sistema.
      if (e?.codigo === 190 && !numeroOk) faltaMeta('Token (WHATSAPP_TOKEN)', t);
      else aviso('No se pudieron leer los permisos del token (debug_token); se sigue con lo demás.');
    } else if (d) {
      const scopes = Array.isArray(d.scopes) ? d.scopes.map(String) : [];
      const granulares = Array.isArray(d.granular_scopes) ? (d.granular_scopes as { scope?: string; target_ids?: string[] }[]) : [];
      if (d.is_valid === false) {
        falta('El token no es válido (venció o lo revocaron).', explicarErrorMeta(190)!.arreglo);
      } else {
        if (scopes.includes('whatsapp_business_messaging')) ok('El token tiene el permiso whatsapp_business_messaging (enviar mensajes).');
        else falta('El token NO tiene el permiso whatsapp_business_messaging: no puede enviar mensajes.', explicarErrorMeta(190)!.arreglo);
        if (scopes.includes('whatsapp_business_management')) ok('El token tiene el permiso whatsapp_business_management.');
        else aviso('El token no tiene whatsapp_business_management: no se puede revisar la suscripción del webhook.', explicarErrorMeta(190)!.arreglo);
        const vence = Number(d.expires_at);
        if (vence === 0) ok('El token es permanente (expires_at=0, no vence).');
        else if (Number.isFinite(vence) && vence > 0) {
          aviso(`El token es temporal: vence el ${new Date(vence * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC.`,
            explicarErrorMeta(190)!.arreglo);
        }
      }
      if (!waba) waba = granulares.find((g) => g.scope === 'whatsapp_business_management')?.target_ids?.[0] ?? '';
    }

    // ---------- 4. Meta: ¿la app está suscrita a la cuenta? (si no, no llega ningún aviso al webhook) ----------
    if (!waba) {
      aviso('No se sabe el id de la cuenta de WhatsApp (WABA): no se revisó la suscripción del webhook.',
        'Poné WHATSAPP_WABA_ID=<"Identificador de la cuenta de WhatsApp Business" de la pantalla Configuración de la API>.');
    } else if (/^\d{5,25}$/.test(waba)) {
      const s = await get(`${base}/${waba}/subscribed_apps`, auth);
      if (s && !s.ok) faltaMeta('Suscripción de la app a la cuenta de WhatsApp', s);
      else if (s) {
        const apps = Array.isArray(s.json.data) ? s.json.data : [];
        if (apps.length > 0) ok(`La cuenta de WhatsApp ${waba} tiene ${apps.length} app(s) suscripta(s): los avisos llegan al webhook.`);
        else {
          falta('Ninguna app está suscripta a la cuenta de WhatsApp: los mensajes NO van a llegar al webhook.',
            `Suscribila una vez: curl -X POST "${base}/${waba}/subscribed_apps" -H "Authorization: Bearer <WHATSAPP_TOKEN>". `
            + 'Y en developers.facebook.com > tu app > WhatsApp > Configuración > Webhook, marcá el campo "messages".');
        }
      }
    }
  }

  // ---------- 5. OpenAI (transcripción) ----------
  const openai = (env.OPENAI_API_KEY ?? '').trim();
  if (openai) {
    const url = (env.OPENAI_URL || 'https://api.openai.com/v1').replace(/\/+$/, '');
    const modelo = env.TRANSCRIPCION_MODELO || 'gpt-transcribe';
    const h = { Authorization: `Bearer ${openai}` };
    const r = await get(`${url}/models/${encodeURIComponent(modelo)}`, h);
    if (r?.ok) ok(`OpenAI: la clave anda y el modelo ${modelo} existe.`);
    else if (r?.status === 401) falta('OpenAI: la clave (OPENAI_API_KEY) no es válida.', 'Creá una nueva en platform.openai.com > API keys y pegala en OPENAI_API_KEY.');
    else if (r?.status === 404) {
      const sugerido = await modeloParecido(`${url}/models`, h, /transcribe|whisper/);
      falta(`OpenAI: el modelo ${modelo} no existe o tu cuenta no lo tiene.`,
        sugerido ? `poné TRANSCRIPCION_MODELO=${sugerido}` : 'poné TRANSCRIPCION_MODELO=whisper-1');
    } else if (r) falta(`OpenAI respondió ${r.status}: ${r.texto.slice(0, 200)}`);
  }

  // ---------- 6. Anthropic (visión) ----------
  const anthropic = (env.ANTHROPIC_API_KEY ?? '').trim();
  if (anthropic) {
    const url = (env.ANTHROPIC_URL || 'https://api.anthropic.com/v1').replace(/\/+$/, '');
    const modelo = env.VISION_MODELO || 'claude-haiku-5-5';
    const h = { 'x-api-key': anthropic, 'anthropic-version': env.ANTHROPIC_VERSION || '2026-10-21' };
    const r = await get(`${url}/models/${encodeURIComponent(modelo)}`, h);
    if (r?.ok) ok(`Anthropic: la clave anda y el modelo ${modelo} existe.`);
    else if (r?.status === 401) falta('Anthropic: la clave (ANTHROPIC_API_KEY) no es válida.', 'Creá una nueva en console.anthropic.com > API Keys y pegala en ANTHROPIC_API_KEY.');
    else if (r?.status === 404) {
      const sugerido = await modeloParecido(`${url}/models?limit=100`, h, /haiku/);
      falta(`Anthropic: el modelo ${modelo} no existe.`, sugerido ? `poné VISION_MODELO=${sugerido}` : 'elegí un modelo de console.anthropic.com > Models.');
    } else if (r) falta(`Anthropic respondió ${r.status}: ${r.texto.slice(0, 200)}`);
  }

  // ---------- 7. Persona que atiende ----------
  const agente = env.AGENTE_TELEFONO ?? '';
  if (/^54\d{10}$/.test(agente) && !agente.startsWith('549')) {
    aviso('AGENTE_TELEFONO es de Argentina sin el 9: WhatsApp manda los celulares como 549...',
      `poné AGENTE_TELEFONO=549${agente.slice(2)}`);
  }
  return lineas;

  /** Primer modelo de la lista que coincide (para sugerir el valor exacto). */
  async function modeloParecido(url: string, h: Record<string, string>, patron: RegExp): Promise<string | undefined> {
    const r = await get(url, h);
    const datos = r?.ok && Array.isArray(r.json.data) ? (r.json.data as { id?: unknown }[]) : [];
    return datos.map((m) => String(m.id ?? '')).find((id) => patron.test(id));
  }
}

/** Texto para la consola. */
export function informe(lineas: Linea[]): string {
  const faltas = lineas.filter((l) => l.estado === 'FALTA').length;
  const avisos = lineas.filter((l) => l.estado === 'AVISO').length;
  const cuerpo = lineas.map((l) => `${l.estado.padEnd(5)} ${l.texto}${l.arreglo ? `\n      Arreglo: ${l.arreglo}` : ''}`).join('\n');
  const fin = faltas === 0
    ? `\nListo para la primera prueba real (${avisos} aviso/s). Siguiente: mandá un audio desde tu celular al número.`
    : `\nFaltan ${faltas} cosa/s. Arreglalas en orden y volvé a correr: npm run verificar`;
  return `${cuerpo}\n${fin}`;
}
