import { config } from '../../config.js';
import { query, withTransaction } from '../../db/pool.js';
import { conflict, HttpError, notFound, badRequest } from '../../lib/errors.js';
import { addDays, localDate, localTime, toInstant } from '../../lib/time.js';
import { audit } from '../audit/audit.service.js';
import { getAvailability, assertBookableDate, reserveSlot, validateForConfirmation } from '../catalog/availability.service.js';
import { enqueueNotification, NotificationEvent, notificationChannelStatus } from '../integrations/notifications.service.js';
import { saludSystem12 } from '../integrations/saludsystem12.adapter.js';
import { activeLinkInfo, issuePatientLink } from '../patient-links/patient-links.service.js';
import { toE164 } from '../integrations/otp-channels.js';
import { lockVerification, markVerificationUsed } from '../verification/verification.service.js';
import { ACTION_PERMISSION, allowedActions, BLOCKING_SQL, FINAL_SQL, RELEASED_SQL, TRANSITIONS, Status, UNRESOLVED_STATUSES } from './status.js';


const SELECT_APPOINTMENT = `
  SELECT a.id, a.code, a.status, a.start_at AS "startAt", a.end_at AS "endAt", a.reason, a.channel,
         a.created_at AS "createdAt", a.updated_at AS "updatedAt", a.cancel_reason AS "cancelReason",
         a.saludsystem_ref AS "saludsystemRef", a.saludsystem_reg_at AS "saludsystemRegAt",
         a.specialty_id AS "specialtyId", sp.name AS "specialtyName",
         a.professional_id AS "professionalId", pr.full_name AS "professionalName",
         a.site_id AS "siteId", si.name AS "siteName",
         a.patient_id AS "patientId", pa.full_name AS "patientName",
         pa.document_type AS "documentType", pa.document_number AS "documentNumber",
         pa.phone, pa.email,
         a.contact_name AS "contactName", a.contact_phone AS "contactPhone", a.contact_email AS "contactEmail",
         a.assigned_to AS "assignedTo", au.username AS "assignedUsername",
         a.verification, a.declared_consent_version AS "declaredConsentVersion",
         pa.phone_verified_at AS "phoneVerifiedAt", pa.phone_verification_method AS "phoneVerificationMethod"
    FROM appointments a
    JOIN patients pa ON pa.id = a.patient_id
    JOIN specialties sp ON sp.id = a.specialty_id
    JOIN professionals pr ON pr.id = a.professional_id
    JOIN sites si ON si.id = a.site_id
    LEFT JOIN users au ON au.id = a.assigned_to`;

function isUniqueViolation(err) {
  return err.code === '23505';
}

/**
 * Contexto de acceso del usuario. `professionalId` restringe todo a la agenda propia
 * (rol PROFESIONAL); `permissions` filtra las acciones que se le ofrecen.
 */
const NO_CONTEXT = Object.freeze({ professionalId: null, permissions: null });

/** ¿El usuario puede ver los datos de identificación y contacto del paciente? */
const seesPatientData = (ctx) => !ctx.permissions || ctx.permissions.includes('patients:read');

/**
 * Mínimo privilegio: quien no tiene `patients:read` (roles Profesional y Consulta) ve el nombre del
 * paciente pero no su documento completo ni sus datos de contacto.
 */
export function redactPatient(row, ctx = NO_CONTEXT) {
  if (seesPatientData(ctx)) return row;
  const doc = row.documentNumber ? `••••${String(row.documentNumber).slice(-3)}` : row.documentNumber;
  return { ...row, documentNumber: doc, phone: null, email: null, contactName: null, contactPhone: null, contactEmail: null, patientRestricted: true };
}

// ---------------------------------------------------------------- consultas

