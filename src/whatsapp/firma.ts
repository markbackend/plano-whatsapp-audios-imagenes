// Firma de los avisos de Meta: X-Hub-Signature-256 = "sha256=" + HMAC-SHA256(cuerpo crudo, App Secret) en hex.
import { createHmac, timingSafeEqual } from 'node:crypto';

export function firmar(cuerpo: Buffer | string, appSecret: string): string {
  return `sha256=${createHmac('sha256', appSecret).update(cuerpo).digest('hex')}`;
}

/** Compara sobre bytes y en tiempo constante. Sin secreto configurado, rechaza todo. */
export function firmaValida(cuerpo: Buffer, firma: string | undefined, appSecret: string): boolean {
  if (!appSecret || !firma || !firma.startsWith('sha256=')) return false;
  const recibida = Buffer.from(firma.slice('sha256='.length), 'utf8');
  const esperada = Buffer.from(firmar(cuerpo, appSecret).slice('sha256='.length), 'utf8');
  return recibida.length === esperada.length && timingSafeEqual(recibida, esperada);
}
