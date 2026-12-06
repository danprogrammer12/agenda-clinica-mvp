import { Router } from 'express';
import { z } from 'zod';
import { query } from '../../db/pool.js';
import { asyncHandler, parse } from '../../lib/errors.js';
import { config } from '../../config.js';
import { addDays, localDate } from '../../lib/time.js';
import { dateStr, queryId } from '../appointments/schemas.js';
import { assertBookableDate, getAvailability, getPublicMinDate } from './availability.service.js';

// Catálogo público: servicios, sedes, profesionales y disponibilidad. Solo registros habilitados
// y sin datos personales. Lo que no esté configurado en el panel administrativo no aparece.
const router = Router();

/**
 * Servicios habilitados. Con `?bookable=true` solo los que tienen al menos un profesional y una
 * sede activos con horario configurado (los que el paciente realmente puede solicitar).
 */
const listServices = asyncHandler(async (req, res) => {
  const { bookable } = parse(z.object({ bookable: z.enum(['true', 'false']).optional() }), req.query);
  const { rows } = await query(
    `SELECT sp.id, sp.name, sp.description, sp.slot_minutes AS "slotMinutes", sp.requires_reason AS "requiresReason",
            EXISTS (
              SELECT 1 FROM professional_services ps
                JOIN professionals p ON p.id = ps.professional_id AND p.active
                JOIN schedules s ON s.professional_id = p.id
                JOIN sites si ON si.id = s.site_id AND si.active
               WHERE ps.specialty_id = sp.id) AS bookable
       FROM specialties sp WHERE sp.active ORDER BY sp.name`,
  );
  res.json(bookable === 'true' ? rows.filter((r) => r.bookable) : rows);
});
router.get('/services', listServices);
router.get('/specialties', listServices); // nombre anterior, se conserva por compatibilidad

/** Sedes habilitadas con su horario de atención. `?specialtyId=` limita a las que prestan el servicio. */
router.get('/sites', asyncHandler(async (req, res) => {
  const { specialtyId } = parse(z.object({ specialtyId: queryId.optional() }), req.query);
  const { rows } = await query(
    `SELECT si.id, si.name, si.address, si.city, si.phone, si.email,
            COALESCE((SELECT json_agg(json_build_object('weekday', h.weekday, 'open', to_char(h.open_time, 'HH24:MI'),
                                                        'close', to_char(h.close_time, 'HH24:MI'))
                               ORDER BY h.weekday, h.open_time)
                        FROM site_hours h WHERE h.site_id = si.id), '[]') AS hours
       FROM sites si
      WHERE si.active
        AND ($1::int IS NULL OR EXISTS (
              SELECT 1 FROM schedules s
                JOIN professionals p ON p.id = s.professional_id AND p.active
                JOIN professional_services ps ON ps.professional_id = p.id AND ps.specialty_id = $1
               WHERE s.site_id = si.id))
      ORDER BY si.name`,
    [specialtyId ?? null],
  );
  res.json(rows);
}));

/** Profesionales habilitados, con los servicios y sedes que tienen asociados. */
router.get('/professionals', asyncHandler(async (req, res) => {
  const f = parse(z.object({ specialtyId: queryId.optional(), siteId: queryId.optional() }), req.query);
  const { rows } = await query(
    `SELECT p.id, p.full_name AS "fullName",
            COALESCE((SELECT array_agg(ps.specialty_id ORDER BY ps.specialty_id)
                        FROM professional_services ps WHERE ps.professional_id = p.id), '{}') AS "serviceIds",
            COALESCE((SELECT array_agg(pt.site_id ORDER BY pt.site_id)
                        FROM professional_sites pt WHERE pt.professional_id = p.id), '{}') AS "siteIds"
       FROM professionals p
      WHERE p.active
        AND ($1::int IS NULL OR EXISTS (
              SELECT 1 FROM professional_services ps WHERE ps.professional_id = p.id AND ps.specialty_id = $1))
        AND ($2::int IS NULL OR EXISTS (
              SELECT 1 FROM schedules s WHERE s.professional_id = p.id AND s.site_id = $2))
      ORDER BY p.full_name`,
    [f.specialtyId ?? null, f.siteId ?? null],
  );
  res.json(rows);
}));

const availabilitySchema = z.object({
  specialtyId: queryId,
  siteId: queryId.optional(),
  professionalId: queryId.optional(),
  date: dateStr,
});

router.get('/availability', asyncHandler(async (req, res) => {
  const params = parse(availabilitySchema, req.query);
  assertBookableDate(params.date);
  const min = await getPublicMinDate();
  res.json(min && params.date < min ? [] : await getAvailability(params));
}));

/** Próximos días con horas libres (hasta 5), para no obligar al paciente a probar fecha por fecha. */
router.get('/next-availability', asyncHandler(async (req, res) => {
  const { from, ...params } = parse(availabilitySchema.omit({ date: true }).extend({ from: dateStr.optional() }), req.query);
  let date = from ?? localDate();
  assertBookableDate(date);
  const min = await getPublicMinDate();
  if (min && date < min) date = min; // no se ofrece nada antes de la fecha mínima
  const last = addDays(localDate(), config.bookingWindowDays);
  const days = [];
  // Tope por petición: acota las consultas; «nextFrom» permite seguir.
  for (let i = 0; i < 31 && days.length < 5 && date <= last; i++, date = addDays(date, 1)) {
    const slots = await getAvailability({ ...params, date });
    if (slots.length) days.push({ date, slots });
  }
  res.json({ days, nextFrom: date <= last ? date : null });
}));

export default router;
