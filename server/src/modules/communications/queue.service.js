import { config } from '../../config.js';
import { query, withTransaction } from '../../db/pool.js';
import { HttpError } from '../../lib/errors.js';
import { localDate, localTime } from '../../lib/time.js';
import { log } from '../../lib/logger.js';
import { toE164 } from '../integrations/otp-channels.js';
import { processInbound } from '../conversations/inbound.service.js';
import { reconcile } from './delivery.service.js';
import { channelConfigured, metaSendTemplate, metaSendText, ProviderError, resendSendEmail, twilioSendSms } from './providers.js';
import { getSettings, inQuietHours } from './settings.service.js';
import { formatDateEs, formatTimeEs, renderEmailHtml, renderText } from './templates.js';

/**
 * Cola de comunicaciones.
 *
 *  1. Un evento (cita confirmada, cancelada, recordatorio…) crea, DENTRO de la misma transacción que el cambio de
 *     estado, un mensaje por canal automático: PENDIENTE si se puede enviar; SIN_CANAL si el canal no tiene credenciales;
 *     OMITIDO (con el motivo) si no hay destinatario, autorización de contacto o plantilla, o si dio de baja.
 *  2. El procesador toma los PENDIENTE/REINTENTO con FOR UPDATE SKIP LOCKED (varias instancias no se pisan), llama al
 *     proveedor y registra el resultado real. Los fallos reintentables esperan con retroceso exponencial hasta
 *     COMMS_MAX_ATTEMPTS; los definitivos quedan FALLIDO de inmediato.
 *  3. Los webhooks de los proveedores cambian ENVIADO → ENTREGADO / FALLIDO (ver webhooks.js).
 *
 * Idempotencia: cada mensaje tiene una clave única (evento + cita + canal + horario): el mismo evento no crea dos.
 * Limitación conocida: si el proceso se interrumpe DESPUÉS de que el proveedor aceptó el mensaje y ANTES de guardarlo,
 * el reintento puede enviarlo dos veces (Resend lo evita con su clave de idempotencia; Meta y Twilio no la ofrecen).
 */
const MAX_BACKOFF_S = 6 * 3600;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/** Espera antes del intento número `attempts` (1, 2, 3…): base, 2×base, 4×base… con tope de 6 horas. */
export const backoffSeconds = (attempts, base = config.comms.retryBaseSeconds) => Math.min(base * 2 ** Math.max(0, attempts - 1), MAX_BACKOFF_S);

// ---------------------------------------------------------------- consentimiento y bajas

/** ¿La última decisión del paciente sobre el contacto fue autorizar? (Una revocación posterior prevalece.) */
export async function contactAuthorized(db, patientId) {
  if (!patientId) return false;
  const { rows } = await db.query(
    `SELECT granted FROM consent_records WHERE patient_id = $1 AND consent_type = 'CONTACTO_NOTIFICACIONES'
      ORDER BY created_at DESC, id DESC LIMIT 1`,
    [patientId],
  );
  return rows[0]?.granted === true;
}

/**
 * D26 · Quién puede recibir mensajes AUTOMÁTICOS (y los enviados desde el centro de comunicaciones).
 * La autorización de contacto registrada a nombre del paciente NO demuestra que el teléfono sea suyo. Son tres requisitos independientes,
 * y los tres deben cumplirse:
 *   1. Autorización vigente: la última decisión del paciente es autorizar (una revocación posterior impide nuevos envíos).
 *   2. Titularidad verificada: el teléfono registrado del paciente se comprobó con un código o lo confirmó el personal (`phone_verified_at`).
 *   3. Destino idéntico: el teléfono de la solicitud, normalizado a formato internacional, es EXACTAMENTE el teléfono verificado del
 *      paciente. Sin coincidencias parciales ni números «parecidos». Un teléfono alternativo escrito en otra solicitud nunca hereda la
 *      autorización de otro titular, aunque se use su documento.
 * El correo no tiene verificación de titularidad: solo se admite si es exactamente el correo registrado del paciente (y el teléfono del
 * paciente está verificado). Cualquier otro destino se omite.
 */
