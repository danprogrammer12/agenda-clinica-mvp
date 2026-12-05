import { query, withTransaction } from '../../db/pool.js';
import { conflict, HttpError, notFound, badRequest } from '../../lib/errors.js';
import { localDate, localTime, toInstant } from '../../lib/time.js';
import { audit } from '../audit/audit.service.js';
import { toCsv } from '../../lib/csv.js';
import { inScope } from '../security/authz.js';
import { assertBookingTargetInScope } from '../security/targets.js';
import { config } from '../../config.js';
import { patientScopeCondition, scopeCondition, scopeFragment } from '../security/scope.js';
import { getAvailability, assertBookableDate, reserveSlot, validateForConfirmation } from '../catalog/availability.service.js';
import { enqueueNotification, NotificationEvent, notificationChannelStatus } from '../integrations/notifications.service.js';
import { saludSystem12 } from '../integrations/saludsystem12.adapter.js';
import { activeLinkInfo } from '../patient-links/patient-links.service.js';
import { getSettings } from '../communications/settings.service.js';
import { buildWhatsappContact } from '../communications/whatsapp-contact.js';
import { manualNoticeState, MANUAL_NOTICE_PREFIX, REASON_TEXT } from './manual-notice.js';
import { ACTION_PERMISSION, allowedActions, BLOCKING_SQL, FINAL_SQL, RELEASED_SQL, TRANSITIONS, Status, UNRESOLVED_STATUSES } from './status.js';


