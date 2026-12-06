import { query } from '../../db/pool.js';
import { config } from '../../config.js';
import { badRequest, conflict } from '../../lib/errors.js';
import { addDays, isoWeekday, localDate, localTime, timeToMinutes, toInstant } from '../../lib/time.js';
import { BLOCKING_SQL } from '../appointments/status.js';
import { buildSlots } from './slots.js';
import { loadRealAgenda } from './real-agenda.js';
import { pickSlot } from '../assignment/assignment.js';

/** Verifica que la fecha esté dentro de la ventana de agendamiento (hoy .. hoy + N días). */
export function assertBookableDate(date) {
  const today = localDate();
  if (date < today || date > addDays(today, config.bookingWindowDays)) {
    throw badRequest(`La fecha debe estar entre hoy y los próximos ${config.bookingWindowDays} días`);
  }
}

/**
 * Primera fecha que se ofrece al PÚBLICO (formulario, asistente), según el ajuste `booking_window {minDate}`.
 * Es ofrecimiento, no regla de agenda: el personal puede seguir programando antes. null = sin mínimo.
 */
export async function getPublicMinDate(db = { query }) {
  const { rows } = await db.query("SELECT value FROM settings WHERE key = 'booking_window'");
  const d = rows[0]?.value?.minDate;
  return typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : null;
}

/** Fecha reservable por el público: dentro de la ventana y no antes de la fecha mínima ofrecida. */
export async function assertPublicDate(date, db = { query }) {
  assertBookableDate(date);
  const min = await getPublicMinDate(db);
  if (min && date < min) throw badRequest(`Por ahora las citas se ofrecen desde el ${min}. Elija una fecha igual o posterior.`);
}

/** Recorta cada ventana semanal a los bloques de atención de su sede en ese día. */
function clipToSiteHours(windows, hours, weekday) {
  return windows.flatMap((w) => {
    const ofSite = hours.filter((h) => h.site_id === w.siteId);
    if (!ofSite.length) return [w];
    return ofSite.filter((h) => h.weekday === weekday)
      .map((h) => ({ ...w, startMin: Math.max(w.startMin, timeToMinutes(h.open_time)), endMin: Math.min(w.endMin, timeToMinutes(h.close_time)) }))
      .filter((c) => c.startMin < c.endMin);
  });
}

/**
 * Turnos libres de un servicio en una fecha, opcionalmente filtrados por sede y profesional.
 *
 * Reglas (todas administrables desde el panel; ninguna está escrita en el código):
 *  - Solo servicios, profesionales y sedes activos, y profesionales asociados al servicio.
 *  - Ventanas = horario semanal del profesional en la sede, recortado al horario de atención de la sede (si lo tiene),
 *    + aperturas extraordinarias (que sí pueden salirse de él).
 *  - Profesionales con turnos reales recientes de SaludSystem12: se ofrecen EXACTAMENTE esos turnos (con su duración), solo si
 *    caben en el horario de la sede; no aplican su horario semanal ni las aperturas extraordinarias (ver real-agenda.js).
 *  - Se descuentan festivos, días no laborables, bloqueos y ausencias.
 *  - Se descuentan las citas CONFIRMADAS del profesional que se crucen con el turno (por intervalo,
 *    no solo por hora de inicio: servicios de distinta duración no pueden solaparse).
 *    Una solicitud pendiente NO ocupa el turno: el horario que eligió el paciente es una preferencia
 *    y la disponibilidad se valida de nuevo al confirmar (validateForConfirmation).
 * Si no hay reglas configuradas, el resultado es una lista vacía.
 *
 * `excludeAppointmentId` permite que una cita que se está reprogramando no se bloquee a sí misma.
 */
