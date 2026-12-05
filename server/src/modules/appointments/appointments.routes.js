import { Router } from 'express';
import { z } from 'zod';
import { config } from '../../config.js';
import { asyncHandler, HttpError, parse } from '../../lib/errors.js';
import { requireAuth, requirePermission } from '../../middleware/auth.js';
import { audit } from '../audit/audit.service.js';
import { generatePatientLink } from '../patient-links/patient-links.service.js';
import { operationalSummary } from '../assistant/assistant.service.js';
import { log } from '../../lib/logger.js';
import { localDate } from '../../lib/time.js';
import { processQueue } from '../communications/queue.service.js';
import * as svc from './appointments.service.js';
import { createByStaff } from '../booking/booking.service.js';
import { appointmentRequestFields, dateStr, id as bodyId, queryId, timeStr } from './schemas.js';
import { Status } from './status.js';

// Panel administrativo: solicitudes y citas. Todas las rutas exigen sesión de personal + permiso.
const router = Router();
router.use(requireAuth);

const statusList = z
  .string()
  .transform((s) => s.split(',').filter(Boolean))
  .pipe(z.array(z.enum(Object.values(Status))))
  .optional();
const idParam = z.object({ id: queryId });
const channelParam = z.enum(['PORTAL', 'WHATSAPP', 'ADMISIONES']).optional();
const optionalNote = z.string().trim().max(300).optional().transform((v) => v || null);
const requiredText = (message, max = 200) => z.string().trim().min(3, message).max(max);

router.get('/dashboard', requirePermission('appointments:read'), asyncHandler(async (req, res) => {
  res.json(await svc.dashboard(req.accessContext));
}));

// Asistente de gestión: solo lectura. Señala y sugiere; nunca modifica solicitudes.
router.get('/assistant/summary', requirePermission('reports:read'), asyncHandler(async (req, res) => {
  res.json(await operationalSummary(req.accessContext.scope));
}));

router.get('/calendar', requirePermission('appointments:read'), asyncHandler(async (req, res) => {
  const filters = parse(z.object({
    from: z.string().datetime({ offset: true }).or(dateStr),
    to: z.string().datetime({ offset: true }).or(dateStr),
    specialtyId: queryId.optional(),
    professionalId: queryId.optional(),
    siteId: queryId.optional(),
    channel: channelParam,
    status: statusList,
  }), req.query);
  res.json(await svc.calendarEvents(filters, req.accessContext));
}));

const listFilters = {
  q: z.string().trim().max(60).optional(),
  status: statusList,
  specialtyId: queryId.optional(),
  professionalId: queryId.optional(),
  siteId: queryId.optional(),
  channel: channelParam,
  dateFrom: dateStr.optional(),
  dateTo: dateStr.optional(),
  sort: z.enum(['created', 'start']).default('created'),
};

router.get('/appointments', requirePermission('appointments:read'), asyncHandler(async (req, res) => {
  const filters = parse(z.object({
    ...listFilters,
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce.number().int().min(5).max(100).default(20),
  }), req.query);
  res.json(await svc.listAppointments(filters, req.accessContext));
}));

// Antes de «/:id». Exige ver las citas Y ver reportes; el alcance y los datos visibles son los del listado.
router.get('/appointments/export', requirePermission('appointments:read'), requirePermission('reports:read'), asyncHandler(async (req, res) => {
  const filters = parse(z.object(listFilters), req.query);
  const { csv, truncated } = await svc.exportAppointments(req, filters, req.accessContext);
  res.set({
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': `attachment; filename="citas-${localDate()}.csv"`,
    'Cache-Control': 'no-store',
    'X-Export-Truncated': String(truncated),
  }).send(csv);
}));

router.get('/appointments/:id', requirePermission('appointments:read'), asyncHandler(async (req, res) => {
  const { id } = parse(idParam, req.params);
  const detail = await svc.getAppointmentDetail(id, req.accessContext);
  // Se audita la consulta de datos personales del paciente.
  await audit(req, { action: 'VER_DETALLE', module: 'appointments', entity: 'appointment', entityId: detail.code });
  res.json(detail);
}));

// Un permiso por operación (RBAC). Los permisos heredados (appointments:manage) los concede por implicación.
const can = {
  create: requirePermission('appointments:create'),
  update: requirePermission('appointments:update'),
  confirm: requirePermission('appointments:confirm'),
  reschedule: requirePermission('appointments:reschedule'),
  cancel: requirePermission('appointments:cancel'),
  noticeManual: requirePermission('communications:manual_notice'),
};

// Cita creada por el personal para un paciente que llamó o escribió (canal ADMISIONES).
router.post('/appointments', can.create, asyncHandler(async (req, res) => {
  const input = parse(z.object({
    ...appointmentRequestFields,
    dataConsent: z.literal(true, {
      error: 'Confirme que el paciente autorizó el tratamiento de sus datos',
    }),
    confirmNow: z.boolean().default(true),
    note: optionalNote,
  }), req.body);
  res.status(201).json(await createByStaff(req, { ...input, consentVersion: config.consentVersion }));
}));