export async function contactEligibility(db, { patientId, channel, recipient }) {
  if (!patientId || !(await contactAuthorized(db, patientId))) {
    return { ok: false, code: 'SIN_AUTORIZACION', reason: 'El paciente no tiene autorización de contacto registrada' };
  }
  const { rows: [p] } = await db.query('SELECT phone, email, phone_verified_at FROM patients WHERE id = $1', [patientId]);
  if (!p?.phone_verified_at) {
    return { ok: false, code: 'TELEFONO_NO_VERIFICADO', reason: 'El teléfono del paciente no está verificado: la autorización de contacto no demuestra la titularidad del teléfono' };
  }
  if (channel === 'EMAIL') {
    const registered = p.email ? String(p.email).trim().toLowerCase() : null;
    if (!registered || !recipient || String(recipient).trim().toLowerCase() !== registered) {
      return { ok: false, code: 'DESTINO_DISTINTO', reason: 'El correo de la solicitud no es el registrado del paciente' };
    }
    return { ok: true };
  }
  const verified = toE164(p.phone);
  const destination = toE164(recipient);
  if (!verified || !destination || verified !== destination) {
    return { ok: false, code: 'DESTINO_DISTINTO', reason: 'El teléfono de la solicitud no coincide con el teléfono verificado del paciente' };
  }
  return { ok: true };
}

async function optedOut(db, channel, recipient) {
  const { rows } = await db.query('SELECT 1 FROM communication_optouts WHERE channel = $1 AND recipient = $2', [channel, recipient]);
  return rows.length > 0;
}

function recipientFor(channel, { phone, email }) {
  if (channel === 'EMAIL') return email && EMAIL.test(email) ? email.toLowerCase() : null;
  return toE164(phone);
}

// ---------------------------------------------------------------- crear mensajes (automáticos y manuales)

/** Datos de la cita y del paciente que necesitan todos los mensajes de una cita. */
async function loadContext(db, appointmentId) {
  const { rows: [a] } = await db.query(
    `SELECT a.id, a.code, a.patient_id, a.start_at, a.contact_phone, a.contact_email, si.name AS site
       FROM appointments a JOIN sites si ON si.id = a.site_id WHERE a.id = $1`,
    [appointmentId],
  );
  if (!a) return null;
  return {
    appointment: a,
    variables: { code: a.code, date: formatDateEs(localDate(a.start_at)), time: formatTimeEs(localTime(a.start_at)), site: a.site },
  };
}

/**
 * Decide qué pasaría con un mensaje de esta plantilla por este canal, SIN guardar nada. Es la única fuente de las
 * reglas (destinatario, autorización, baja, plantilla, canal configurado) para los mensajes automáticos y los manuales.
 */
async function decide(db, ctx, channel, templateCode) {
  const a = ctx.appointment;
  const recipient = recipientFor(channel, { phone: a.contact_phone, email: a.contact_email });
  const { rows: [tpl] } = await db.query(
    "SELECT * FROM message_templates WHERE code = $1 AND channel = $2 AND language = 'es' AND active", [templateCode, channel],
  );
  let status = 'PENDIENTE';
  let reason = null;
  let eligibility;
  if (!recipient) { status = 'OMITIDO'; reason = channel === 'EMAIL' ? 'La solicitud no tiene un correo válido' : 'La solicitud no tiene un teléfono válido'; }
  else if (!(eligibility = await contactEligibility(db, { patientId: a.patient_id, channel, recipient })).ok) { status = 'OMITIDO'; reason = eligibility.reason; }
  else if (await optedOut(db, channel, recipient)) { status = 'OMITIDO'; reason = 'El destinatario pidió no recibir mensajes por este canal'; }
  else if (!tpl) { status = 'OMITIDO'; reason = 'No hay una plantilla activa para este evento y canal'; }
  else if (!channelConfigured(channel)) { status = 'SIN_CANAL'; reason = 'El canal no está configurado: no se envió ningún mensaje'; }

  let body = `(${templateCode})`;
  let subject = null;
  if (tpl) {
    try {
      body = renderText(tpl.body, ctx.variables);
      subject = tpl.subject ? renderText(tpl.subject, ctx.variables) : null;
    } catch (err) {
      status = 'OMITIDO';
      reason = err.message;
      body = `(${templateCode})`;
    }
  }
  return {
    status, reason, recipient, tpl, body, subject,
    html: channel === 'EMAIL' && tpl && status !== 'OMITIDO' ? renderEmailHtml(body) : null,
  };
}