export async function getAvailability(
  { specialtyId, siteId = null, professionalId = null, date, excludeAppointmentId = null },
  db = { query },
) {
  const { rows: serviceRows } = await db.query(
    'SELECT slot_minutes, interval_minutes FROM specialties WHERE id = $1 AND active', [specialtyId],
  );
  const service = serviceRows[0];
  if (!service) return [];

  const dayStart = toInstant(date, '00:00');
  const dayEnd = toInstant(addDays(date, 1), '00:00');

  // Consultas en secuencia: `db` puede ser el cliente de una transacción (una sola conexión).
  const weekly = await db.query(
      `SELECT p.id AS professional_id, p.full_name, s.site_id, si.name AS site_name, s.start_time, s.end_time
         FROM schedules s
         JOIN professionals p ON p.id = s.professional_id AND p.active
         JOIN sites si ON si.id = s.site_id AND si.active
         JOIN professional_services ps ON ps.professional_id = p.id AND ps.specialty_id = $1
        WHERE s.weekday = $2 AND ($3::int IS NULL OR s.site_id = $3) AND ($4::int IS NULL OR p.id = $4)`,
      [specialtyId, isoWeekday(date), siteId, professionalId],
  );
  const extras = await db.query(
      `SELECT p.id AS professional_id, p.full_name, e.site_id, si.name AS site_name, e.start_at, e.end_at
         FROM agenda_exceptions e
         JOIN professionals p ON p.id = e.professional_id AND p.active
         JOIN sites si ON si.id = e.site_id AND si.active
         JOIN professional_services ps ON ps.professional_id = p.id AND ps.specialty_id = $1
        WHERE e.kind = 'APERTURA_EXTRA' AND e.start_at < $3 AND e.end_at > $2
          AND ($4::int IS NULL OR e.site_id = $4) AND ($5::int IS NULL OR p.id = $5)`,
      [specialtyId, dayStart, dayEnd, siteId, professionalId],
  );

  // Horario de atención de las sedes: sin ningún bloque no restringe; con bloques, un día sin bloque está cerrado.
  const hours = await db.query(
      `SELECT site_id, weekday, open_time, close_time FROM site_hours WHERE site_id = ANY($1::int[])`,
      [[...new Set(weekly.rows.map((r) => r.site_id))]],
  );

  const real = await loadRealAgenda(db, { specialtyId, siteId, professionalId, weekday: isoWeekday(date) });

  const scheduled = [
    ...clipToSiteHours(weekly.rows.map((r) => ({
      professionalId: r.professional_id, professionalName: r.full_name, siteId: r.site_id, siteName: r.site_name,
      startMin: timeToMinutes(r.start_time), endMin: timeToMinutes(r.end_time),
    })), hours.rows, isoWeekday(date)),
    ...extras.rows.map((r) => {
      const start = new Date(Math.max(new Date(r.start_at), dayStart));
      const end = new Date(Math.min(new Date(r.end_at), dayEnd));
      return {
        professionalId: r.professional_id, professionalName: r.full_name, siteId: r.site_id, siteName: r.site_name,
        startMin: timeToMinutes(localTime(start)),
        endMin: end.getTime() === dayEnd.getTime() ? 24 * 60 : timeToMinutes(localTime(end)),
      };
    }),
  ];
  const windows = [...scheduled.filter((w) => !real.professionalIds.has(w.professionalId)), ...real.windows];
  if (windows.length === 0) return [];

  const professionalIds = [...new Set(windows.map((w) => w.professionalId))];
  const closures = await db.query(
      `SELECT site_id AS "siteId", professional_id AS "professionalId", start_at AS "startAt", end_at AS "endAt"
         FROM agenda_exceptions
        WHERE kind <> 'APERTURA_EXTRA' AND start_at < $2 AND end_at > $1`,
      [dayStart, dayEnd],
  );
  // Turnos ocupados: citas confirmadas de Salutis + citas que admisiones ya agendó directamente en SaludSystem12
  // (espejo external_busy_slots). Una cita de Salutis ya enviada a SaludSystem12 aparece en ambas: no importa, ocupa lo mismo.
  const taken = await db.query(
      `SELECT professional_id AS "professionalId", start_at AS "startAt", end_at AS "endAt"
         FROM appointments
        WHERE status IN ${BLOCKING_SQL} AND start_at < $2 AND end_at > $1
          AND professional_id = ANY($3::int[]) AND ($4::int IS NULL OR id <> $4)
        UNION ALL
       SELECT e.professional_id, e.start_at, e.end_at
         FROM external_busy_slots e
        WHERE e.start_at < $2 AND e.end_at > $1 AND e.professional_id = ANY($3::int[])
          AND ($4::int IS NULL OR NOT EXISTS (SELECT 1 FROM appointments x WHERE x.id = $4 AND x.saludsystem_ref = e.source_ref))`,
      [dayStart, dayEnd, professionalIds, excludeAppointmentId],
  );

  return buildSlots({
    date,
    windows,
    closures: closures.rows,
    taken: taken.rows,
    durationMin: service.slot_minutes,
    stepMin: service.interval_minutes,
  });
}

