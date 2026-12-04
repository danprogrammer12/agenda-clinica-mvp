import { addDays, isoWeekday, toInstant } from '../../lib/time.js';

/**
 * Asignación equitativa del odontólogo.
 *
 * El paciente no elige profesional: de los profesionales libres a la hora pedida se asigna al que tenga MENOS
 * citas en la semana (de lunes a domingo) y, en empate, al que lleve más tiempo sin recibir una solicitud.
 *
 * Carga semanal = citas vigentes en Salutis (confirmadas o pendientes) + turnos ocupados en SaludSystem12
 * que no sean citas ya enviadas desde Salutis (para no contarlas dos veces).
 *
 * Con `keepSameProfessionalOnControl` (ajuste «assignment»), si el paciente ya fue atendido o tiene cita con un
 * profesional que está libre a esa hora, se conserva (continuidad del tratamiento).
 */
export const ASSIGNMENT_DEFAULTS = Object.freeze({ mode: 'EQUITATIVO', keepSameProfessionalOnControl: true });

export async function getAssignmentSettings(db) {
  const { rows } = await db.query("SELECT value FROM settings WHERE key = 'assignment'");
  const v = rows[0]?.value ?? {};
  return {
    mode: v.mode === 'PRIMER_LIBRE' ? 'PRIMER_LIBRE' : 'EQUITATIVO',
    keepSameProfessionalOnControl: v.keepSameProfessionalOnControl !== false,
  };
}

/** Lunes (inclusive) y lunes siguiente (exclusivo) de la semana de `date`, como instantes. */
export function weekBounds(date) {
  const monday = addDays(date, 1 - isoWeekday(date));
  return { from: toInstant(monday, '00:00'), to: toInstant(addDays(monday, 7), '00:00') };
}

/** Orden de preferencia puro (sin base de datos): menos carga, luego quien lleva más sin recibir, luego id. */
export function rankProfessionals(stats) {
  return [...stats].sort((a, b) =>
    a.load - b.load
    || (a.lastAssignedAt ?? 0) - (b.lastAssignedAt ?? 0)   // sin asignaciones previas (null → 0) va primero
    || a.professionalId - b.professionalId);
}

/**
 * Elige el turno (uno por profesional) para la hora pedida.
 * @param {Array} candidates turnos libres a esa hora, uno por profesional (resultado de getAvailability)
 */
export async function pickSlot(db, candidates, { date, preferredProfessionalId = null }) {
  if (candidates.length <= 1) return candidates[0];
  const settings = await getAssignmentSettings(db);
  if (settings.mode === 'PRIMER_LIBRE') return candidates[0];

  if (preferredProfessionalId && settings.keepSameProfessionalOnControl) {
    const same = candidates.find((c) => c.professionalId === preferredProfessionalId);
    if (same) return same;
  }

  const ids = candidates.map((c) => c.professionalId);
  const { from, to } = weekBounds(date);
  const { rows } = await db.query(
    `SELECT p.id AS "professionalId",
            (SELECT count(*) FROM appointments a
              WHERE a.professional_id = p.id AND a.start_at >= $2 AND a.start_at < $3
                AND a.status NOT IN ('CANCELADA','RECHAZADA','NO_ASISTIO'))
          + (SELECT count(*) FROM external_busy_slots e
              WHERE e.professional_id = p.id AND e.start_at >= $2 AND e.start_at < $3
                AND NOT EXISTS (SELECT 1 FROM appointments a2 WHERE a2.saludsystem_ref = e.source_ref)) AS load,
            (SELECT max(a3.created_at) FROM appointments a3 WHERE a3.professional_id = p.id) AS "lastAssignedAt"
       FROM professionals p WHERE p.id = ANY($1::int[])`,
    [ids, from, to],
  );
  const ranked = rankProfessionals(rows.map((r) => ({
    professionalId: r.professionalId, load: Number(r.load), lastAssignedAt: r.lastAssignedAt ? new Date(r.lastAssignedAt).getTime() : null,
  })));
  return candidates.find((c) => c.professionalId === ranked[0].professionalId);
}
