import { badRequest } from '../../lib/errors.js';
import { Status } from '../appointments/status.js';

/**
 * Canal público de atención por WhatsApp de la institución (el número al que el PACIENTE escribe).
 *
 * - No tiene relación con WHATSAPP_PHONE_NUMBER_ID ni con las credenciales de Meta (esas envían mensajes desde el servidor).
 * - Solo genera un enlace wa.me: abrirlo NO cambia el estado de ninguna cita. Reprogramar o cancelar sigue siendo una
 *   operación autorizada de Salutis (el paciente con su enlace privado, o el personal con sus permisos).
 * - El enlace se genera siempre desde el número validado; no se aceptan enlaces escritos a mano.
 * - El mensaje precargado solo puede llevar el código de la solicitud: ningún documento, teléfono, nombre ni enlace privado.
 * - Se vuelve a validar cada vez que se va a mostrar el botón: configuración desactivada o inválida = sin botón.
 */

export const MESSAGE_KEYS = ['consulta', 'gestion', 'nueva_cita'];

export const DEFAULT_MESSAGES = Object.freeze({
  consulta: 'Hola, quiero consultar el estado de mi solicitud de cita en Salutis. Mi código es {codigo}.',
  gestion: 'Hola, necesito ayuda con mi solicitud de cita en Salutis. Mi código es {codigo}. Quisiera consultar sobre una reprogramación o cancelación.',
  nueva_cita: 'Hola, quisiera orientación para solicitar una nueva cita en Salutis. Mi solicitud anterior tenía el código {codigo}.',
});

export const WHATSAPP_CONTACT_DEFAULT = Object.freeze({ enabled: false, phone: '', messages: DEFAULT_MESSAGES });

const CODE_RE = /^SOL-\d{4,10}$/;
const PLACEHOLDER = '{codigo}';

/**
 * Normaliza el número a formato internacional (+57…). Acepta celulares y fijos colombianos de 10 dígitos
 * (se les antepone +57) y números internacionales con «+» o «00». Devuelve la cadena «+<dígitos>».
 */
export function normalizeWhatsappPhone(input) {
  const raw = String(input ?? '').trim();
  if (!raw) throw badRequest('Escriba el número de WhatsApp de atención');
  if (!/^[+\d\s().-]+$/.test(raw)) throw badRequest('El número solo puede llevar dígitos, espacios, guiones, paréntesis y un «+» inicial');
  const hasPlus = raw.startsWith('+');
  let digits = raw.replace(/\D/g, '');
  if (!hasPlus && digits.startsWith('00')) digits = digits.slice(2);
  else if (!hasPlus && /^(3\d{9}|60\d{8})$/.test(digits)) digits = `57${digits}`; // Colombia: celular (3…) o fijo (60…) de 10 dígitos
  else if (!hasPlus) {
    throw badRequest('Escriba el número colombiano de 10 dígitos (por ejemplo 300 123 4567) o con el indicativo internacional (por ejemplo +1 305 555 0123)');
  }
  if (!/^[1-9]\d{7,14}$/.test(digits)) throw badRequest('El número no es válido: debe tener entre 8 y 15 dígitos con el indicativo del país');
  if (digits.startsWith('57') && digits.length !== 12) throw badRequest('Un número colombiano tiene 10 dígitos después del +57');
  return `+${digits}`;
}

/** Presentación legible: «+57 300 123 4567»; otros países: «+<dígitos>». */
export function displayWhatsappPhone(e164) {
  const m = /^\+57(\d{3})(\d{3})(\d{4})$/.exec(e164 ?? '');
  return m ? `+57 ${m[1]} ${m[2]} ${m[3]}` : (e164 ?? '');
}

/** Un mensaje precargado: solo el marcador {codigo}, sin enlaces, correos ni cifras largas (documentos o teléfonos). */
export function validateMessageTemplate(name, value) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  if (text.length < 10 || text.length > 300) throw badRequest(`${name}: el mensaje debe tener entre 10 y 300 caracteres`);
  if (!text.includes(PLACEHOLDER)) throw badRequest(`${name}: el mensaje debe incluir ${PLACEHOLDER} para que el código de la solicitud llegue precargado`);
  const others = (text.match(/\{[^}]*\}/g) ?? []).filter((p) => p !== PLACEHOLDER);
  if (others.length || /[{}]/.test(text.split(PLACEHOLDER).join(''))) throw badRequest(`${name}: el único marcador permitido es ${PLACEHOLDER}`);
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(text)) throw badRequest(`${name}: el mensaje tiene caracteres no permitidos`);
  if (/https?:\/\/|www\.|\/cita\/|@/i.test(text)) throw badRequest(`${name}: no incluya enlaces ni correos (el enlace privado de la cita nunca debe viajar en el mensaje)`);
  if (/\d{7,}/.test(text.replace(/[\s.-]/g, ''))) throw badRequest(`${name}: no incluya documentos ni teléfonos (solo el código de la solicitud)`);
  return text;
}

/** Valida y normaliza el ajuste completo antes de guardarlo. */
export function validateWhatsappContact(v) {
  if (!v || typeof v !== 'object' || typeof v.enabled !== 'boolean') throw badRequest('whatsapp_contact: indique si el canal está activado');
  const phoneGiven = String(v.phone ?? '').trim() !== '';
  if (v.enabled && !phoneGiven) throw badRequest('Para activar el botón escriba el número de WhatsApp de atención');
  const phone = phoneGiven ? normalizeWhatsappPhone(v.phone) : '';
  const messages = {};
  for (const key of MESSAGE_KEYS) messages[key] = validateMessageTemplate(`Mensaje «${key}»`, v.messages?.[key] ?? DEFAULT_MESSAGES[key]);
  return { enabled: v.enabled, phone, messages };
}

export function renderMessage(template, code) {
  return template.split(PLACEHOLDER).join(code);
}

/**
 * Qué mensaje corresponde a cada estado. «context» es la pantalla desde la que se abre el botón:
 * 'consulta' (consulta con código y documento) o 'gestion' (enlace privado). Atendida: sin botón.
 * Rechazada, Cancelada y No asistió: orientación para una cita NUEVA, nunca para modificar la anterior.
 */
export function messageKeyFor(status, context) {
  if (status === Status.ATENDIDA) return null;
  if ([Status.RECHAZADA, Status.CANCELADA, Status.NO_ASISTIO].includes(status)) return 'nueva_cita';
  if (Object.values(Status).includes(status)) return context === 'gestion' ? 'gestion' : 'consulta';
  return null;
}

/**
 * Devuelve { url, number, intent } o null. Revalida la configuración guardada: si está desactivada, falta el número o
 * cualquier dato dejó de ser válido, devuelve null y la pantalla no muestra el botón.
 */
export function buildWhatsappContact(settings, { code, status, context }) {
  try {
    const cfg = settings?.whatsapp_contact;
    if (!cfg?.enabled || !CODE_RE.test(code ?? '')) return null;
    const intent = messageKeyFor(status, context);
    if (!intent) return null;
    const valid = validateWhatsappContact(cfg);
    const text = renderMessage(valid.messages[intent], code);
    return {
      url: `https://wa.me/${valid.phone.slice(1)}?text=${encodeURIComponent(text)}`,
      number: displayWhatsappPhone(valid.phone),
      intent,
    };
  } catch {
    return null;
  }
}
