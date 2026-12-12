// Errores de la Graph API / Cloud API de Meta explicados en castellano, con el paso exacto para arreglarlos.
// Códigos y títulos: https://developers.facebook.com/documentation/business-messaging/whatsapp/support/error-codes
// (consultada 2026-12-12). Formato de la respuesta: { error: { message, type, code, error_data: { details }, fbtrace_id } }.

export interface ExplicacionMeta {
  codigo: number;
  que: string; // qué pasó, en criollo
  arreglo: string; // qué hacer, paso a paso
  transitorio: boolean; // si se arregla solo esperando
}

const PERMISOS = 'El token no tiene permiso para este número o esta cuenta de WhatsApp.';
const ARREGLO_PERMISOS = 'En business.facebook.com > Configuración del negocio > Usuarios del sistema: elegí el usuario, '
  + '"Asignar activos" > tu app y tu cuenta de WhatsApp con control total; después "Generar token" marcando '
  + 'whatsapp_business_messaging y whatsapp_business_management, y pegalo en WHATSAPP_TOKEN.';

const TABLA: Record<number, Omit<ExplicacionMeta, 'codigo'>> = {
  0: { que: 'Meta no pudo autenticar el token.', arreglo: 'Generá un token nuevo del usuario del sistema y pegalo en WHATSAPP_TOKEN.', transitorio: false },
  190: {
    que: 'El token venció o no es válido (los tokens temporales de la pantalla "Configuración de la API" duran 24 h).',
    arreglo: 'Usá un token permanente: business.facebook.com > Configuración del negocio > Usuarios del sistema > '
      + '"Generar token", caducidad "Nunca", permisos whatsapp_business_messaging y whatsapp_business_management. Pegalo en WHATSAPP_TOKEN.',
    transitorio: false,
  },
  3: { que: PERMISOS, arreglo: ARREGLO_PERMISOS, transitorio: false },
  10: { que: PERMISOS, arreglo: ARREGLO_PERMISOS, transitorio: false },
  200: { que: PERMISOS, arreglo: ARREGLO_PERMISOS, transitorio: false },
  131005: { que: PERMISOS, arreglo: ARREGLO_PERMISOS, transitorio: false },
  100: {
    que: 'Meta no reconoce un dato del pedido: casi siempre el WHATSAPP_PHONE_NUMBER_ID está mal o el token no ve ese número.',
    arreglo: 'Copiá el "Identificador de número de teléfono" (un número largo, NO el teléfono) de developers.facebook.com > '
      + 'tu app > WhatsApp > Configuración de la API y pegalo en WHATSAPP_PHONE_NUMBER_ID.',
    transitorio: false,
  },
  4: { que: 'La app llegó al límite de llamadas de Meta.', arreglo: 'Esperá unos minutos; se reintenta solo.', transitorio: true },
  80007: { que: 'La cuenta de WhatsApp llegó a su límite de llamadas.', arreglo: 'Esperá unos minutos; se reintenta solo.', transitorio: true },
  130429: { que: 'Se mandaron demasiados mensajes por segundo.', arreglo: 'Se reintenta solo con espera.', transitorio: true },
  131056: { que: 'Demasiados mensajes seguidos al mismo cliente.', arreglo: 'Se reintenta solo con espera.', transitorio: true },
  131000: { que: 'Error desconocido de Meta.', arreglo: 'Se reintenta solo; si sigue, revisá https://metastatus.com.', transitorio: true },
  131008: { que: 'Falta un dato obligatorio en el mensaje.', arreglo: 'Es un error del programa: avisá con el texto completo del error.', transitorio: false },
  131009: { que: 'Un dato del mensaje tiene un valor inválido.', arreglo: 'Es un error del programa: avisá con el texto completo del error.', transitorio: false },
  131026: {
    que: 'No se pudo entregar: el número no tiene WhatsApp, no aceptó las condiciones nuevas o tiene una versión vieja.',
    arreglo: 'Confirmá el número con el cliente (con código de país, ej. 5491122334455).',
    transitorio: false,
  },
  131030: {
    que: 'Estás usando el número de PRUEBA de Meta y ese destinatario no está en la lista permitida (máximo 5).',
    arreglo: 'developers.facebook.com > tu app > WhatsApp > Configuración de la API > "Para" > "Administrar lista de números": '
      + 'agregá el número y confirmá el código que le llega. O usá el número real del negocio.',
    transitorio: false,
  },
  131031: {
    que: 'La cuenta de WhatsApp Business está restringida o deshabilitada por Meta (o falló la verificación, por ej. el PIN de dos pasos).',
    arreglo: 'Entrá a business.facebook.com > Centro de ayuda de la cuenta (Account Quality) y seguí lo que pide Meta. No se arregla desde el programa.',
    transitorio: false,
  },
  368: {
    que: 'La cuenta está bloqueada temporalmente por infringir una política de Meta.',
    arreglo: 'Entrá a business.facebook.com > Calidad de la cuenta y pedí revisión. No se arregla desde el programa.',
    transitorio: false,
  },
  131047: {
    que: 'Pasaron más de 24 h desde el último mensaje del cliente: fuera de esa ventana solo se pueden mandar plantillas aprobadas.',
    arreglo: 'Esperá a que el cliente vuelva a escribir, o creá una plantilla en WhatsApp Manager > Plantillas de mensajes.',
    transitorio: false,
  },
  131051: { que: 'Tipo de mensaje no soportado.', arreglo: 'Es un error del programa: avisá con el texto completo del error.', transitorio: false },
  131052: {
    que: 'Meta no pudo bajar el archivo que mandó el cliente (en el aviso del webhook).',
    arreglo: 'Pedile al cliente que lo mande de nuevo.',
    transitorio: false,
  },
  131053: { que: 'Meta no pudo subir el archivo del mensaje (tipo o tamaño no aceptado).', arreglo: 'Revisá el tipo y el tamaño del archivo.', transitorio: false },
  131062: {
    que: 'Ese mensaje no se puede mandar a un BSUID (cliente sin teléfono); por ejemplo, plantillas de autenticación.',
    arreglo: 'Pedile al cliente su teléfono o respondele con un texto común dentro de las 24 h.',
    transitorio: false,
  },
  132001: {
    que: 'La plantilla no existe en ese idioma o no está aprobada.',
    arreglo: 'Revisá el nombre exacto y el idioma en WhatsApp Manager > Plantillas de mensajes y esperá que diga "Activa".',
    transitorio: false,
  },
  133010: {
    que: 'El número del negocio no está registrado en la Cloud API.',
    arreglo: 'Registralo: developers.facebook.com > tu app > WhatsApp > Configuración de la API > paso "Registrar número" '
      + '(o POST /<PHONE_NUMBER_ID>/register con el PIN de 6 dígitos).',
    transitorio: false,
  },
};

/** Explicación de un código de Meta. Los 200-299 son todos de permisos. */
export function explicarErrorMeta(codigo: number | undefined): ExplicacionMeta | undefined {
  if (codigo === undefined || !Number.isFinite(codigo)) return undefined;
  const fila = TABLA[codigo] ?? (codigo >= 200 && codigo <= 299 ? TABLA[200] : undefined);
  return fila ? { codigo, ...fila } : undefined;
}

/** Saca { code, message } del cuerpo de error de Meta (o undefined si no es JSON de Meta). */
export function leerErrorMeta(cuerpo: string): { codigo?: number; mensaje?: string; detalle?: string } | undefined {
  try {
    const e = (JSON.parse(cuerpo) as { error?: { code?: unknown; message?: unknown; error_data?: { details?: unknown } } }).error;
    if (!e || typeof e !== 'object') return undefined;
    return {
      codigo: typeof e.code === 'number' ? e.code : undefined,
      mensaje: typeof e.message === 'string' ? e.message : undefined,
      detalle: typeof e.error_data?.details === 'string' ? e.error_data.details : undefined,
    };
  } catch {
    return undefined;
  }
}
