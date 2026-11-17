import crypto from 'node:crypto';
import { config } from '../../config.js';
import { HttpError } from '../../lib/errors.js';
import { log } from '../../lib/logger.js';

/**
 * CAPTCHA con validación en el servidor. Proveedor previsto: Cloudflare Turnstile (sin rastreo publicitario).
 *
 * - CAPTCHA_MODE=off: no se exige (desarrollo). CAPTCHA_MODE=required: toda petición protegida debe traer
 *   una ficha válida; el navegador la obtiene del widget y el servidor la confirma con el proveedor.
 * - Cada ficha sirve una sola vez (el proveedor lo garantiza; la clave de idempotencia evita contar dos
 *   veces un reintento de red).
 * - Si el proveedor no responde, la petición se rechaza (falla cerrado): nunca se da por válida.
 *
 * Estado: implementado y probado con un validador en memoria. NO probado contra Cloudflare (sin claves).
 */
const VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

/** Solo pruebas (NODE_ENV=test): fichas emitidas en memoria, de un solo uso. */
export const testCaptcha = {
  issued: new Set(),
  issue() {
    const token = `captcha-prueba-${crypto.randomUUID()}`;
    this.issued.add(token);
    return token;
  },
};

export function captchaPublicConfig() {
  return {
    mode: config.captchaMode,
    provider: config.captchaTestProvider ? 'test' : config.captchaProvider,
    siteKey: config.captchaMode === 'required' ? config.turnstile.siteKey : null,
  };
}

async function verifyTurnstile(token, ip) {
  const body = new URLSearchParams({ secret: config.turnstile.secretKey, response: token, idempotency_key: crypto.randomUUID() });
  if (ip) body.set('remoteip', ip);
  const res = await fetch(VERIFY_URL, { method: 'POST', body, signal: AbortSignal.timeout(8000) });
  const data = await res.json().catch(() => null);
  return { ok: Boolean(res.ok && data?.success), errors: data?.['error-codes'] ?? [`HTTP ${res.status}`] };
}

/** Middleware: exige un CAPTCHA válido en `req.body.captchaToken` cuando CAPTCHA_MODE=required. */
export async function requireCaptcha(req, _res, next) {
  if (config.captchaMode !== 'required') return next();
  const token = typeof req.body?.captchaToken === 'string' ? req.body.captchaToken : '';
  if (!token || token.length > 2048) return next(new HttpError(400, 'Complete la verificación «No soy un robot».'));
  try {
    let ok;
    if (config.captchaTestProvider) {
      ok = testCaptcha.issued.delete(token);
    } else {
      const result = await verifyTurnstile(token, req.ip);
      ok = result.ok;
      if (!ok) log.warn('captcha_rechazado', { requestId: req.id, errores: result.errors });
    }
    if (!ok) return next(new HttpError(400, 'La verificación «No soy un robot» no es válida o venció. Inténtelo de nuevo.'));
    delete req.body.captchaToken; // no llega a los esquemas de validación
    return next();
  } catch (err) {
    log.error('captcha_no_disponible', { requestId: req.id, error: err });
    return next(new HttpError(503, 'No pudimos comprobar la verificación «No soy un robot». Intente de nuevo en unos minutos.'));
  }
}