async function insertMessage(db, ctx, channel, d, { eventType, kind, key, createdBy }) {
  const { rows } = await db.query(
    `INSERT INTO communications
       (channel, kind, event_type, patient_id, appointment_id, recipient, template_code, template_version, variables,
        subject, body, body_html, status, max_attempts, last_error, idempotency_key, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)
     ON CONFLICT (idempotency_key) DO NOTHING RETURNING id, channel, status`,
    [channel, kind, eventType, ctx.appointment.patient_id, ctx.appointment.id, d.recipient ?? '(sin destinatario)', d.tpl?.code ?? null,
      d.tpl?.version ?? null, JSON.stringify(ctx.variables), d.subject, d.body, d.html, d.status, config.comms.maxAttempts, d.reason, key, createdBy],
  );
  return rows[0] ? { ...rows[0], reason: d.reason } : null;
}

/**
 * Crea los mensajes de un evento de una cita (uno por canal automático). Se llama con `db` (el cliente de la transacción
 * del cambio de estado). Devuelve los mensajes creados ({ id, channel, status, reason }). Un evento repetido (misma
 * clave) no crea otro.
 */
export async function enqueueEvent(db, { appointmentId, eventType, kind = 'AUTOMATICA', discriminator = null, createdBy = null }) {
  const ctx = await loadContext(db, appointmentId);
  if (!ctx) return [];
  const settings = await getSettings(db);
  const disc = discriminator ?? String(new Date(ctx.appointment.start_at).getTime());
  const created = [];
  for (const channel of settings.auto_channels) {
    const d = await decide(db, ctx, channel, eventType);
    const key = `${kind === 'RECORDATORIO' ? 'REM' : 'EV'}:${eventType}:${appointmentId}:${channel}:${disc}`;
    const row = await insertMessage(db, ctx, channel, d, { eventType, kind, key, createdBy });
    if (row) created.push(row);
  }
  return created;
}

/**
 * Mensaje manual desde el centro de comunicaciones: una plantilla, un canal, una cita. Aplica las MISMAS reglas que los
 * automáticos; si no se puede enviar, lanza 409 con el motivo y NO guarda nada. Idempotente por `key`.
 */
export async function enqueueManual(db, { appointmentId, channel, templateCode, key, userId }) {
  const ctx = await loadContext(db, appointmentId);
  if (!ctx) throw new HttpError(404, 'Solicitud no encontrada');
  const idempotencyKey = `MAN:${key}`;
  const { rows: [existing] } = await db.query('SELECT id, channel, status FROM communications WHERE idempotency_key = $1', [idempotencyKey]);
  if (existing) return { ...existing, replayed: true };
  const d = await decide(db, ctx, channel, templateCode);
  if (d.status !== 'PENDIENTE') {
    const err = new HttpError(409, d.reason ?? 'No se puede enviar este mensaje');
    err.code = d.status === 'SIN_CANAL' ? 'CANAL_NO_CONFIGURADO' : 'NO_ENVIABLE';
    throw err;
  }
  return insertMessage(db, ctx, channel, d, { eventType: templateCode, kind: 'MANUAL', key: idempotencyKey, createdBy: userId });
}

// ---------------------------------------------------------------- envío