export async function listAppointments(f, ctx = NO_CONTEXT) {
  const where = [];
  const params = [];
  const add = (sql, value) => {
    params.push(value);
    where.push(sql.replace('?', `$${params.length}`));
  };
  if (ctx.professionalId) add('a.professional_id = ?', ctx.professionalId);
  if (f.status?.length) add('a.status = ANY(?::text[])', f.status);
  if (f.specialtyId) add('a.specialty_id = ?', f.specialtyId);
  if (f.professionalId) add('a.professional_id = ?', f.professionalId);
  if (f.siteId) add('a.site_id = ?', f.siteId);
  if (f.patientId) add('a.patient_id = ?', f.patientId);
  if (f.dateFrom) add('a.start_at >= ?', toInstant(f.dateFrom, '00:00'));
  if (f.dateTo) add("a.start_at < (?::timestamptz + interval '1 day')", toInstant(f.dateTo, '00:00'));
  if (f.q) {
    params.push(`%${f.q}%`);
    const p = `$${params.length}`;
    // Sin permiso sobre pacientes no se permite buscar por documento (evita sondear documentos).
    where.push(seesPatientData(ctx)
      ? `(pa.full_name ILIKE ${p} OR pa.document_number ILIKE ${p} OR a.code ILIKE ${p})`
      : `(pa.full_name ILIKE ${p} OR a.code ILIKE ${p})`);
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const order = f.sort === 'start' ? 'a.start_at ASC' : 'a.created_at DESC';

  const count = await query(
    `SELECT count(*)::int AS total FROM appointments a JOIN patients pa ON pa.id = a.patient_id ${whereSql}`,
    params,
  );
  params.push(f.pageSize, (f.page - 1) * f.pageSize);
  const { rows } = await query(
    `${SELECT_APPOINTMENT} ${whereSql} ORDER BY ${order}, a.id LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params,
  );
  return { items: rows.map((r) => redactPatient(r, ctx)), total: count.rows[0].total, page: f.page, pageSize: f.pageSize };
}

export async function getAppointmentDetail(id, ctx = NO_CONTEXT) {
  const { rows } = await query(`${SELECT_APPOINTMENT} WHERE a.id = $1`, [id]);
  const appointment = rows[0];
  // Un profesional solo ve su propia agenda: una cita ajena responde igual que una inexistente.
  if (!appointment || (ctx.professionalId && appointment.professionalId !== ctx.professionalId)) {
    throw notFound('Solicitud no encontrada');
  }

  const [history, notifications, patientLink, duplicates, overlapping] = await Promise.all([
    query(
      `SELECT h.id, h.action, h.from_status AS "fromStatus", h.to_status AS "toStatus", h.note,
              h.previous_start_at AS "previousStartAt", h.new_start_at AS "newStartAt",
              h.created_at AS "createdAt", u.username, u.full_name AS "userFullName"
         FROM appointment_status_history h LEFT JOIN users u ON u.id = h.changed_by
        WHERE h.appointment_id = $1 ORDER BY h.created_at, h.id`,
      [id],
    ),
    query(
      `SELECT id, channel, event_type AS "eventType", status, created_at AS "createdAt"
         FROM notification_outbox WHERE appointment_id = $1 ORDER BY created_at, id`,
      [id],
    ),
    activeLinkInfo(id),
    query(
      `SELECT id, code, status, start_at AS "startAt" FROM appointments
        WHERE patient_id = $1 AND specialty_id = $2 AND id <> $3
          AND status NOT IN ${FINAL_SQL} AND end_at > now()
        ORDER BY start_at`,
      [appointment.patientId, appointment.specialtyId, id],
    ),
    // Otras solicitudes o citas vigentes del mismo profesional que se cruzan con este horario.
    query(
      `SELECT id, code, status, status IN ${BLOCKING_SQL} AS confirmed FROM appointments
        WHERE professional_id = $1 AND id <> $2 AND status NOT IN ${FINAL_SQL}
          AND start_at < $4 AND end_at > $3
        ORDER BY confirmed DESC, created_at`,
      [appointment.professionalId, id, appointment.startAt, appointment.endAt],
    ),
  ]);
  const unresolved = UNRESOLVED_STATUSES.includes(appointment.status);

  const actions = allowedActions(appointment.status)
    .filter((action) => !ctx.permissions || ctx.permissions.includes(ACTION_PERMISSION[action]));
  return {
    ...redactPatient(appointment, ctx),
    allowedActions: actions,
    history: history.rows,
    notifications: notifications.rows,
    notificationChannel: notificationChannelStatus(),
    patientLink,
    possibleDuplicates: duplicates.rows,
    // Solo para solicitudes sin confirmar: si el horario preferido ya está ocupado y quién más lo pide.
    slotStatus: unresolved ? {
      takenBy: overlapping.rows.find((r) => r.confirmed)?.code ?? null,
      competing: overlapping.rows.filter((r) => !r.confirmed).map(({ id: rid, code, status }) => ({ id: rid, code, status })),
    } : null,
    contactDiffers: seesPatientData(ctx) && appointment.channel === 'PORTAL'
      && (appointment.contactPhone !== appointment.phone || (appointment.contactEmail || null) !== (appointment.email || null)),
  };
}

export async function calendarEvents({ from, to, specialtyId, professionalId, siteId, status }, ctx = NO_CONTEXT) {
  const statuses = status?.length ? status : Object.values(Status).filter((s) => s !== Status.CANCELADA && s !== Status.RECHAZADA);
  const { rows } = await query(
    `SELECT a.id, a.code, a.status, a.start_at AS "startAt", a.end_at AS "endAt",
            pa.full_name AS "patientName", sp.name AS "specialtyName", pr.full_name AS "professionalName",
            si.name AS "siteName", a.professional_id AS "professionalId", a.specialty_id AS "specialtyId",
            a.site_id AS "siteId"
       FROM appointments a
       JOIN patients pa ON pa.id = a.patient_id
       JOIN specialties sp ON sp.id = a.specialty_id
       JOIN professionals pr ON pr.id = a.professional_id
       JOIN sites si ON si.id = a.site_id
      WHERE a.start_at >= $1 AND a.start_at < $2 AND a.status = ANY($3::text[])
        AND ($4::int IS NULL OR a.specialty_id = $4) AND ($5::int IS NULL OR a.professional_id = $5)
        AND ($6::int IS NULL OR a.site_id = $6) AND ($7::int IS NULL OR a.professional_id = $7)
      ORDER BY a.start_at`,
    [new Date(from), new Date(to), statuses, specialtyId ?? null, professionalId ?? null, siteId ?? null,
      ctx.professionalId ?? null],
  );
  return rows;
}

/** Indicadores del tablero. Todas las cifras salen de la base de datos. */
export async function dashboard(ctx = NO_CONTEXT) {
  const today = localDate();
  const dayStart = toInstant(today, '00:00');
  const scope = ctx.professionalId ?? null;
  const scoped = '($1::int IS NULL OR a.professional_id = $1)';

  const [counts, received, todayList, pending, upcoming, byService, byProfessional, services] = await Promise.all([
    query(`SELECT a.status, count(*)::int AS total FROM appointments a WHERE ${scoped} GROUP BY a.status`, [scope]),
    query(
      `SELECT count(*) FILTER (WHERE a.created_at >= $2)::int AS today,
              count(*) FILTER (WHERE a.created_at >= $2::timestamptz - interval '6 days')::int AS "last7Days",
              count(*)::int AS total
         FROM appointments a WHERE ${scoped}`,
      [scope, dayStart],
    ),
    query(
      `${SELECT_APPOINTMENT}
        WHERE ${scoped} AND a.start_at >= $2 AND a.start_at < $2::timestamptz + interval '1 day'
          AND a.status NOT IN ${RELEASED_SQL}
        ORDER BY a.start_at`,
      [scope, dayStart],
    ),
    query(`${SELECT_APPOINTMENT} WHERE ${scoped} AND a.status = 'PENDIENTE' ORDER BY a.created_at LIMIT 8`, [scope]),
    query(
      `${SELECT_APPOINTMENT}
        WHERE ${scoped} AND a.start_at >= $2::timestamptz + interval '1 day'
          AND a.start_at < $2::timestamptz + interval '8 days'
          AND a.status IN ('CONFIRMADA','REGISTRADA_EN_SALUDSYSTEM12','REPROGRAMADA')
        ORDER BY a.start_at LIMIT 8`,
      [scope, dayStart],
    ),
    query(
      `SELECT sp.id, sp.name, count(*)::int AS total
         FROM appointments a JOIN specialties sp ON sp.id = a.specialty_id
        WHERE ${scoped} AND a.created_at >= $2::timestamptz - interval '29 days'
        GROUP BY sp.id, sp.name ORDER BY total DESC, sp.name`,
      [scope, dayStart],
    ),
    query(
      `SELECT pr.id, pr.full_name AS name, count(*)::int AS total
         FROM appointments a JOIN professionals pr ON pr.id = a.professional_id
        WHERE ${scoped} AND a.created_at >= $2::timestamptz - interval '29 days'
        GROUP BY pr.id, pr.full_name ORDER BY total DESC, pr.full_name`,
      [scope, dayStart],
    ),
    query('SELECT id, name FROM specialties WHERE active ORDER BY name'),
  ]);

  const availabilityToday = [];
  for (const s of services.rows) {
    availabilityToday.push({
      specialtyId: s.id,
      specialtyName: s.name,
      freeSlots: (await getAvailability({ specialtyId: s.id, professionalId: scope, date: today })).length,
    });
  }

  return {
    today,
    counts: Object.fromEntries(counts.rows.map((r) => [r.status, r.total])),
    received: received.rows[0],
    todayAppointments: todayList.rows.map((r) => redactPatient(r, ctx)),
    pending: pending.rows.map((r) => redactPatient(r, ctx)),
    upcoming: upcoming.rows.map((r) => redactPatient(r, ctx)),
    byService: byService.rows,
    byProfessional: byProfessional.rows,
    distributionDays: 30,
    availabilityToday,
    notificationChannel: notificationChannelStatus(),
  };
}

// ---------------------------------------------------------------- cambios de estado

/**
 * Aplica una acción de la máquina de estados dentro de una transacción:
 * bloquea la fila, valida la transición, actualiza, escribe historial, cola de notificación y auditoría.
 * Sin `req.user` el actor es el paciente (enlace de gestión): el historial queda con changed_by NULL.
 * `rule` permite reglas propias del paciente; `to` puede ser una función del estado actual.
 */
export async function transition(req, id, action, {
  note = null, extraUpdate, historyExtra = {}, notification, rule = TRANSITIONS[action], auditModule = 'appointments',
  guard,
} = {}) {
  const userId = req.user?.id ?? null;
  const ctx = req.accessContext ?? NO_CONTEXT;
  try {
    await withTransaction(async (db) => {
      const { rows } = await db.query('SELECT * FROM appointments WHERE id = $1 FOR UPDATE', [id]);
      const current = rows[0];
      if (!current || (ctx.professionalId && current.professional_id !== ctx.professionalId)) {
        throw notFound('Solicitud no encontrada');
      }
      if (!rule.from.includes(current.status)) {
        throw conflict(`No se puede ${action.toLowerCase().replaceAll('_', ' ')} una solicitud en estado ${current.status}`);
      }
      await guard?.(current, db);
      const to = typeof rule.to === 'function' ? rule.to(current.status) : rule.to;

      const sets = ['status = $2', 'updated_at = now()', 'assigned_to = COALESCE(assigned_to, $3)'];
      const params = [id, to, userId];
      if (action === 'TOMAR') sets[2] = 'assigned_to = $3';
      if (extraUpdate) {
        for (const [col, value] of Object.entries(await extraUpdate(db, current))) {
          params.push(value);
          sets.push(`${col} = $${params.length}`);
        }
      }
      await db.query(`UPDATE appointments SET ${sets.join(', ')} WHERE id = $1`, params);

      await db.query(
        `INSERT INTO appointment_status_history
           (appointment_id, action, from_status, to_status, changed_by, note, previous_start_at, new_start_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [id, action, current.status, to, userId, note,
          historyExtra.previousStartAt ?? null, historyExtra.newStartAt ?? null],
      );
      if (notification) {
        await enqueueNotification(db, { appointmentId: id, eventType: notification, payload: { code: current.code, ...historyExtra } });
      }
      await audit(req, {
        action, module: auditModule, entity: 'appointment', entityId: current.code,
        detail: { from: current.status, to, note, ...historyExtra },
      }, db);
    });
    return await getAppointmentDetail(id, ctx);
  } catch (err) {
    const httpErr = isUniqueViolation(err) ? conflict('El horario seleccionado ya está ocupado') : err;
    await audit(req, {
      action, module: auditModule, entity: 'appointment', entityId: id, result: 'FALLO',
      detail: { error: httpErr.message },
    });
    throw httpErr;
  }
}

