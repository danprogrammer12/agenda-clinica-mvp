import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler, parse } from '../../lib/errors.js';
import { toInstant } from '../../lib/time.js';
import { requireAuth, requirePermission } from '../../middleware/auth.js';
import { dateStr, email, id, queryId, timeStr } from '../appointments/schemas.js';
import * as svc from './catalog-admin.service.js';

// Administración de catálogo y disponibilidad (/api/staff/catalog).
//   catalog:manage       → servicios, sedes y profesionales
//   availability:manage  → horarios semanales, horario de sedes, bloqueos, festivos, ausencias
const router = Router();
router.use(requireAuth);

// Lectura: quien ve el catálogo, las agendas o los profesionales. Escritura: un permiso por área.
const read = requirePermission('catalog:read', 'schedules:read', 'professionals:read');
const catalog = requirePermission('catalog:manage');
const professionals = requirePermission('professionals:manage');
const availability = requirePermission('schedules:manage');

const idParam = z.object({ id: queryId });
const text = (max) => z.string().trim().max(max);
const optionalText = (max) => text(max).nullable().optional().transform((v) => (v === '' ? null : v));
const name = (max = 120) => text(max).min(3, 'El nombre debe tener al menos 3 caracteres');
const minutes = z.number().int().min(5).max(240);
const weekday = z.number().int().min(1).max(7);

// ---- Servicios ----
const serviceFields = {
  name: name(100),
  description: optionalText(500),
  slotMinutes: minutes,
  intervalMinutes: minutes.nullable().optional(),
  requiresReason: z.boolean().optional(),
  active: z.boolean().optional(),
};
router.get('/services', requirePermission('catalog:read'), asyncHandler(async (req, res) => res.json(await svc.listServices(req))));
router.post('/services', catalog, asyncHandler(async (req, res) => {
  res.status(201).json(await svc.createService(req, parse(z.object(serviceFields), req.body)));
}));
router.patch('/services/:id', catalog, asyncHandler(async (req, res) => {
  const { id: serviceId } = parse(idParam, req.params);
  res.json(await svc.updateService(req, serviceId, parse(z.object(serviceFields).partial(), req.body)));
}));

// ---- Sedes ----
const siteFields = {
  name: name(),
  address: optionalText(200),
  city: optionalText(80),
  phone: optionalText(30),
  email: email.nullable().optional().or(z.literal('').transform(() => null)),
  active: z.boolean().optional(),
};
router.get('/sites', read, asyncHandler(async (req, res) => res.json(await svc.listSites(req))));
router.post('/sites', catalog, asyncHandler(async (req, res) => {
  res.status(201).json(await svc.createSite(req, parse(z.object(siteFields), req.body)));
}));
router.patch('/sites/:id', catalog, asyncHandler(async (req, res) => {
  const { id: siteId } = parse(idParam, req.params);
  res.json(await svc.updateSite(req, siteId, parse(z.object(siteFields).partial(), req.body)));
}));
router.put('/sites/:id/hours', availability, asyncHandler(async (req, res) => {
  const { id: siteId } = parse(idParam, req.params);
  const { hours } = parse(z.object({
    hours: z.array(z.object({ weekday, open: timeStr, close: timeStr })).max(28),
  }), req.body);
  res.json(await svc.setSiteHours(req, siteId, hours));
}));

// ---- Profesionales ----
const professionalFields = {
  fullName: name(),
  active: z.boolean().optional(),
  serviceIds: z.array(id).max(100).optional(),
  siteIds: z.array(id).max(100).optional(),
};
router.get('/professionals', read, asyncHandler(async (req, res) => res.json(await svc.listProfessionals(req))));
router.post('/professionals', professionals, asyncHandler(async (req, res) => {
  res.status(201).json(await svc.createProfessional(req, parse(z.object(professionalFields), req.body)));
}));
router.patch('/professionals/:id', professionals, asyncHandler(async (req, res) => {
  const { id: professionalId } = parse(idParam, req.params);
  res.json(await svc.updateProfessional(req, professionalId, parse(z.object(professionalFields).partial(), req.body)));
}));

// ---- Horarios semanales ----
router.post('/professionals/:id/schedules', availability, asyncHandler(async (req, res) => {
  const { id: professionalId } = parse(idParam, req.params);
  const body = parse(z.object({ siteId: id, weekday, start: timeStr, end: timeStr }), req.body);
  res.status(201).json(await svc.addSchedule(req, professionalId, body));
}));
router.delete('/schedules/:id', availability, asyncHandler(async (req, res) => {
  res.json(await svc.removeSchedule(req, parse(idParam, req.params).id));
}));

// ---- Bloqueos, festivos, ausencias y aperturas extraordinarias ----
router.get('/exceptions', read, asyncHandler(async (req, res) => {
  const { from, to } = parse(z.object({ from: dateStr, to: dateStr }), req.query);
  res.json(await svc.listExceptions(req, { from: toInstant(from, '00:00'), to: toInstant(to, '23:59') }));
}));
router.post('/exceptions', availability, asyncHandler(async (req, res) => {
  const body = parse(z.object({
    kind: z.enum(['FESTIVO', 'NO_LABORABLE', 'BLOQUEO', 'AUSENCIA', 'APERTURA_EXTRA']),
    siteId: id.nullable().optional(),
    professionalId: id.nullable().optional(),
    // Fecha y hora locales (America/Bogota). Sin horas = día(s) completo(s).
    dateFrom: dateStr,
    dateTo: dateStr,
    timeFrom: timeStr.optional(),
    timeTo: timeStr.optional(),
    reason: optionalText(200),
  }), req.body);
  const { dateFrom, dateTo, timeFrom, timeTo, ...rest } = body;
  const startAt = toInstant(dateFrom, timeFrom ?? '00:00');
  const endAt = timeTo ? toInstant(dateTo, timeTo) : new Date(toInstant(dateTo, '00:00').getTime() + 24 * 3600_000);
  res.status(201).json(await svc.createException(req, { ...rest, startAt, endAt }));
}));
router.post('/exceptions/holidays', availability, asyncHandler(async (req, res) => {
  const { kind, siteId, items } = parse(z.object({
    kind: z.enum(['FESTIVO', 'NO_LABORABLE']).default('FESTIVO'),
    siteId: id.nullable().optional(),
    items: z.array(z.object({ date: dateStr, reason: optionalText(200) })).min(1, 'Indique al menos una fecha').max(60, 'Máximo 60 fechas por vez'),
  }), req.body);
  const days = [...new Map(items.map((i) => [i.date, i])).values()].map((i) => ({
    ...i, startAt: toInstant(i.date, '00:00'), endAt: new Date(toInstant(i.date, '00:00').getTime() + 24 * 3600_000),
  }));
  res.status(201).json(await svc.createHolidays(req, { kind, siteId, days }));
}));
router.delete('/exceptions/:id', availability, asyncHandler(async (req, res) => {
  res.json(await svc.removeException(req, parse(idParam, req.params).id));
}));

export default router;