async function deliver(row) {
  if (!channelConfigured(row.channel)) {
    return { outcome: 'SIN_CANAL', error: 'El canal ya no está configurado' };
  }
  // Respuestas de una conversación iniciada por el paciente: no son notificaciones (no exigen la autorización de contacto),
  // pero solo pueden ir con texto libre dentro de la ventana de 24 h del último mensaje del paciente.
  if (row.kind === 'CONVERSACION') {
    const { rows: [cv] } = await query(
      `SELECT c.window_expires_at FROM conversation_messages m JOIN conversations c ON c.id = m.conversation_id WHERE m.communication_id = $1`, [row.id],
    );
    if (!cv?.window_expires_at || new Date(cv.window_expires_at) <= new Date()) {
      return { outcome: 'OMITIDO', error: 'La ventana de 24 horas venció: solo se pueden enviar plantillas' };
    }
    try {
      return { outcome: 'ENVIADO', sent: await metaSendText({ to: row.recipient, body: row.body }) };
    } catch (err) {
      if (err instanceof ProviderError) return { outcome: 'ERROR', error: err.message, retryable: err.retryable, response: err.response, provider: err.provider };
      log.error('comunicacion_error_inesperado', { id: row.id, error: err });
      return { outcome: 'ERROR', error: 'Error interno al enviar', retryable: true };
    }
  }
  // Se vuelve a comprobar al enviar: la autorización pudo retirarse o el destinatario darse de baja mientras estaba en cola.
  const stillEligible = await contactEligibility({ query }, { patientId: row.patient_id, channel: row.channel, recipient: row.recipient });
  if (!stillEligible.ok) {
    return { outcome: 'OMITIDO', error: stillEligible.code === 'SIN_AUTORIZACION' ? 'El paciente ya no tiene autorización de contacto' : stillEligible.reason };
  }
  if (await optedOut({ query }, row.channel, row.recipient)) return { outcome: 'OMITIDO', error: 'El destinatario pidió no recibir mensajes por este canal' };

  const { rows: [tpl] } = row.template_code
    ? await query("SELECT * FROM message_templates WHERE code = $1 AND channel = $2 AND language = 'es'", [row.template_code, row.channel])
    : { rows: [] };
  try {
    let sent;
    if (row.channel === 'WHATSAPP') {
      if (!tpl?.provider_template_name || !tpl.provider_approved) {
        throw new ProviderError('meta-whatsapp', 'La plantilla de WhatsApp no está aprobada por Meta: registre su nombre aprobado en el centro de comunicaciones');
      }
      const parameters = tpl.variables.map((v) => ({ type: 'text', text: String(row.variables[v] ?? '') }));
      sent = await metaSendTemplate({
        to: row.recipient, name: tpl.provider_template_name, language: config.whatsapp.templateLang,
        components: parameters.length ? [{ type: 'body', parameters }] : [],
      });
    } else if (row.channel === 'SMS') {
      sent = await twilioSendSms({ to: row.recipient, body: row.body });
    } else {
      sent = await resendSendEmail({ to: row.recipient, subject: row.subject, html: row.body_html, text: row.body, idempotencyKey: row.idempotency_key });
    }
    return { outcome: 'ENVIADO', sent };
  } catch (err) {
    if (err instanceof ProviderError) return { outcome: 'ERROR', error: err.message, retryable: err.retryable, response: err.response, provider: err.provider };
    log.error('comunicacion_error_inesperado', { id: row.id, error: err });
    return { outcome: 'ERROR', error: 'Error interno al enviar', retryable: true };
  }
}

async function claimNext() {
  return withTransaction(async (db) => {
    const { rows: [next] } = await db.query(
      `SELECT id FROM communications WHERE status IN ('PENDIENTE','REINTENTO') AND next_attempt_at <= now()
        ORDER BY next_attempt_at, id FOR UPDATE SKIP LOCKED LIMIT 1`,
    );
    if (!next) return null;
    const { rows: [row] } = await db.query(
      `UPDATE communications SET status = 'PROCESANDO', attempts = attempts + 1, locked_until = now() + interval '2 minutes'
        WHERE id = $1 RETURNING *`,
      [next.id],
    );
    return row;
  });
}