/**
 * Valida un turno dentro de una transacción (al recibir una solicitud, al reprogramar).
 * Bloquea la fila del profesional y vuelve a calcular la disponibilidad: dos transacciones
 * simultáneas sobre el mismo profesional se ejecutan una después de la otra.
 * Para solicitudes sin confirmar el turno no queda ocupado: solo se verifica que la preferencia
 * sea válida (dentro de la agenda y sin una cita confirmada en ese horario).
 */
export async function reserveSlot(db, {
  specialtyId, siteId = null, professionalId = null, date, time, excludeAppointmentId = null, preferredProfessionalId = null,
}) {
  const atTime = (await getAvailability({ specialtyId, siteId, professionalId, date, excludeAppointmentId }, db))
    .filter((s) => s.time === time);
  // Sin profesional elegido (lo normal en el portal): se asigna de forma equitativa entre los libres a esa hora.
  const first = professionalId ? atTime[0] : await pickSlot(db, atTime, { date, preferredProfessionalId });
  if (!first) throw conflict('El horario seleccionado ya no está disponible. Por favor elija otro.', 'HORARIO_OCUPADO');

  await db.query('SELECT id FROM professionals WHERE id = $1 FOR UPDATE', [first.professionalId]);
  const confirmed = (await getAvailability(
    { specialtyId, siteId: first.siteId, professionalId: first.professionalId, date, excludeAppointmentId }, db,
  )).find((s) => s.time === time);
  if (!confirmed) throw conflict('El horario seleccionado acaba de ser tomado. Por favor elija otro.', 'HORARIO_OCUPADO');
  return confirmed;
}

/**
 * Validación obligatoria antes de confirmar (dentro de la transacción de la confirmación).
 *
 * 1. Bloquea la fila del profesional: dos confirmaciones simultáneas para el mismo profesional
 *    se ejecutan en serie; la segunda ve la primera ya confirmada.
 * 2. Si otra cita confirmada se cruza con el horario → conflicto, indicando cuál.
 * 3. Si el horario ya no está dentro de la agenda (bloqueo, festivo, ausencia, cambio de horario,
 *    profesional/servicio/sede inactivos) → conflicto.
 * En ambos casos el personal debe elegir otra alternativa (reprogramar).
 * Respaldo en la base de datos: índice único parcial sobre (profesional, inicio) de citas confirmadas.
 */
export async function validateForConfirmation(db, appt, nameOf = (clashing) => clashing.code) {
  await db.query('SELECT id FROM professionals WHERE id = $1 FOR UPDATE', [appt.professional_id]);

  const start = new Date(appt.start_at);
  const slots = await getAvailability({
    specialtyId: appt.specialty_id, siteId: appt.site_id, professionalId: appt.professional_id,
    date: localDate(start), excludeAppointmentId: appt.id,
  }, db);
  const slot = slots.find((s) => s.time === localTime(start));
  // Con turno real la cita dura lo que dura el turno (la solicitud pudo recibirse con la duración del servicio).
  const endAt = slot?.source === 'SALUDSYSTEM12' ? new Date(slot.endAt) : appt.end_at;

  const { rows: clash } = await db.query(
    `SELECT code, site_id, professional_id,
            (SELECT institution_id FROM sites s WHERE s.id = appointments.site_id) AS institution_id FROM appointments
      WHERE professional_id = $1 AND id <> $2 AND status IN ${BLOCKING_SQL}
        AND start_at < $4 AND end_at > $3
      ORDER BY start_at LIMIT 1`,
    [appt.professional_id, appt.id, appt.start_at, endAt],
  );
  if (clash[0]) {
    throw conflict(`El horario ya está ocupado por la cita confirmada ${nameOf(clash[0])}. Elija otra alternativa (reprogramar) o rechace la solicitud.`);
  }

  if (!slot) {
    throw conflict('El horario ya no está disponible en la agenda (bloqueo, festivo, ausencia o cambio de horario). Elija otra alternativa (reprogramar).');
  }
  if (endAt !== appt.end_at) await db.query('UPDATE appointments SET end_at = $2 WHERE id = $1', [appt.id, endAt]);
}