const SELECT_APPOINTMENT = `
  SELECT a.id, a.code, a.status, a.start_at AS "startAt", a.end_at AS "endAt", a.reason, a.channel,
         a.created_at AS "createdAt", a.updated_at AS "updatedAt", a.cancel_reason AS "cancelReason",
         a.saludsystem_ref AS "saludsystemRef", a.saludsystem_reg_at AS "saludsystemRegAt",
         a.payer_id AS "payerId", a.authorization_no AS "authorizationNo",
         a.saludsystem_sync_status AS "syncStatus", a.saludsystem_sync_error AS "syncError",
         a.specialty_id AS "specialtyId", sp.name AS "specialtyName",
         a.professional_id AS "professionalId", pr.full_name AS "professionalName",
         a.site_id AS "siteId", si.name AS "siteName", si.institution_id AS "institutionId",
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
 * Contexto de acceso del usuario (de la sesión, nunca del cliente): `scope` limita todo a su institución, sedes y agendas
 * (el perfil heredado PROFESIONAL solo tiene su agenda); `permissions` filtra las acciones que se le ofrecen.
 * Sin contexto (tareas internas del sistema) no se restringe.
 */
const NO_CONTEXT = Object.freeze({ scope: null, permissions: null });

/** Fuera de alcance = igual que inexistente (404): no se revela que el recurso existe. */
export const outOfScope = (ctx, row) => !inScope(ctx.scope, {
  institutionId: row.institutionId ?? row.institution_id, siteId: row.siteId ?? row.site_id, professionalId: row.professionalId ?? row.professional_id,
});
export const LOCK_WITH_SITE = `SELECT a.*, si.institution_id FROM appointments a JOIN sites si ON si.id = a.site_id WHERE a.id = $1 FOR UPDATE OF a`;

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

/** Filtros comunes del listado y de la exportación. Incluye SIEMPRE el alcance del usuario. */
function appointmentFilters(f, ctx) {
  const where = [];
  const params = [];
  const add = (sql, value) => {
    params.push(value);
    where.push(sql.replace('?', `$${params.length}`));
  };
  where.push(scopeCondition(ctx.scope, { site: 'a.site_id', professional: 'a.professional_id' }, (v) => { params.push(v); return `$${params.length}`; }));
  if (f.status?.length) add('a.status = ANY(?::text[])', f.status);
  if (f.specialtyId) add('a.specialty_id = ?', f.specialtyId);
  if (f.professionalId) add('a.professional_id = ?', f.professionalId);
  if (f.siteId) add('a.site_id = ?', f.siteId);
  if (f.channel) add('a.channel = ?', f.channel);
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
  return { whereSql: where.length ? `WHERE ${where.join(' AND ')}` : '', params, order: f.sort === 'start' ? 'a.start_at ASC' : 'a.created_at DESC' };
}

export const EXPORT_MAX_ROWS = 5000;
const EXPORT_HEADER = ['Código', 'Estado', 'Fecha de la cita', 'Hora', 'Servicio', 'Profesional', 'Sede', 'Canal', 'Tipo de documento', 'Documento', 'Paciente', 'Teléfono', 'Recibida'];
const CHANNEL_LABEL = { PORTAL: 'Portal web', WHATSAPP: 'WhatsApp', ADMISIONES: 'Personal' };

/**
 * Exportación CSV con los mismos filtros, alcance y ocultamiento de datos que el listado. Sin correo ni motivo de consulta
 * (minimización). La auditoría guarda los filtros y la cantidad, nunca los datos exportados.
 */
export async function exportAppointments(req, f, ctx = NO_CONTEXT) {
  const { whereSql, params, order } = appointmentFilters(f, ctx);
  params.push(EXPORT_MAX_ROWS + 1);
  const { rows } = await query(`${SELECT_APPOINTMENT} ${whereSql} ORDER BY ${order}, a.id LIMIT $${params.length}`, params);
  const truncated = rows.length > EXPORT_MAX_ROWS;
  const data = rows.slice(0, EXPORT_MAX_ROWS).map((row) => redactPatient(row, ctx)).map((a) => [
    a.code, a.status, localDate(a.startAt), localTime(a.startAt), a.specialtyName, a.professionalName, a.siteName,
    CHANNEL_LABEL[a.channel] ?? a.channel, a.documentType, a.documentNumber, a.patientName, a.contactPhone ?? a.phone,
    `${localDate(a.createdAt)} ${localTime(a.createdAt)}`,
  ]);
  // El texto de búsqueda puede ser un nombre o un documento: solo se anota que se usó.
  const { q, ...filters } = f;
  await audit(req, { action: 'EXPORTAR_CITAS', module: 'appointments', entity: 'appointment', detail: { filtros: filters, conBusqueda: Boolean(q), filas: data.length, truncado: truncated } });
  return { csv: toCsv(EXPORT_HEADER, data), truncated };
}

export async function listAppointments(f, ctx = NO_CONTEXT) {
  const { whereSql, params, order } = appointmentFilters(f, ctx);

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

/** Código de la cita que ocupa el turno; si está fuera del alcance se avisa sin identificarla. */
function takenBy(ctx, row) {
  if (!row) return null;
  return outOfScope(ctx, row) ? 'de otra sede' : row.code;
}

export async function getAppointmentDetail(id, ctx = NO_CONTEXT) {
  const { rows } = await query(`${SELECT_APPOINTMENT} WHERE a.id = $1`, [id]);
  const appointment = rows[0];
  // Un profesional solo ve su propia agenda: una cita ajena responde igual que una inexistente.
  if (!appointment || outOfScope(ctx, appointment)) {
    throw notFound('Solicitud no encontrada');
  }

  // Duplicados: solo se nombran solicitudes dentro del alcance del usuario.
  const dupParams = [appointment.patientId, appointment.specialtyId, id];
  const dupScope = scopeCondition(ctx.scope, { site: 'site_id', professional: 'professional_id' }, (v) => { dupParams.push(v); return `$${dupParams.length}`; });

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
      `SELECT id, channel, kind, event_type AS "eventType", status, attempts, last_error AS "error",
              created_at AS "createdAt", sent_at AS "sentAt", delivered_at AS "deliveredAt"
         FROM communications WHERE appointment_id = $1 ORDER BY created_at, id`,
      [id],
    ),
    activeLinkInfo(id),
    query(
      `SELECT id, code, status, start_at AS "startAt" FROM appointments
        WHERE patient_id = $1 AND specialty_id = $2 AND id <> $3
          AND status NOT IN ${FINAL_SQL} AND end_at > now() AND ${dupScope}
        ORDER BY start_at`,
      dupParams,
    ),
    // Otras solicitudes o citas vigentes del mismo profesional que se cruzan con este horario.
    query(
      `SELECT id, code, status, site_id, professional_id, status IN ${BLOCKING_SQL} AS confirmed,
              (SELECT institution_id FROM sites s WHERE s.id = appointments.site_id) AS institution_id
         FROM appointments
        WHERE professional_id = $1 AND id <> $2 AND status NOT IN ${FINAL_SQL}
          AND start_at < $4 AND end_at > $3
        ORDER BY confirmed DESC, created_at`,
      [appointment.professionalId, id, appointment.startAt, appointment.endAt],
    ),
  ]);
  const unresolved = UNRESOLVED_STATUSES.includes(appointment.status);
  const notice = await manualNoticeState({ query }, appointment, history.rows);
  // El teléfono para el enlace solo se entrega a quien puede ver los datos de contacto del paciente.
  const { digits: noticeDigits, ...manualNotice } = notice;
  manualNotice.whatsappDigits = notice.eligible && seesPatientData(ctx) ? noticeDigits : null;

  const actions = allowedActions(appointment.status)
    .filter((action) => !ctx.permissions || ctx.permissions.includes(ACTION_PERMISSION[action]));
  return {
    ...redactPatient(appointment, ctx),
    allowedActions: actions,
    history: history.rows,
    notifications: notifications.rows,
    manualNotice,
    notificationChannel: notificationChannelStatus(),
    patientLink,
    possibleDuplicates: duplicates.rows,
    // Solo para solicitudes sin confirmar: si el horario preferido ya está ocupado y quién más lo pide.
    slotStatus: unresolved ? {
      takenBy: takenBy(ctx, overlapping.rows.find((r) => r.confirmed)),
      competing: overlapping.rows.filter((r) => !r.confirmed && !outOfScope(ctx, r)).map(({ id: rid, code, status }) => ({ id: rid, code, status })),
    } : null,
    contactDiffers: seesPatientData(ctx) && appointment.channel === 'PORTAL'
      && (appointment.contactPhone !== appointment.phone || (appointment.contactEmail || null) !== (appointment.email || null)),
  };
}

export async function calendarEvents({ from, to, specialtyId, professionalId, siteId, status, channel }, ctx = NO_CONTEXT) {
  const statuses = status?.length ? status : Object.values(Status).filter((s) => s !== Status.CANCELADA && s !== Status.RECHAZADA);
  const [scopeSql, scopeParams] = scopeFragment(ctx.scope, { site: 'a.site_id', professional: 'a.professional_id' }, 8);
  const { rows } = await query(
    `SELECT a.id, a.code, a.status, a.start_at AS "startAt", a.end_at AS "endAt",
            pa.full_name AS "patientName", sp.name AS "specialtyName", pr.full_name AS "professionalName",
            si.name AS "siteName", a.professional_id AS "professionalId", a.specialty_id AS "specialtyId",
            a.site_id AS "siteId", a.channel
       FROM appointments a
       JOIN patients pa ON pa.id = a.patient_id
       JOIN specialties sp ON sp.id = a.specialty_id
       JOIN professionals pr ON pr.id = a.professional_id
       JOIN sites si ON si.id = a.site_id
      WHERE a.start_at >= $1 AND a.start_at < $2 AND a.status = ANY($3::text[])
        AND ($4::int IS NULL OR a.specialty_id = $4) AND ($5::int IS NULL OR a.professional_id = $5)
        AND ($6::int IS NULL OR a.site_id = $6) AND ($7::text IS NULL OR a.channel = $7)
        AND ${scopeSql}
      ORDER BY a.start_at`,
    [new Date(from), new Date(to), statuses, specialtyId ?? null, professionalId ?? null, siteId ?? null,
      channel ?? null, ...scopeParams],
  );
  return rows;
}

/** Indicadores del tablero. Todas las cifras salen de la base de datos. */
export async function dashboard(ctx = NO_CONTEXT) {
  const today = localDate();
  const dayStart = toInstant(today, '00:00');
  // El alcance del usuario viaja como un único parámetro JSON ($1): institución, sedes y agendas permitidas (nulo = sin restricción).
  const s = ctx.scope;
  const scope = s ? JSON.stringify({ i: s.institutionId, f: s.full, s: s.siteIds, p: s.professionalIds }) : null;
  const scoped = `($1::jsonb IS NULL OR (a.site_id IN (SELECT id FROM sites WHERE institution_id = ($1::jsonb->>'i')::int)
    AND (($1::jsonb->>'f')::boolean OR a.site_id IN (SELECT jsonb_array_elements_text($1::jsonb->'s')::int)
         OR a.professional_id IN (SELECT jsonb_array_elements_text($1::jsonb->'p')::int))))`;
  // Disponibilidad del día: con una única agenda o sede se acota; con más, se muestra la de la institución (solo cuenta de turnos libres).
  const onlyAgenda = s && !s.full && !s.siteIds.length && s.professionalIds.length === 1 ? s.professionalIds[0] : null;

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
    query(`SELECT id, name FROM specialties WHERE active AND ($1::jsonb IS NULL OR institution_id = ($1::jsonb->>'i')::int) ORDER BY name`, [scope]),
  ]);

  const availabilityToday = [];
  for (const svc of services.rows) {
    availabilityToday.push({
      specialtyId: svc.id,
      specialtyName: svc.name,
      freeSlots: (await getAvailability({ specialtyId: svc.id, professionalId: onlyAgenda, date: today })).length,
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
      const { rows } = await db.query(LOCK_WITH_SITE, [id]);
      const current = rows[0];
      if (!current || outOfScope(ctx, current)) {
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

/**
 * El funcionario habló con el paciente: confirma el teléfono de contacto de la solicitud y registra su autorización de
 * avisos a nombre del paciente (D33). Va dentro de la transacción de la confirmación y ANTES de crear el aviso.
 */
async function registerContactConfirmation(db, req, current) {
  const allowed = ['consents:manage', 'patients:update'].every((p) => req.user?.permissions.includes(p));
  if (!allowed) throw new HttpError(403, 'No tiene permisos para confirmar el teléfono y la autorización del paciente');
  const phone = current.contact_phone;
  if (!phone) throw badRequest('La solicitud no tiene teléfono de contacto');
  await db.query(
    `UPDATE patients SET phone = $2, phone_verified_at = now(), phone_verification_method = 'PERSONAL', updated_at = now() WHERE id = $1`,
    [current.patient_id, phone],
  );
  await db.query(
    `INSERT INTO consent_records
       (patient_id, appointment_id, consent_type, granted, text_version, channel, recorded_by, purpose, evidence_type, evidence_note)
     VALUES ($1,$2,'CONTACTO_NOTIFICACIONES',TRUE,$3,'VERBAL',$4,$5,'LLAMADA',$6)`,
    [current.patient_id, current.id, config.consentVersion, req.user.id, 'Avisos sobre solicitudes y citas',
      'Confirmado por el personal al aprobar la cita: habló con el paciente, que confirmó su teléfono y autorizó los avisos.'],
  );
  await audit(req, {
    action: 'CONFIRMAR_TELEFONO_Y_AUTORIZACION', module: 'patients', entity: 'patient', entityId: current.patient_id,
    detail: { solicitud: current.code },
  }, db);
}

export const confirmAppointment = (req, id, { note, contactConfirmed = false }) =>
  transition(req, id, 'CONFIRMAR', {
    note,
    notification: NotificationEvent.CITA_CONFIRMADA,
    // Validación obligatoria de disponibilidad en el backend (dentro de la misma transacción).
    guard: async (current, db) => {
      if (new Date(current.start_at) <= new Date()) {
        throw conflict('La fecha solicitada ya pasó: reprograme la solicitud antes de confirmarla');
      }
      await validateForConfirmation(db, current, (clashing) => takenBy(req.accessContext ?? NO_CONTEXT, clashing));
      if (contactConfirmed) await registerContactConfirmation(db, req, current);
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
  // Sede y profesional nuevos los envía el cliente: deben ser de su institución y de su alcance (sin indicar, se conserva lo actual).
  if (siteId != null || professionalId != null) await assertBookingTargetInScope(req, { siteId, professionalId });
  const historyExtra = {};
  return transition(req, id, 'REPROGRAMAR', {
    ...options,
    note,
    historyExtra,
    notification: NotificationEvent.CITA_REPROGRAMADA,
    extraUpdate: async (db, current) => {
      const slot = await reserveSlot(db, {
        specialtyId: current.specialty_id, siteId, professionalId, date, time, excludeAppointmentId: current.id,
        preferredProfessionalId: current.professional_id,   // al reprogramar sin indicar profesional se conserva el actual si está libre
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
    const { rows } = await db.query(LOCK_WITH_SITE, [id]);
    const current = rows[0];
    if (!current || outOfScope(ctx, current)) {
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

/**
 * Constancia MANUAL de que el funcionario avisó al paciente del cambio de horario por el WhatsApp de la Clínica. Queda en el historial
 * (usuario, fecha y hora) y en la auditoría. NO confirma que el mensaje se haya entregado y no cambia el estado de la cita. Se vuelve a
 * comprobar toda la elegibilidad en el servidor y solo se admite una constancia por cada reprogramación.
 */
export async function registerManualNotice(req, id) {
  const ctx = req.accessContext ?? NO_CONTEXT;
  const rejected = await withTransaction(async (db) => {
    const { rows } = await db.query(`${SELECT_APPOINTMENT} WHERE a.id = $1 FOR UPDATE OF a`, [id]);
    const current = rows[0];
    if (!current || outOfScope(ctx, current)) throw notFound('Solicitud no encontrada');
    const { rows: history } = await db.query(
      `SELECT h.id, h.action, h.note, h.previous_start_at AS "previousStartAt", h.created_at AS "createdAt",
              u.username, u.full_name AS "userFullName"
         FROM appointment_status_history h LEFT JOIN users u ON u.id = h.changed_by
        WHERE h.appointment_id = $1 ORDER BY h.created_at, h.id`,
      [id],
    );
    const state = await manualNoticeState(db, current, history);
    // El intento rechazado se audita FUERA de la transacción (si no, el rechazo la deshace y no queda rastro).
    if (!state.eligible) return { code: current.code, reason: state.reason };
    const note = `${MANUAL_NOTICE_PREFIX} (${localDate(current.startAt)} ${localTime(current.startAt)}). La registra el funcionario: no confirma que el mensaje se haya entregado.`;
    await db.query(
      `INSERT INTO appointment_status_history (appointment_id, action, from_status, to_status, changed_by, note)
       VALUES ($1, 'OBSERVACION', $2, $2, $3, $4)`,
      [id, current.status, req.user.id, note],
    );
    await db.query('UPDATE appointments SET updated_at = now() WHERE id = $1', [id]);
    await audit(req, {
      action: 'CONSTANCIA_AVISO_MANUAL', module: 'appointments', entity: 'appointment', entityId: current.code,
      detail: { canal: 'WHATSAPP_MANUAL', autorizacion: state.authorization, entregaConfirmada: false, nuevoHorario: current.startAt },
    }, db);
    return null;
  });
  if (rejected) {
    await audit(req, {
      action: 'CONSTANCIA_AVISO_MANUAL', module: 'appointments', entity: 'appointment', entityId: rejected.code, result: 'FALLO',
      detail: { motivo: rejected.reason },
    });
    throw conflict(REASON_TEXT[rejected.reason] ?? 'No se puede registrar la constancia');
  }
  return getAppointmentDetail(id, ctx);
}

/** Busca un paciente por documento para prellenar el formulario del personal. Se audita. */
export async function findPatient(req, { documentType, documentNumber }, scope = null) {
  const params = [documentType, documentNumber];
  const inScope = patientScopeCondition(scope, 'p.id', (v) => { params.push(v); return `$${params.length}`; });
  const { rows } = await query(
    `SELECT p.id, p.full_name AS "fullName", p.first_names AS "firstNames", p.last_names AS "lastNames", p.phone, p.email,
            (SELECT count(*)::int FROM appointments a
              WHERE a.patient_id = p.id AND a.status NOT IN ${FINAL_SQL} AND a.start_at > now()) AS "activeAppointments"
       FROM patients p WHERE p.document_type = $1 AND p.document_number = $2 AND ${inScope}`,
    params,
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
    // Botón «Contactar por WhatsApp»: solo si el canal está activado y válido; el mensaje lleva únicamente el código.
    whatsappContact: buildWhatsappContact(await getSettings(), { code: found.code, status: found.status, context: 'consulta' }),
  };
}

/** "María Ficticio Demo" → "María F. D." */
export function maskName(fullName) {
  const [first, ...rest] = fullName.split(' ').filter(Boolean);
  return `${first} ${rest.map((w) => `${w[0]}.`).join(' ')}`.trim();
}
