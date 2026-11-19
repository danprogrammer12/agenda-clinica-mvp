import { contactAuthorized } from '../communications/queue.service.js';
import { toE164 } from '../integrations/otp-channels.js';
import { Status } from './status.js';

/**
 * Aviso MANUAL del cambio de horario (solución provisional hasta que exista un canal automático): el personal abre el WhatsApp de la
 * Clínica con el mensaje escrito y deja una CONSTANCIA en el historial. La constancia la registra una persona: no es una confirmación
 * técnica de entrega y abrir WhatsApp no cambia el estado de la cita.
 *
 * Reglas (una sola fuente, también para la constancia):
 *  - Solo si la solicitud se reprogramó y sigue vigente.
 *  - Solo con una autorización de contacto APLICABLE:
 *      · DECLARADA_EN_SOLICITUD: el paciente la marcó en esta solicitud del portal (texto versión ≥ CONTACT_MANDATORY_FROM, desde
 *        que el servidor la exige). Cubre el teléfono que escribió en esa solicitud.
 *      · REGISTRADA: consta a nombre del paciente (teléfono verificado con código o autorización verbal del personal). Cubre su
 *        teléfono registrado: si la solicitud trae otro teléfono, no se usa.
 *  - Con el teléfono de contacto de la solicitud, en formato válido para WhatsApp.
 */
export const CONTACT_MANDATORY_FROM = 'borrador-2026-11b';
export const MANUAL_NOTICE_PREFIX = 'Constancia de aviso manual por WhatsApp';

const NOTICE_STATUSES = [
  Status.PENDIENTE, Status.EN_GESTION, Status.INFO_SOLICITADA, Status.REPROGRAMADA, Status.CONFIRMADA, Status.REGISTRADA_EN_SALUDSYSTEM12,
];

/** Las versiones del texto de autorización a partir de la cual el contacto es obligatorio en el portal (comparación de cadenas). */
export const declaresContactAuthorization = (version) => typeof version === 'string' && version >= CONTACT_MANDATORY_FROM;

/**
 * Teléfono en formato wa.me (solo dígitos con indicativo) o null si no sirve. Sin «+» solo se aceptan números colombianos: celular (3…)
 * o fijo (60…) de 10 dígitos, o ya con el 57 (12 dígitos). Los internacionales deben traer «+» o «00»: un número ambiguo no se usa.
 */
export function whatsappDigits(phone) {
  const raw = String(phone ?? '').trim();
  let digits = raw.replace(/\D/g, '');
  if (raw.startsWith('+')) return /^[1-9]\d{7,14}$/.test(digits) ? digits : null;
  if (digits.startsWith('00')) { digits = digits.slice(2); return /^[1-9]\d{7,14}$/.test(digits) ? digits : null; }
  if (/^(3\d{9}|60\d{8})$/.test(digits)) return `57${digits}`;
  return /^57(3\d{9}|60\d{8})$/.test(digits) ? digits : null;
}

/**
 * Qué se sabe del teléfono de la solicitud, para que el personal distinga:
 *  - VERIFICADO_DEL_PACIENTE: es el teléfono registrado del paciente y su titularidad se verificó (código o confirmación del personal).
 *  - DECLARADO_SIN_VERIFICAR: lo escribió quien hizo la solicitud y no se ha verificado su titularidad.
 *  - DISTINTO_DEL_VERIFICADO: el paciente tiene un teléfono verificado y este es otro.
 * Compara números normalizados a formato internacional, sin coincidencias parciales. Abrir WhatsApp nunca verifica nada.
 */
export function phoneStatus(appointment) {
  const requestPhone = toE164(appointment.contactPhone || appointment.phone);
  const registered = toE164(appointment.phone);
  const verified = Boolean(appointment.phoneVerifiedAt);
  if (requestPhone && registered && requestPhone === registered) return verified ? 'VERIFICADO_DEL_PACIENTE' : 'DECLARADO_SIN_VERIFICAR';
  return verified ? 'DISTINTO_DEL_VERIFICADO' : 'DECLARADO_SIN_VERIFICAR';
}

export const REASON_TEXT = {
  SIN_REPROGRAMACION: 'Esta solicitud no se ha reprogramado.',
  ESTADO: 'La solicitud ya no está vigente: no corresponde avisar el cambio de horario.',
  YA_REGISTRADA: 'Ya se dejó constancia del aviso de este cambio de horario.',
  SIN_AUTORIZACION: 'No hay una autorización de contacto aplicable: confírmela con el paciente antes de avisarle.',
  TELEFONO_DISTINTO: 'El teléfono de la solicitud es distinto del registrado del paciente, y la autorización consta para el registrado: confirme con el paciente.',
  SIN_TELEFONO: 'El teléfono de la solicitud no tiene un formato válido para WhatsApp.',
};

/**
 * Estado del aviso manual de una solicitud. `appointment` es la fila del detalle (con canal, verificación, versión declarada y teléfonos)
 * e `history` su historial en orden. Devuelve { eligible, reason, authorization, rescheduledAt, done, digits }.
 */
export async function manualNoticeState(db, appointment, history) {
  let at = -1;
  history.forEach((h, i) => { if (h.previousStartAt) at = i; });
  if (at < 0) return { eligible: false, reason: 'SIN_REPROGRAMACION' };
  const base = { rescheduledAt: history[at].createdAt, phoneStatus: phoneStatus(appointment) };
  if (!NOTICE_STATUSES.includes(appointment.status)) return { ...base, eligible: false, reason: 'ESTADO' };

  const doneEntry = history.slice(at + 1).find((h) => h.action === 'OBSERVACION' && h.note?.startsWith(MANUAL_NOTICE_PREFIX));
  if (doneEntry) {
    return { ...base, eligible: false, reason: 'YA_REGISTRADA', done: { at: doneEntry.createdAt, by: doneEntry.userFullName ?? doneEntry.username ?? null } };
  }

  const declared = appointment.channel === 'PORTAL' && appointment.verification === 'SIN_VERIFICAR'
    && declaresContactAuthorization(appointment.declaredConsentVersion);
  const registered = await contactAuthorized(db, appointment.patientId);
  if (!declared && !registered) return { ...base, eligible: false, reason: 'SIN_AUTORIZACION' };

  const requestPhone = whatsappDigits(appointment.contactPhone || appointment.phone);
  if (!declared && appointment.contactPhone && whatsappDigits(appointment.contactPhone) !== whatsappDigits(appointment.phone)) {
    return { ...base, eligible: false, reason: 'TELEFONO_DISTINTO' };
  }
  if (!requestPhone) return { ...base, eligible: false, reason: 'SIN_TELEFONO' };
  return { ...base, eligible: true, authorization: declared ? 'DECLARADA_EN_SOLICITUD' : 'REGISTRADA', digits: requestPhone };
}
