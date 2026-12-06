import { minutesToTime, overlaps, toInstant } from '../../lib/time.js';

/**
 * Cálculo puro de turnos libres para una fecha (sin acceso a la base de datos).
 *
 * @param {object}   p
 * @param {string}   p.date         Fecha local YYYY-MM-DD.
 * @param {Array}    p.windows      Ventanas de atención: { professionalId, professionalName, siteId, siteName,
 *                                  startMin, endMin } (minutos desde las 00:00 locales).
 *                                  Con `fixed`, la ventana ES un turno real: se ofrece tal cual, sin duración ni intervalo.
 * @param {Array}    p.closures     Cierres: { siteId|null, professionalId|null, startAt, endAt }.
 *                                  null en un campo = aplica a todos.
 * @param {Array}    p.taken        Citas activas: { professionalId, startAt, endAt }.
 * @param {number}   p.durationMin  Duración de la cita.
 * @param {number}   [p.stepMin]    Intervalo entre inicios de turno (por defecto, la duración).
 * @param {number}   [p.now]        Instante actual en ms (los turnos pasados no se ofrecen).
 */
export function buildSlots({ date, windows, closures = [], taken = [], durationMin, stepMin, now = Date.now() }) {
  const step = stepMin || durationMin;
  const dayStart = toInstant(date, '00:00').getTime();
  const seen = new Set();
  const slots = [];

  for (const w of windows) {
    const length = w.fixed ? w.endMin - w.startMin : durationMin;
    for (let m = w.startMin; m + length <= w.endMin; m += w.fixed ? Infinity : step) {
      const start = dayStart + m * 60_000;
      const end = start + length * 60_000;
      if (start <= now) continue;

      const key = `${w.professionalId}|${start}`;
      if (seen.has(key)) continue; // ventanas solapadas (horario semanal + apertura extra)

      const closed = closures.some((c) =>
        (c.siteId == null || c.siteId === w.siteId)
        && (c.professionalId == null || c.professionalId === w.professionalId)
        && overlaps(start, end, new Date(c.startAt), new Date(c.endAt)));
      if (closed) continue;

      const busy = taken.some((t) =>
        t.professionalId === w.professionalId && overlaps(start, end, new Date(t.startAt), new Date(t.endAt)));
      if (busy) continue;

      seen.add(key);
      slots.push({
        time: minutesToTime(m),
        startAt: new Date(start).toISOString(),
        endAt: new Date(end).toISOString(),
        professionalId: w.professionalId,
        professionalName: w.professionalName,
        siteId: w.siteId,
        siteName: w.siteName,
        ...(w.fixed && { source: 'SALUDSYSTEM12' }),
      });
    }
  }
  return slots.sort((a, b) => a.time.localeCompare(b.time) || a.professionalName.localeCompare(b.professionalName));
}

/** ¿El bloque [startMin, endMin) se cruza con alguno de los bloques existentes? */
export function overlapsAny(startMin, endMin, blocks) {
  return blocks.some((b) => overlaps(startMin, endMin, b.startMin, b.endMin));
}
