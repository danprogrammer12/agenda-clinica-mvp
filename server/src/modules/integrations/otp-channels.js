import { config } from '../../config.js';
import { channelConfigured, metaSendTemplate, ProviderError, twilioSendSms } from '../communications/providers.js';

/**
 * Canales para enviar el código de verificación (OTP) al teléfono del paciente. Usan los mismos adaptadores de
 * proveedor que el resto de las comunicaciones (communications/providers.js): un solo lugar por proveedor.
 *
 * Un canal está disponible solo si sus credenciales están configuradas en el servidor. Un envío se da por
 * hecho únicamente cuando el proveedor ACEPTA el mensaje y devuelve su identificador. No hay envíos simulados.
 * El código OTP es transaccional: no pasa por la cola de comunicaciones ni requiere la autorización de contacto.
 *
 * Estado: adaptadores probados solo contra servidores simulados; NO contra Meta ni Twilio (ver docs/INTEGRACIONES.md).
 */
export const OtpChannel = Object.freeze({ WHATSAPP: 'WHATSAPP', SMS: 'SMS' });
export { ProviderError };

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

// ---------------------------------------------------------------- envío por proveedor

async function sendWhatsApp({ to, code }) {
  const w = config.whatsapp;
  const components = [{ type: 'body', parameters: [{ type: 'text', text: code }] }];
  // Las plantillas de autenticación de Meta llevan un botón «copiar código» que recibe el mismo código.
  if (w.templateHasButton) components.push({ type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: code }] });
  return metaSendTemplate({ to, name: w.otpTemplate, language: w.templateLang, components });
}

function sendSms({ to, code, ttlMinutes }) {
  return twilioSendSms({
    to, body: `Clinica Salud Divina: su codigo de verificacion es ${code}. Vence en ${ttlMinutes} minutos. No lo comparta con nadie.`,
  });
}

function senders() {
  if (config.otpTestProvider) return { [OtpChannel.WHATSAPP]: sendTest }; // SMS queda sin configurar a propósito
  const out = {};
  if (channelConfigured('WHATSAPP') && config.whatsapp.otpTemplate) out[OtpChannel.WHATSAPP] = sendWhatsApp;
  if (channelConfigured('SMS')) out[OtpChannel.SMS] = sendSms;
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