/** Procesa mensajes pendientes. Seguro con varias instancias a la vez. */
export async function processQueue({ limit = config.comms.batchSize } = {}) {
  // Un procesador que murió a mitad de un envío deja su reserva vencida: el mensaje vuelve a la cola.
  await query(
    `UPDATE communications SET status = CASE WHEN attempts >= max_attempts THEN 'FALLIDO' ELSE 'REINTENTO' END,
            failed_at = CASE WHEN attempts >= max_attempts THEN now() END, locked_until = NULL, next_attempt_at = now(),
            last_error = 'El proceso se interrumpió antes de confirmar el envío'
      WHERE status = 'PROCESANDO' AND locked_until < now()`,
  );
  const summary = { processed: 0, sent: 0, retried: 0, failed: 0, omitted: 0, noChannel: 0 };
  for (let i = 0; i < limit; i++) {
    const row = await claimNext();
    if (!row) break;
    summary.processed++;
    const result = await deliver(row);
    if (result.outcome === 'ENVIADO') {
      await query(
        `UPDATE communications SET status = 'ENVIADO', provider = $2, provider_message_id = $3, provider_response = $4,
                sent_at = now(), locked_until = NULL, last_error = NULL WHERE id = $1 AND status = 'PROCESANDO'`,
        [row.id, result.sent.provider, result.sent.messageId, JSON.stringify(result.sent.response ?? null)],
      );
      // Si el proveedor ya avisó el estado de este mensaje (muy rápido), se aplica ahora.
      await withTransaction((db) => reconcile(db, result.sent.provider, result.sent.messageId));
      summary.sent++;
    } else if (result.outcome === 'OMITIDO' || result.outcome === 'SIN_CANAL') {
      await query(
        "UPDATE communications SET status = $2, last_error = $3, locked_until = NULL WHERE id = $1 AND status = 'PROCESANDO'",
        [row.id, result.outcome, result.error],
      );
      summary[result.outcome === 'OMITIDO' ? 'omitted' : 'noChannel']++;
    } else if (result.retryable && row.attempts < row.max_attempts) {
      await query(
        `UPDATE communications SET status = 'REINTENTO', next_attempt_at = now() + make_interval(secs => $2),
                last_error = left($3, 300), provider_response = $4, locked_until = NULL WHERE id = $1 AND status = 'PROCESANDO'`,
        [row.id, backoffSeconds(row.attempts), result.error, JSON.stringify(result.response ?? null)],
      );
      summary.retried++;
    } else {
      await query(
        `UPDATE communications SET status = 'FALLIDO', failed_at = now(), last_error = left($2, 300), provider = $3,
                provider_response = $4, locked_until = NULL WHERE id = $1 AND status = 'PROCESANDO'`,
        [row.id, result.error, result.provider ?? null, JSON.stringify(result.response ?? null)],
      );
      summary.failed++;
      log.warn('comunicacion_fallida', { id: row.id, channel: row.channel, intentos: row.attempts, motivo: result.error });
    }
  }
  return summary;
}

// ---------------------------------------------------------------- recordatorios

/**
 * Crea los recordatorios de las citas confirmadas según los ajustes (horas antes de la cita). Reglas:
 *  - solo citas CONFIRMADAS (o registradas en SaludSystem12) que todavía no ocurren;
 *  - la cita debió quedar confirmada ANTES del momento del recordatorio (no se manda «24 horas antes» a una cita
 *    confirmada hace una hora);
 *  - se omite un recordatorio atrasado más de la mitad de su anticipación;
 *  - no se envían dentro de las horas de silencio (se envían al terminar);
 *  - una vez por cita y horario: la clave de idempotencia impide repetirlo.
 */
export async function scheduleReminders({ now = new Date() } = {}) {
  const settings = await getSettings();
  if (inQuietHours(localTime(now), settings.quiet_hours)) return { scheduled: 0, quiet: true };
  let scheduled = 0;
  for (const hours of settings.reminder_hours) {
    const { rows } = await query(
      `SELECT a.id, a.start_at FROM appointments a
        WHERE a.status IN ('CONFIRMADA','REGISTRADA_EN_SALUDSYSTEM12')
          AND a.start_at > $2::timestamptz
          AND a.start_at - make_interval(hours => $1) <= $2::timestamptz
          AND a.start_at - $2::timestamptz >= make_interval(mins => $1 * 30)
          AND (SELECT max(h.created_at) FROM appointment_status_history h
                WHERE h.appointment_id = a.id AND h.to_status = 'CONFIRMADA') <= a.start_at - make_interval(hours => $1)
        ORDER BY a.start_at LIMIT 200`,
      [hours, now],
    );
    for (const a of rows) {
      const created = await withTransaction((db) => enqueueEvent(db, {
        appointmentId: a.id, eventType: 'RECORDATORIO', kind: 'RECORDATORIO', discriminator: `${hours}h:${new Date(a.start_at).getTime()}`,
      }));
      scheduled += created.length;
    }
  }
  return { scheduled, quiet: false };
}

/** Una vuelta del procesador: mensajes entrantes, recordatorios y cola de salida. */
export async function runOnce() {
  const inbound = await processInbound();
  const reminders = await scheduleReminders();
  const queue = await processQueue();
  return { inbound, reminders, queue };
}