export const takeAppointment = (req, id, { note }) => transition(req, id, 'TOMAR', { note });

export const confirmAppointment = (req, id, { note }) =>
  transition(req, id, 'CONFIRMAR', {
    note,
    notification: NotificationEvent.CITA_CONFIRMADA,
    // Validación obligatoria de disponibilidad en el backend (dentro de la misma transacción).
    guard: async (current, db) => {
      if (new Date(current.start_at) <= new Date()) {
        throw conflict('La fecha solicitada ya pasó: reprograme la solicitud antes de confirmarla');
      }
      await validateForConfirmation(db, current);
    },
  });

/** El mensaje queda visible para el paciente cuando consulta el estado de su solicitud. */
export const requestInfo = (req, id, { message }) =>
  transition(req, id, 'SOLICITAR_INFO', { note: message, notification: NotificationEvent.INFORMACION_SOLICITADA });

export const rejectAppointment = (req, id, { reason }) =>
  transition(req, id, 'RECHAZAR', {
    note: reason,
    extraUpdate: () => ({ cancel_reason: reason }),
    notification: NotificationEvent.SOLICITUD_RECHAZADA,
  });

export const cancelAppointment = (req, id, { reason }, options = {}) =>
  transition(req, id, 'CANCELAR', {
    ...options,
    note: reason,
    extraUpdate: () => ({ cancel_reason: reason }),
    notification: NotificationEvent.CITA_CANCELADA,
  });