router.post('/appointments/:id/take', can.update, asyncHandler(async (req, res) => {
  const { id } = parse(idParam, req.params);
  const { note } = parse(z.object({ note: optionalNote }), req.body ?? {});
  res.json(await svc.takeAppointment(req, id, { note }));
}));

// Aprobar la solicitud: a partir de aquí es una cita confirmada.
router.post('/appointments/:id/confirm', can.confirm, asyncHandler(async (req, res) => {
  const { id } = parse(idParam, req.params);
  const { note, contactConfirmed } = parse(z.object({ note: optionalNote, contactConfirmed: z.boolean().optional() }), req.body ?? {});
  const detail = await svc.confirmAppointment(req, id, { note, contactConfirmed });
  // Sin procesador permanente (p. ej. Vercel) el aviso se envía en esta misma petición; lo que falle queda en la cola.
  if (config.comms.sendOnWebhook) await processQueue().catch((err) => log.error('aviso_inmediato_fallido', { error: err }));
  res.json(detail);
}));

router.post('/appointments/:id/request-info', can.update, asyncHandler(async (req, res) => {
  const { id } = parse(idParam, req.params);
  const { message } = parse(z.object({
    message: requiredText('Escriba qué información necesita del paciente', 300),
  }), req.body);
  res.json(await svc.requestInfo(req, id, { message }));
}));

router.post('/appointments/:id/reject', can.update, asyncHandler(async (req, res) => {
  const { id } = parse(idParam, req.params);
  const { reason } = parse(z.object({ reason: requiredText('Indique el motivo del rechazo') }), req.body);
  res.json(await svc.rejectAppointment(req, id, { reason }));
}));

router.post('/appointments/:id/reschedule', can.reschedule, asyncHandler(async (req, res) => {
  const { id } = parse(idParam, req.params);
  const body = parse(z.object({
    professionalId: bodyId.nullable().optional(),
    siteId: bodyId.nullable().optional(),
    date: dateStr,
    time: timeStr,
    note: optionalNote,
    // true = el nuevo horario ya se acordó con el paciente: reprograma y confirma (con validación).
    confirm: z.boolean().default(false),
  }), req.body);
  const { confirm, ...rest } = body;
  // Reprogramar y confirmar a la vez exige ambos permisos: reprogramar no autoriza a confirmar.
  if (confirm && !req.user.permissions.includes('appointments:confirm')) {
    await audit(req, { action: 'ACCESO_DENEGADO', module: 'auth', result: 'DENEGADO', detail: { permission: 'appointments:confirm', method: req.method, path: req.originalUrl } });
    throw new HttpError(403, 'No tiene permisos para esta acción');
  }
  res.json(await (confirm ? svc.rescheduleAndConfirm(req, id, rest) : svc.rescheduleAppointment(req, id, rest)));
}));

router.post('/appointments/:id/cancel', can.cancel, asyncHandler(async (req, res) => {
  const { id } = parse(idParam, req.params);
  const { reason } = parse(z.object({ reason: requiredText('Indique el motivo de la cancelación') }), req.body);
  res.json(await svc.cancelAppointment(req, id, { reason }));
}));

router.post('/appointments/:id/attend', requirePermission('appointments:attend'), asyncHandler(async (req, res) => {
  const { id } = parse(idParam, req.params);
  const { note } = parse(z.object({ note: optionalNote }), req.body ?? {});
  res.json(await svc.markAttended(req, id, { note }));
}));

router.post('/appointments/:id/no-show', requirePermission('appointments:mark_absent'), asyncHandler(async (req, res) => {
  const { id } = parse(idParam, req.params);
  const { note } = parse(z.object({ note: optionalNote }), req.body ?? {});
  res.json(await svc.markNoShow(req, id, { note }));
}));

// Observación administrativa: queda en el historial con autor y fecha.
router.post('/appointments/:id/notes', can.update, asyncHandler(async (req, res) => {
  const { id } = parse(idParam, req.params);
  const { note } = parse(z.object({ note: requiredText('Escriba la observación', 300) }), req.body);
  res.json(await svc.addObservation(req, id, { note }));
}));

// Constancia manual de que el funcionario avisó del cambio de horario (no confirma la entrega del mensaje ni cambia el estado).
router.post('/appointments/:id/manual-notice', can.noticeManual, asyncHandler(async (req, res) => {
  const { id } = parse(idParam, req.params);
  res.json(await svc.registerManualNotice(req, id));
}));

// Genera el enlace privado para que el paciente gestione su cita (revoca el anterior).
router.post('/appointments/:id/patient-link', can.update, asyncHandler(async (req, res) => {
  const { id } = parse(idParam, req.params);
  res.json(await generatePatientLink(req, id));
}));

router.post('/appointments/:id/register-saludsystem12', can.update, asyncHandler(async (req, res) => {
  const { id } = parse(idParam, req.params);
  const body = parse(z.object({
    externalRef: z.string().trim().max(50).optional().transform((v) => v || null),
    note: optionalNote,
  }), req.body ?? {});
  res.json(await svc.registerInSaludSystem12(req, id, body));
}));

export default router;
