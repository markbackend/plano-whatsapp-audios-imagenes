// A quién se le escribe: un teléfono (solo números, con código de país) o un BSUID.
// BSUID = id de usuario por negocio que Meta manda en from_user_id cuando el cliente usa nombre de usuario
// y no comparte el teléfono. Formato: país ISO de 2 letras + "." + hasta 128 letras/números (ej. US.13491208655302741918);
// el BSUID "padre" lleva "ENT." adelante. Para escribirle se usa "recipient" en vez de "to".
// Doc: https://developers.facebook.com/documentation/business-messaging/whatsapp/business-scoped-user-ids (2026-12-12)

export const TELEFONO = /^\d{6,20}$/;
export const BSUID = /^(ENT\.)?[A-Z]{2}\.[A-Za-z0-9]{1,128}$/;

export function esBsuid(id: string): boolean {
  return BSUID.test(id);
}

export function esDestinatarioValido(id: string): boolean {
  return TELEFONO.test(id) || BSUID.test(id);
}

/** Campo del cuerpo de /messages: { to } para teléfonos, { recipient } para BSUID. */
export function campoDestino(id: string): { to: string } | { recipient: string } {
  return esBsuid(id) ? { recipient: id } : { to: id };
}

/** Cómo mostrarlo a una persona: +549... para teléfonos, el BSUID tal cual. */
export function mostrar(id: string): string {
  return TELEFONO.test(id) ? `+${id}` : id;
}