export const markAttended = (req, id, { note }) =>
  transition(req, id, 'ATENDER', {
    note,
    guard: (current) => {
      if (new Date(current.start_at) > new Date()) throw conflict('No se puede marcar como atendida una cita que aún no ha ocurrido');
    },
  });

// Inasistencia: solo para una cita confirmada cuya hora ya pasó. Queda en el historial con quién la registró.
export const markNoShow = (req, id, { note }) =>
  transition(req, id, 'MARCAR_NO_ASISTIO', {
    note,
    guard: (current) => {
      if (new Date(current.start_at) > new Date()) throw conflict('No se puede registrar la inasistencia de una cita que aún no ha ocurrido');
    },
  });

export const registerInSaludSystem12 = (req, id, { externalRef, note }) =>
  transition(req, id, 'REGISTRAR_SALUDSYSTEM12', {
    note: note || (externalRef ? `Nº en SaludSystem12: ${externalRef}` : null),
    extraUpdate: async (_db, current) => {
      const result = await saludSystem12.register(current, { externalRef });
      return { saludsystem_ref: result.externalRef, saludsystem_reg_at: new Date(), saludsystem_reg_by: req.user.id };
    },
  });

/** `options` (rule, auditModule) permite reutilizarla para la reprogramación hecha por el paciente. */
export async function rescheduleAppointment(req, id, { professionalId = null, siteId = null, date, time, note }, options = {}) {
  assertBookableDate(date);
  const historyExtra = {};
  return transition(req, id, 'REPROGRAMAR', {
    ...options,
    note,
    historyExtra,
    notification: NotificationEvent.CITA_REPROGRAMADA,
    extraUpdate: async (db, current) => {
      const slot = await reserveSlot(db, {
        specialtyId: current.specialty_id, siteId, professionalId, date, time, excludeAppointmentId: current.id,
      });
      if (new Date(slot.startAt).getTime() === new Date(current.start_at).getTime()
        && slot.professionalId === current.professional_id && slot.siteId === current.site_id) {
        throw badRequest('La nueva fecha/hora es igual a la actual');
      }
      historyExtra.previousStartAt = new Date(current.start_at).toISOString();
      historyExtra.newStartAt = slot.startAt;
      return { professional_id: slot.professionalId, site_id: slot.siteId, start_at: slot.startAt, end_at: slot.endAt };
    },
  });
}

