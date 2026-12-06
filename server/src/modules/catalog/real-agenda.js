// Turnos reales de SaludSystem12 (dbo.medicoshora_variable): ajuste, recepción y ventanas ofrecibles.
// Reglas completas en docs/DECISIONES.md (D36).
import { withTransaction } from '../../db/pool.js';
import { timeToMinutes } from '../../lib/time.js';

export const AGENDA_DEFAULTS = Object.freeze({ enabled: true, maxAgeHours: 72 });
const MAX_TURN_MINUTES = 240; // una hora final mal escrita no debe crear un «turno» de medio día
const WEEKDAYS = ['LUNES', 'MARTES', 'MIERCOLES', 'JUEVES', 'VIERNES', 'SABADO', 'DOMINGO'];
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

export async function getAgendaSettings(db) {
  const { rows } = await db.query("SELECT value FROM settings WHERE key = 'saludsystem_agenda'");
  const v = rows[0]?.value ?? {};
  return {
    enabled: v.enabled !== false,
    maxAgeHours: Math.min(Math.max(Math.trunc(Number(v.maxAgeHours)) || AGENDA_DEFAULTS.maxAgeHours, 1), 720),
  };
}

/** Descarta filas con código, día u hora inválidos y las repetidas. Puro. */
export function normalizeTurnos(turnos) {
  const out = new Map();
  for (const t of turnos) {
    const code = String(t?.codigo ?? '').trim();
    const day = String(t?.dia ?? '').trim().toUpperCase().normalize('NFD').replace(/\p{M}/gu, '');
    const weekday = WEEKDAYS.indexOf(day) + 1;
    const start = String(t?.inicio ?? '').trim();
    const end = String(t?.fin ?? '').trim();
    if (!code || !weekday || !TIME.test(start) || !TIME.test(end)) continue;
    const minutes = timeToMinutes(end) - timeToMinutes(start);
    if (minutes <= 0 || minutes > MAX_TURN_MINUTES) continue;
    out.set(`${code}|${weekday}|${start}|${end}`, { code, weekday, start, end });
  }
  return [...out.values()];
}

/**
 * Reemplaza los turnos de los profesionales que llegan con al menos un turno válido. Los demás conservan los anteriores
 * (que envejecen y dejan de usarse): una lista vacía, un fallo o filas mal escritas nunca borran.
 */
export async function replaceAgenda(turnos) {
  const valid = normalizeTurnos(turnos);
  if (!valid.length) return { received: turnos.length, saved: 0 };
  return withTransaction(async (db) => {
    await db.query("SELECT pg_advisory_xact_lock(hashtext('external_agenda_slots'))"); // dos envíos a la vez van en fila
    const { rows: codes } = await db.query('SELECT professional_id, code FROM professional_external_codes WHERE active');
    const professionalOf = new Map(codes.map((c) => [c.code, c.professional_id]));
    const known = valid.filter((t) => professionalOf.has(t.code));
    if (!known.length) return { received: turnos.length, saved: 0 };
    const professionals = [...new Set(known.map((t) => professionalOf.get(t.code)))];
    await db.query(
      `DELETE FROM external_agenda_slots WHERE code IN
         (SELECT code FROM professional_external_codes WHERE professional_id = ANY($1::int[]))`, [professionals]);
    // Una sola sentencia: son miles de filas.
    await db.query(
      `INSERT INTO external_agenda_slots (code, weekday, start_time, end_time)
       SELECT * FROM unnest($1::text[], $2::smallint[], $3::time[], $4::time[])`,
      [known.map((t) => t.code), known.map((t) => t.weekday), known.map((t) => t.start), known.map((t) => t.end)]);
    return { received: turnos.length, saved: known.length };
  });
}

/**
 * Sede de un turno (SaludSystem12 no la informa). Con horario semanal ese día: la del bloque que contiene la hora de inicio,
 * o la única sede de ese día. Sin horario ese día: la única sede del profesional. Si hay duda, null (no se ofrece).
 */
