import { config } from '../../config.js';

/**
 * Canales para enviar el código de verificación (OTP) al teléfono del paciente.
 *
 * Un canal está disponible solo si sus credenciales están configuradas en el servidor.
 * Un envío se da por hecho únicamente cuando el proveedor ACEPTA el mensaje y devuelve su
 * identificador; cualquier otra respuesta es un fallo. No hay envíos simulados.
 *
 * Estado (2026-11-17): los adaptadores de Meta y Twilio están escritos según la documentación
 * pública de cada API, pero NO se han probado contra los proveedores porque SALUTIS aún no tiene
 * cuentas. Ver docs/PENDIENTES.md antes de activarlos.
 */
export const OtpChannel = Object.freeze({ WHATSAPP: 'WHATSAPP', SMS: 'SMS' });

export class ProviderError extends Error {
  constructor(provider, message) {
    super(message);
    this.provider = provider;
  }
}

const TIMEOUT_MS = 10_000;

/** Celular colombiano de 10 dígitos (3xx…) o número con indicativo internacional → formato E.164. */
export function toE164(phone) {
  const raw = String(phone ?? '').trim();
  if (/^\+[1-9]\d{7,14}$/.test(raw)) return raw;
  if (/^3\d{9}$/.test(raw)) return `+57${raw}`;
  if (/^573\d{9}$/.test(raw)) return `+${raw}`;
  return null;
}

/** "+573001234567" → "••• ••• 4567" (para mostrar al paciente a qué número se envió). */
export const maskPhone = (e164) => `••• ••• ${e164.slice(-4)}`;

// ---------------------------------------------------------------- WhatsApp (Cloud API de Meta)

async function sendWhatsApp({ to, code }) {
  const w = config.whatsapp;
  const components = [{ type: 'body', parameters: [{ type: 'text', text: code }] }];
  // Las plantillas de autenticación de Meta llevan un botón «copiar código» que recibe el mismo código.
  if (w.templateHasButton) components.push({ type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: code }] });
  const res = await fetch(`https://graph.facebook.com/${w.apiVersion}/${w.phoneNumberId}/messages`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${w.accessToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: to.replace(/^\+/, ''),
      type: 'template',
      template: { name: w.otpTemplate, language: { code: w.templateLang }, components },
    }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const body = await res.json().catch(() => null);
  const messageId = body?.messages?.[0]?.id;
  if (!res.ok || !messageId) throw new ProviderError('meta-whatsapp', body?.error?.message || `HTTP ${res.status}`);
  return { provider: 'meta-whatsapp', messageId };
}

// ---------------------------------------------------------------- SMS (Twilio)

async function sendSms({ to, code, ttlMinutes }) {
  const t = config.twilio;
  const params = new URLSearchParams({
    To: to,
    Body: `Clinica Salud Divina: su codigo de verificacion es ${code}. Vence en ${ttlMinutes} minutos. No lo comparta con nadie.`,
  });
  if (t.messagingServiceSid) params.set('MessagingServiceSid', t.messagingServiceSid);
  else params.set('From', t.from);
  const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(t.accountSid)}/Messages.json`, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${Buffer.from(`${t.accountSid}:${t.authToken}`).toString('base64')}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: params,
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const body = await res.json().catch(() => null);
  if (!res.ok || !body?.sid) throw new ProviderError('twilio', body?.message || `HTTP ${res.status}`);
  return { provider: 'twilio', messageId: body.sid };
}

// ---------------------------------------------------------------- canal de pruebas (solo NODE_ENV=test)

/**
 * Bandeja en memoria para las pruebas automatizadas: el código no sale del proceso.
 * config.js impide activarla fuera de NODE_ENV=test.
 */
export const testOtpInbox = {
  messages: [],
  failNext: false,
  last(to) {
    return [...this.messages].reverse().find((m) => m.to === to);
  },
};

async function sendTest({ to, code, channel }) {
  if (testOtpInbox.failNext) {
    testOtpInbox.failNext = false;
    throw new ProviderError('test', 'Rechazado por el proveedor de pruebas');
  }
  const messageId = `test-${testOtpInbox.messages.length + 1}`;
  testOtpInbox.messages.push({ to, code, channel, messageId });
  return { provider: 'test', messageId };
}

// ---------------------------------------------------------------- selección de canal

function senders() {
  if (config.otpTestProvider) return { [OtpChannel.WHATSAPP]: sendTest }; // SMS queda sin configurar a propósito
  const w = config.whatsapp;
  const t = config.twilio;
  const out = {};
  if (w.phoneNumberId && w.accessToken && w.otpTemplate) out[OtpChannel.WHATSAPP] = sendWhatsApp;
  if (t.accountSid && t.authToken && (t.from || t.messagingServiceSid)) out[OtpChannel.SMS] = sendSms;
  return out;
}

/** Canales configurados en este servidor (lo que el portal puede ofrecer). */
export function otpChannels() {
  return Object.keys(senders());
}

/** Envía el código. Devuelve { provider, messageId } solo si el proveedor aceptó el mensaje. */
export async function sendOtp(channel, message) {
  const send = senders()[channel];
  if (!send) throw new ProviderError('none', 'Canal no configurado');
  return send({ ...message, channel });
}