/**
 * Reprogramar y confirmar en un solo paso (el personal acordó el nuevo horario con el paciente).
 * Son dos transiciones registradas por separado en el historial; la confirmación vuelve a validar
 * la disponibilidad. Si fallara, la solicitud queda reprogramada y se informa el motivo.
 */
export async function rescheduleAndConfirm(req, id, body) {
  await rescheduleAppointment(req, id, body);
  return confirmAppointment(req, id, { note: 'Confirmada en el nuevo horario' });
}

/** Observación administrativa: queda en el historial con autor y fecha, sin cambiar el estado. */
export async function addObservation(req, id, { note }) {
  const ctx = req.accessContext ?? NO_CONTEXT;
  await withTransaction(async (db) => {
    const { rows } = await db.query('SELECT code, status, professional_id FROM appointments WHERE id = $1 FOR UPDATE', [id]);
    const current = rows[0];
    if (!current || (ctx.professionalId && current.professional_id !== ctx.professionalId)) {
      throw notFound('Solicitud no encontrada');
    }
    await db.query(
      `INSERT INTO appointment_status_history (appointment_id, action, from_status, to_status, changed_by, note)
       VALUES ($1, 'OBSERVACION', $2, $2, $3, $4)`,
      [id, current.status, req.user.id, note],
    );
    await db.query('UPDATE appointments SET updated_at = now() WHERE id = $1', [id]);
    await audit(req, { action: 'OBSERVACION', module: 'appointments', entity: 'appointment', entityId: current.code }, db);
  });
  return getAppointmentDetail(id, ctx);
}

// ---------------------------------------------------------------- creación de solicitudes

/**
 * Crea una solicitud en una transacción: reserva el turno, identifica al paciente (sin duplicarlo),
 * registra la solicitud, los consentimientos, el historial, la notificación y la auditoría.
 * `channel`: PORTAL (paciente, sin sesión) o ADMISIONES (personal que atiende una llamada o mensaje).
 */
