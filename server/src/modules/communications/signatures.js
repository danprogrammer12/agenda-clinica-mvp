import crypto from 'node:crypto';

/**
 * Validación de la firma de los webhooks de cada proveedor. Todas comparan en tiempo constante y rechazan
 * cualquier entrada mal formada. Los algoritmos siguen la documentación pública de cada proveedor y se
 * verifican en pruebas con firmas calculadas de forma independiente; NO se han contrastado con un evento real.
 */
function safeEqual(a, b) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

/** Meta: cabecera X-Hub-Signature-256 = "sha256=" + HMAC-SHA256 hex del cuerpo CRUDO con el secreto de la app. */
export function verifyMetaSignature(rawBody, header, appSecret) {
  if (!appSecret || typeof header !== 'string' || !/^sha256=[0-9a-f]{64}$/.test(header)) return false;
  const expected = `sha256=${crypto.createHmac('sha256', appSecret).update(rawBody).digest('hex')}`;
  return safeEqual(expected, header);
}

/**
 * Twilio: X-Twilio-Signature = base64(HMAC-SHA1(token, URL + parámetros del formulario ordenados por nombre,
 * cada uno como nombre+valor)). La URL debe ser exactamente la que se configuró en Twilio.
 */
export function twilioSignature(url, params, authToken) {
  const data = Object.keys(params).sort().reduce((acc, k) => acc + k + params[k], url);
  return crypto.createHmac('sha1', authToken).update(data, 'utf8').digest('base64');
}

export function verifyTwilioSignature(url, params, header, authToken) {
  if (!authToken || typeof header !== 'string' || !header) return false;
  return safeEqual(twilioSignature(url, params, authToken), header);
}

/**
 * Resend (Svix): firma = base64(HMAC-SHA256(clave, `${id}.${timestamp}.${cuerpo}`)), con la clave en base64 tras el
 * prefijo «whsec_». La cabecera puede traer varias firmas «v1,<firma>» separadas por espacio. Se rechazan eventos
 * con más de 5 minutos de diferencia (protección contra repetición).
 */
export function verifySvixSignature({ id, timestamp, signature, rawBody, secret, now = Date.now(), toleranceSeconds = 300 }) {
  if (!secret || !id || !timestamp || !signature) return false;
  const ts = Number(timestamp);
  if (!Number.isFinite(ts) || Math.abs(now / 1000 - ts) > toleranceSeconds) return false;
  const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64');
  const expected = crypto.createHmac('sha256', key).update(`${id}.${timestamp}.`).update(rawBody).digest('base64');
  return String(signature).split(' ').some((part) => {
    const [version, sig] = part.split(',');
    return version === 'v1' && sig && safeEqual(expected, sig);
  });
}

/** Cálculo de la firma Svix (solo lo usan las pruebas para generar eventos válidos). */
export function svixSign({ id, timestamp, rawBody, secret }) {
  const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64');
  return `v1,${crypto.createHmac('sha256', key).update(`${id}.${timestamp}.`).update(rawBody).digest('base64')}`;
}