export function siteForTurn({ startMin, weekday, schedules, siteIds }) {
  const today = schedules.filter((s) => s.weekday === weekday);
  const containing = today.find((s) => s.startMin <= startMin && startMin < s.endMin);
  if (containing) return containing.siteId;
  const candidates = [...new Set(today.length ? today.map((s) => s.siteId) : [...siteIds, ...schedules.map((s) => s.siteId)])];
  return candidates.length === 1 ? candidates[0] : null;
}

/** ¿El turno cabe COMPLETO en el horario de atención de la sede? Una sede sin horario no restringe. No se recorta. */
export function withinSiteHours({ siteId, startMin, endMin }, hours, weekday) {
  const ofSite = hours.filter((h) => h.site_id === siteId);
  return !ofSite.length || ofSite.some((h) => h.weekday === weekday
    && timeToMinutes(h.open_time) <= startMin && endMin <= timeToMinutes(h.close_time));
}

/**
 * Profesionales que hoy se rigen por turnos reales (`professionalIds`) y sus ventanas fijas para el día de la semana.
 * Un profesional se rige por ellos si el ajuste está encendido y tiene turnos recientes en alguna agenda activa.
 */
export async function loadRealAgenda(db, { specialtyId, siteId, professionalId, weekday }) {
  const none = { professionalIds: new Set(), windows: [] };
  const settings = await getAgendaSettings(db);
  if (!settings.enabled) return none;

  // 1) Quién se rige por turnos reales (cualquier día); 2) sus turnos de ese día.
  const from = `FROM external_agenda_slots x
       JOIN professional_external_codes c ON c.code = x.code AND c.active
       JOIN professionals p ON p.id = c.professional_id AND p.active
       JOIN professional_services ps ON ps.professional_id = p.id AND ps.specialty_id = $1
      WHERE x.synced_at > now() - make_interval(hours => $2) AND ($3::int IS NULL OR p.id = $3)`;
  const params = [specialtyId, settings.maxAgeHours, professionalId];
  const owners = await db.query(`SELECT DISTINCT p.id AS professional_id ${from}`, params);
  if (!owners.rows.length) return none;
  const ids = owners.rows.map((r) => r.professional_id);

  // Dos agendas con la misma hora de inicio: gana la principal y luego el turno más largo.
  const { rows } = await db.query(
    `SELECT p.id AS professional_id, p.full_name, x.start_time, x.end_time ${from} AND x.weekday = $4
      ORDER BY c.is_primary DESC, x.end_time DESC, c.code`, [...params, weekday]);

  const schedules = await db.query(
    `SELECT s.professional_id, s.site_id, s.weekday, s.start_time, s.end_time
       FROM schedules s JOIN sites si ON si.id = s.site_id AND si.active WHERE s.professional_id = ANY($1::int[])`, [ids]);
  const assigned = await db.query(
    `SELECT ps.professional_id, ps.site_id FROM professional_sites ps JOIN sites si ON si.id = ps.site_id AND si.active
      WHERE ps.professional_id = ANY($1::int[])`, [ids]);
  const sites = await db.query('SELECT id, name FROM sites WHERE active');
  const hours = await db.query('SELECT site_id, weekday, open_time, close_time FROM site_hours');
  const siteName = new Map(sites.rows.map((s) => [s.id, s.name]));

  const windows = [];
  for (const r of rows) {
    const startMin = timeToMinutes(r.start_time);
    const endMin = timeToMinutes(r.end_time);
    const turnSite = siteForTurn({
      startMin, weekday,
      schedules: schedules.rows.filter((s) => s.professional_id === r.professional_id)
        .map((s) => ({ siteId: s.site_id, weekday: s.weekday, startMin: timeToMinutes(s.start_time), endMin: timeToMinutes(s.end_time) })),
      siteIds: assigned.rows.filter((s) => s.professional_id === r.professional_id).map((s) => s.site_id),
    });
    if (turnSite == null || (siteId != null && turnSite !== siteId)) continue;
    if (!withinSiteHours({ siteId: turnSite, startMin, endMin }, hours.rows, weekday)) continue;
    windows.push({
      professionalId: r.professional_id, professionalName: r.full_name, siteId: turnSite, siteName: siteName.get(turnSite),
      startMin, endMin, fixed: true,
    });
  }
  return { professionalIds: new Set(ids), windows };
}