async function createAppointment(req, input, {
  channel, status, assignedTo = null, historyNote, auditAction, auditModule, publicRules,
}) {
  const { specialtyId, siteId, professionalId, date, time } = input;
  assertBookableDate(date);
  const fullName = `${input.firstNames} ${input.lastNames}`.replace(/\s+/g, ' ').trim();
  const email = input.email || null;
  const userId = req.user?.id ?? null;

  try {
    return await withTransaction(async (db) => {
      const { rows: serviceRows } = await db.query(
        'SELECT name, requires_reason FROM specialties WHERE id = $1 AND active', [specialtyId],
      );
      if (!serviceRows[0]) throw badRequest('El servicio seleccionado no está disponible');
      if (serviceRows[0].requires_reason && !input.reason) {
        throw badRequest('Este servicio requiere indicar el motivo de la consulta');
      }

      // Portal: si trae comprobante de verificación del teléfono, se valida y se bloquea aquí mismo.
      const verified = channel === 'PORTAL' && input.verificationToken
        ? await lockVerification(db, { token: input.verificationToken, ...input })
        : null;
      if (channel === 'PORTAL' && !verified && config.portalVerification === 'required') {
        throw badRequest('Verifique su teléfono con el código que le enviamos antes de enviar la solicitud.');
      }

      // Paciente: un solo registro por tipo + número de documento. El INSERT ... ON CONFLICT deja la
      // fila bloqueada: dos solicitudes simultáneas del mismo paciente se procesan una tras otra.
      // Un paciente nuevo creado sin verificación NO queda con autorización registrada ni teléfono confirmado.
      const phoneMethod = channel === 'ADMISIONES' ? 'PERSONAL' : verified ? `OTP_${verified.channel}` : null;
      const { rows: patientRows } = await db.query(
        `INSERT INTO patients (document_type, document_number, full_name, first_names, last_names, phone, email,
                               phone_verified_at, phone_verification_method)
         VALUES ($1,$2,$3,$4,$5,$6,$7, CASE WHEN $8::varchar IS NULL THEN NULL ELSE now() END, $8::varchar)
         ON CONFLICT (document_type, document_number) DO UPDATE SET updated_at = patients.updated_at
         RETURNING id, phone, phone_verified_at, (xmax = 0) AS inserted`,
        [input.documentType, input.documentNumber, fullName, input.firstNames, input.lastNames, input.phone, email, phoneMethod],
      );
      const patient = patientRows[0];

      // Nivel de verificación de la solicitud (estado diferenciado; ver migración 005).
      let verification;
      let adoptRecord = false; // el registro existente no tenía ningún dato confirmado: lo reemplaza el verificado
      if (channel === 'ADMISIONES') verification = 'PERSONAL';
      else if (!verified) verification = 'SIN_VERIFICAR';
      else if (patient.inserted) verification = 'OTP_TITULAR';
      else if (!patient.phone_verified_at) { verification = 'OTP_TITULAR'; adoptRecord = true; }
      else verification = toE164(patient.phone) === toE164(input.phone) ? 'OTP_TITULAR' : 'OTP_OTRO_TELEFONO';
      // Solo esta solicitud se atribuye al titular: cuenta en su cupo y registra su autorización.
      const attributable = verification === 'PERSONAL' || verification === 'OTP_TITULAR';

      // El personal habló con el paciente y puede corregir su registro. Desde el portal nadie modifica
      // los datos de contacto ya confirmados de un paciente; solo se completa un registro que no tenía
      // ningún dato confirmado, con el teléfono que se acaba de verificar.
      const patientUpdated = !patient.inserted && (channel === 'ADMISIONES' || adoptRecord);
      if (patientUpdated) {
        await db.query(
          `UPDATE patients SET full_name = $2, first_names = $3, last_names = $4, phone = $5, email = $6,
                  phone_verified_at = now(), phone_verification_method = $7, updated_at = now()
            WHERE id = $1`,
          [patient.id, fullName, input.firstNames, input.lastNames, input.phone, email, phoneMethod],
        );
      }

      // Cupos separados: lo no atribuible al titular nunca consume su cupo ni bloquea sus solicitudes.
      const bucket = attributable
        ? "verification IN ('PERSONAL','OTP_TITULAR')"
        : "verification IN ('SIN_VERIFICAR','OTP_OTRO_TELEFONO')";
      const { rows: activeRows } = await db.query(
        `SELECT count(*)::int AS n FROM appointments
          WHERE patient_id = $1 AND ${bucket} AND status NOT IN ${FINAL_SQL} AND start_at > now()`,
        [patient.id],
      );
      if (publicRules) {
        if (attributable && activeRows[0].n >= config.maxActiveRequestsPerPatient) {
          throw conflict('Ya tiene el máximo de solicitudes activas. Comuníquese con la Clínica para gestionarlas.');
        }
        if (!attributable && activeRows[0].n >= config.maxUnverifiedRequestsPerDocument) {
          throw conflict('Este documento ya tiene el máximo de solicitudes sin verificar. Verifique su teléfono con un código '
            + 'para continuar, o comuníquese con la Clínica.');
        }
        const { rows: dup } = await db.query(
          `SELECT 1 FROM appointments
            WHERE patient_id = $1 AND ${bucket} AND specialty_id = $2 AND status NOT IN ${FINAL_SQL}
              AND start_at >= $3 AND start_at < $4 LIMIT 1`,
          [patient.id, specialtyId, toInstant(date, '00:00'), toInstant(addDays(date, 1), '00:00')],
        );
        if (dup.length) {
          throw conflict('Ya tiene una solicitud activa de este servicio para ese día. Consulte su estado con el código que recibió.');
        }
      }

      const slot = await reserveSlot(db, { specialtyId, siteId, professionalId: professionalId ?? null, date, time });

      const { rows } = await db.query(
        `INSERT INTO appointments
           (patient_id, specialty_id, professional_id, site_id, start_at, end_at, status, reason, channel, assigned_to,
            contact_name, contact_phone, contact_email, verification, phone_verification_id, declared_consent_version)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) RETURNING id, code, start_at, created_at`,
        [patient.id, specialtyId, slot.professionalId, slot.siteId, slot.startAt, slot.endAt, status, input.reason || null,
          channel, assignedTo, fullName, input.phone, email, verification, verified?.id ?? null,
          attributable ? null : input.consentVersion],
      );
      const appt = rows[0];
      if (verified) await markVerificationUsed(db, verified.id, appt.id);

      // Autorizaciones: solo con evidencia atribuible al titular (verificación en su teléfono, o el
      // personal que habló con él). Lo que acepta un remitente no verificado queda en la solicitud
      // (declared_consent_version), nunca como autorización del paciente.
      if (attributable) {
        const consents = [['TRATAMIENTO_DATOS', true], ['CONTACTO_NOTIFICACIONES', Boolean(input.contactConsent)]];
        for (const [type, granted] of consents) {
          await db.query(
            `INSERT INTO consent_records
               (patient_id, appointment_id, consent_type, granted, text_version, channel, recorded_by, phone_verification_id, ip)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
            [patient.id, appt.id, type, granted, input.consentVersion, channel, userId, verified?.id ?? null,
              channel === 'PORTAL' ? req.ip ?? null : null],
          );
        }
        await db.query('UPDATE patients SET data_consent_at = now(), consent_version = $2 WHERE id = $1', [patient.id, input.consentVersion]);
      }

      await db.query(
        `INSERT INTO appointment_status_history (appointment_id, action, from_status, to_status, changed_by, note)
         VALUES ($1, 'CREAR', NULL, $2, $3, $4)`,
        [appt.id, status, userId, historyNote],
      );
      await enqueueNotification(db, {
        appointmentId: appt.id,
        eventType: status === Status.CONFIRMADA ? NotificationEvent.CITA_CONFIRMADA : NotificationEvent.SOLICITUD_RECIBIDA,
        payload: { code: appt.code },
      });
      await audit(req, {
        action: auditAction, module: auditModule, entity: 'appointment', entityId: appt.code,
        detail: {
          canal: channel, estado: status, verificacion: verification, pacienteNuevo: patient.inserted,
          registroPacienteActualizado: patientUpdated, solicitudesActivasPrevias: activeRows[0].n,
          autorizacionRegistrada: attributable, autorizaContacto: attributable && Boolean(input.contactConsent),
        },
      }, db);
      const managePath = await issuePatientLink(db, appt.id, userId);

      return {
        id: appt.id,
        code: appt.code,
        status,
        verification,
        receivedAt: appt.created_at,
        date: localDate(appt.start_at),
        time: localTime(appt.start_at),
        serviceName: serviceRows[0].name,
        professionalName: slot.professionalName,
        siteName: slot.siteName,
        managePath, // enlace privado del paciente: solo se entrega en esta respuesta
      };
    });
  } catch (err) {
    if (isUniqueViolation(err)) throw conflict('El horario seleccionado acaba de ser tomado. Por favor elija otro.');
    throw err;
  }
}

/**
 * Portal del paciente: la solicitud queda PENDIENTE de revisión. Nunca se confirma sola:
 * solo un usuario administrativo puede convertirla en una cita confirmada.
 */
export async function createPublicRequest(req, input) {
  const { id: _id, ...result } = await createAppointment(req, input, {
    channel: 'PORTAL',
    status: Status.PENDIENTE,
    historyNote: 'Solicitud enviada por el paciente desde el portal',
    auditAction: 'CREAR_SOLICITUD',
    auditModule: 'portal',
    publicRules: true,
  });
  return result; // el id interno no se expone al portal
}

/**
 * El personal registra una cita para un paciente que llamó o escribió. Como habla directamente
 * con el paciente, por defecto queda CONFIRMADA; si falta algo por validar, queda EN_GESTION.
 * No aplican las protecciones contra abuso anónimo del portal (límite y duplicados):
 * los posibles duplicados se muestran en el detalle y en el asistente de gestión.
 */
export async function createStaffAppointment(req, { confirmNow, note, ...input }) {
  return createAppointment(req, input, {
    channel: 'ADMISIONES',
    status: confirmNow ? Status.CONFIRMADA : Status.EN_GESTION,
    assignedTo: req.user.id,
    historyNote: note || 'Cita creada por el personal (llamada o mensaje del paciente)',
    auditAction: 'CREAR_CITA_ADMISIONES',
    auditModule: 'appointments',
    publicRules: false,
  });
}

/** Busca un paciente por documento para prellenar el formulario del personal. Se audita. */
export async function findPatient(req, { documentType, documentNumber }) {
  const { rows } = await query(
    `SELECT p.id, p.full_name AS "fullName", p.first_names AS "firstNames", p.last_names AS "lastNames", p.phone, p.email,
            (SELECT count(*)::int FROM appointments a
              WHERE a.patient_id = p.id AND a.status NOT IN ${FINAL_SQL} AND a.start_at > now()) AS "activeAppointments"
       FROM patients p WHERE p.document_type = $1 AND p.document_number = $2`,
    [documentType, documentNumber],
  );
  await audit(req, {
    action: 'BUSCAR_PACIENTE', module: 'appointments', entity: 'patient',
    entityId: rows[0] ? rows[0].id : null, result: rows[0] ? 'EXITO' : 'FALLO',
  });
  return { found: Boolean(rows[0]), patient: rows[0] ?? null };
}

/** Consulta pública: exige código + documento y devuelve solo datos mínimos. */
export async function lookupPublic(req, { code, documentNumber }) {
  const { rows } = await query(
    `SELECT a.id, a.code, a.status, a.start_at, a.created_at, sp.name AS service, pr.full_name AS professional,
            si.name AS site, pa.full_name
       FROM appointments a
       JOIN patients pa ON pa.id = a.patient_id
       JOIN specialties sp ON sp.id = a.specialty_id
       JOIN professionals pr ON pr.id = a.professional_id
       JOIN sites si ON si.id = a.site_id
      WHERE a.code = $1 AND upper(pa.document_number) = upper($2)`,
    [code, documentNumber],
  );
  const found = rows[0];
  await audit(req, {
    action: 'CONSULTAR_ESTADO', module: 'portal', entity: 'appointment', entityId: code,
    result: found ? 'EXITO' : 'FALLO',
  });
  // Mismo mensaje si el código no existe o el documento no coincide (no revela cuál falló).
  if (!found) throw new HttpError(404, 'No encontramos una solicitud con esos datos');

  let infoRequest = null;
  if (found.status === Status.INFO_SOLICITADA) {
    const { rows: notes } = await query(
      `SELECT note FROM appointment_status_history
        WHERE appointment_id = $1 AND action = 'SOLICITAR_INFO' ORDER BY id DESC LIMIT 1`,
      [found.id],
    );
    infoRequest = notes[0]?.note ?? null;
  }
  return {
    code: found.code,
    status: found.status,
    receivedAt: found.created_at,
    date: localDate(found.start_at),
    time: localTime(found.start_at),
    service: found.service,
    professional: found.professional,
    site: found.site,
    patientName: maskName(found.full_name),
    infoRequest,
  };
}

/** "María Ficticio Demo" → "María F. D." */
export function maskName(fullName) {
  const [first, ...rest] = fullName.split(' ').filter(Boolean);
  return `${first} ${rest.map((w) => `${w[0]}.`).join(' ')}`.trim();
}
