import { config } from '../../config.js';

/**
 * Adaptadores independientes de los tres proveedores. Cada uno hace UNA llamada HTTP y devuelve el
 * identificador que el proveedor asignó al mensaje, o lanza ProviderError. Un envío solo se da por
 * aceptado cuando el proveedor responde con ese identificador.
 *
 * ESTADO REAL (2026-11-17): escritos según la documentación pública de cada API y verificados contra
 * servidores SIMULADOS en pruebas de contrato (qué se envía, cómo se interpretan las respuestas). NO se han
 * probado contra Meta, Twilio ni Resend: no hay cuentas. Ver docs/INTEGRACIONES.md.
 *
 * Errores: se distinguen los REINTENTABLES (sin red, tiempo agotado, 429, 5xx) de los DEFINITIVOS (4xx: datos o
 * credenciales inválidos). Nunca se registran tokens, claves ni cabeceras de autorización.
 */
export class ProviderError extends Error {
  constructor(provider, message, { retryable = false, status = null, response = null } = {}) {
    super(message);
    this.provider = provider;
    this.retryable = retryable;
    this.status = status;
    this.response = response;
  }
}

const TIMEOUT_MS = 10_000;

/** Quita de una respuesta del proveedor lo que no debe guardarse (solo se conservan campos de estado). */
function safeResponse(data) {
  if (!data || typeof data !== 'object') return null;
  const out = {};
  for (const key of ['id', 'sid', 'status', 'message', 'name', 'code', 'error_code', 'error_message']) {
    if (data[key] !== undefined) out[key] = typeof data[key] === 'string' ? data[key].slice(0, 200) : data[key];
  }
  if (data.error && typeof data.error === 'object') {
    out.error = { code: data.error.code, type: data.error.type, message: String(data.error.message ?? '').slice(0, 200) };
  }
  if (data.messages?.[0]?.id) out.messages = [{ id: data.messages[0].id }];
  return out;
}

async function call(provider, url, init) {
  let res;
  try {
    res = await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (err) {
    // Sin respuesta (red, DNS, tiempo agotado): no se sabe si el proveedor lo recibió.
    throw new ProviderError(provider, `Sin respuesta del proveedor (${err.name === 'TimeoutError' ? 'tiempo agotado' : 'error de red'})`, { retryable: true });
  }
  const data = await res.json().catch(() => null);
  return { res, data };
}

function failure(provider, res, data, fallback) {
  const message = data?.error?.message || data?.message || data?.error_message || fallback || `HTTP ${res.status}`;
  return new ProviderError(provider, String(message).slice(0, 250), {
    retryable: res.status === 429 || res.status >= 500, status: res.status, response: safeResponse(data),
  });
}

// ---------------------------------------------------------------- WhatsApp Business Platform (Cloud API de Meta)

/**
 * Mensaje de plantilla. `components` sigue el formato de la API (body, button…). Las plantillas deben estar aprobadas
 * por Meta; fuera de la ventana de 24 horas solo se pueden enviar plantillas.
 */
export async function metaSendTemplate({ to, name, language, components = [] }) {
  const w = config.whatsapp;
  const { res, data } = await call('meta-whatsapp', `${w.apiBase}/${w.apiVersion}/${w.phoneNumberId}/messages`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${w.accessToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      messaging_product: 'whatsapp', recipient_type: 'individual', to: to.replace(/^\+/, ''),
      type: 'template', template: { name, language: { code: language }, components },
    }),
  });
  const messageId = data?.messages?.[0]?.id;
  if (!res.ok || !messageId) throw failure('meta-whatsapp', res, data);
  return { provider: 'meta-whatsapp', messageId, response: safeResponse(data) };
}

/**
 * Mensaje de texto libre. Meta solo lo permite dentro de las 24 horas siguientes al último mensaje DEL PACIENTE
 * (ventana de servicio); fuera de ella solo se pueden enviar plantillas aprobadas. La ventana se controla antes de llamar.
 */
export async function metaSendText({ to, body }) {
  const w = config.whatsapp;
  const { res, data } = await call('meta-whatsapp', `${w.apiBase}/${w.apiVersion}/${w.phoneNumberId}/messages`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${w.accessToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      messaging_product: 'whatsapp', recipient_type: 'individual', to: to.replace(/^\+/, ''),
      type: 'text', text: { preview_url: false, body },
    }),
  });
  const messageId = data?.messages?.[0]?.id;
  if (!res.ok || !messageId) throw failure('meta-whatsapp', res, data);
  return { provider: 'meta-whatsapp', messageId, response: safeResponse(data) };
}

// ---------------------------------------------------------------- Twilio (SMS)

export async function twilioSendSms({ to, body }) {
  const t = config.twilio;
  const params = new URLSearchParams({ To: to, Body: body });
  if (t.messagingServiceSid) params.set('MessagingServiceSid', t.messagingServiceSid);
  else params.set('From', t.from);
  if (config.publicBaseUrl) params.set('StatusCallback', `${config.publicBaseUrl}/api/webhooks/twilio`);
  const { res, data } = await call('twilio', `${t.apiBase}/2010-04-01/Accounts/${encodeURIComponent(t.accountSid)}/Messages.json`, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${Buffer.from(`${t.accountSid}:${t.authToken}`).toString('base64')}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: params,
  });
  if (!res.ok || !data?.sid) throw failure('twilio', res, data);
  return { provider: 'twilio', messageId: data.sid, response: safeResponse(data) };
}

// ---------------------------------------------------------------- Resend (correo)

/** `idempotencyKey` evita que un reintento envíe el mismo correo dos veces (Resend lo respeta 24 h). */
export async function resendSendEmail({ to, subject, html, text, idempotencyKey }) {
  const r = config.resend;
  const { res, data } = await call('resend', `${r.apiBase}/emails`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${r.apiKey}`, 'Content-Type': 'application/json',
      ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
    },
    body: JSON.stringify({ from: r.from, to: [to], subject, html, text }),
  });
  if (!res.ok || !data?.id) throw failure('resend', res, data);
  return { provider: 'resend', messageId: data.id, response: safeResponse(data) };
}

// ---------------------------------------------------------------- disponibilidad de canales

/** ¿El canal tiene sus credenciales? (No implica que se haya probado contra el proveedor.) */
export function channelConfigured(channel) {
  const w = config.whatsapp;
  const t = config.twilio;
  const r = config.resend;
  if (channel === 'WHATSAPP') return Boolean(w.phoneNumberId && w.accessToken);
  if (channel === 'SMS') return Boolean(t.accountSid && t.authToken && (t.from || t.messagingServiceSid));
  if (channel === 'EMAIL') return Boolean(r.apiKey && r.from);
  return false;
}

export const CHANNELS = ['WHATSAPP', 'SMS', 'EMAIL'];
export const configuredChannels = () => CHANNELS.filter(channelConfigured);
