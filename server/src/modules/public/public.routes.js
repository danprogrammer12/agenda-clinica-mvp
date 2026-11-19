import { Router } from 'express';
import { z } from 'zod';
import { config } from '../../config.js';
import { asyncHandler, HttpError, parse } from '../../lib/errors.js';
import { limiter } from '../../lib/rate-limit.js';
import { captchaPublicConfig, requireCaptcha } from '../security/captcha.js';
import { lookupPublic } from '../appointments/appointments.service.js';
import { IDEMPOTENCY_KEY, requestFromPortal } from '../booking/booking.service.js';
import { appointmentRequestFields, dateStr, documentNumber, documentType, id, phone, timeStr } from '../appointments/schemas.js';
import { notificationChannelStatus } from '../integrations/notifications.service.js';
import { cancelByLink, rescheduleByLink, viewByLink } from '../patient-links/patient-links.service.js';
import { checkVerification, startVerification, verificationStatus } from '../verification/verification.service.js';

// Portal del paciente: sin sesión. Solo puede enviar una solicitud y consultar la suya.
const router = Router();

// Límites por IP persistidos en la BD (compartidos entre instancias): ver lib/rate-limit.js.
const DAY = 24 * 60 * 60 * 1000;
const limits = {
  otpSend: limiter('portal-otp-envio', { limit: 6 }),
  otpCheck: limiter('portal-otp-validar', { limit: 20 }),
  request: limiter('portal-solicitud', { limit: 10 }),
  requestDay: limiter('portal-solicitud-dia', { limit: 30, windowMs: DAY }),
  lookup: limiter('portal-consulta', { limit: 20 }),
  manage: limiter('portal-enlace', { limit: 30 }),
};

// Campo trampa: invisible para las personas (no se muestra ni se anuncia); los programas que llenan
// todos los campos lo completan y la petición se rechaza.
const honeypot = { website: z.string().max(0, 'Datos inválidos').optional() };

const requestSchema = z.object({
  ...appointmentRequestFields,
  // En el portal la autorización de contacto es obligatoria: sirve únicamente para avisar al paciente de cambios en ESTA solicitud
  // (reprogramación, cancelación). No se confía en el formulario: el servidor la exige.
  contactConsent: z.literal(true, { error: 'Debe autorizar el contacto para que la Clínica pueda avisarle de cambios en su solicitud' }),
  ...honeypot,
  // Comprobante de la verificación del teléfono (OTP). Sin él la solicitud queda SIN_VERIFICAR.
  verificationToken: z.string().regex(/^[A-Za-z0-9_-]{43}$/, 'Verificación inválida').optional(),
});

// Datos no sensibles que el portal necesita para presentarse correctamente.
router.get('/config', (_req, res) => {
  res.json({
    demoMode: config.demoMode,
    consentVersion: config.consentVersion,
    bookingWindowDays: config.bookingWindowDays,
    patientChangeMinHours: config.patientChangeMinHours,
    notificationsConfigured: notificationChannelStatus().configured,
    verification: verificationStatus(),
    captcha: captchaPublicConfig(),
  });
});

// Verificación del teléfono con código de un solo uso. Topes por IP aquí y por documento/teléfono en la BD.
router.post('/verifications', limits.otpSend, requireCaptcha, asyncHandler(async (req, res) => {
  const input = parse(z.object({
    documentType, documentNumber, phone, channel: z.enum(['WHATSAPP', 'SMS']), ...honeypot,
  }), req.body);
  res.status(201).json(await startVerification(req, input));
}));

router.post('/verifications/check', limits.otpCheck, asyncHandler(async (req, res) => {
  const input = parse(z.object({
    verificationId: z.string().regex(/^[A-Za-z0-9_-]{22}$/, 'Verificación inválida'),
    code: z.string().trim().regex(/^\d{6}$/, 'El código tiene 6 dígitos'),
  }), req.body);
  res.json(await checkVerification(req, input));
}));

// Además del límite corto, un tope diario por IP frena el envío automatizado sostenido.
router.post('/requests', limits.request, limits.requestDay, requireCaptcha, asyncHandler(async (req, res) => {
  const { website: _w, ...input } = parse(requestSchema, req.body);
  // Idempotencia opcional (cabecera Idempotency-Key): un reintento de red devuelve la misma solicitud.
  const key = req.get('idempotency-key');
  if (key && !IDEMPOTENCY_KEY.test(key)) throw new HttpError(400, 'Idempotency-Key inválida');
  const result = await requestFromPortal(req, { ...input, consentVersion: config.consentVersion }, { idempotencyKey: key });
  res.status(201).json(result);
}));

const lookupSchema = z.object({
  code: z.string().trim().toUpperCase().regex(/^SOL-\d{6}$/, 'Código con formato SOL-000000'),
  documentNumber,
});

router.post('/requests/lookup', limits.lookup, asyncHandler(async (req, res) => {
  res.json(await lookupPublic(req, parse(lookupSchema, req.body)));
}));

// Enlace privado de gestión (/cita/<token>): cada petición exige token + documento del paciente.
const manageLimiter = limits.manage;
const manageAuth = {
  token: z.string().regex(/^[A-Za-z0-9_-]{43}$/, 'Enlace inválido'),
  documentNumber,
};

router.post('/manage/view', manageLimiter, asyncHandler(async (req, res) => {
  res.json(await viewByLink(req, parse(z.object(manageAuth), req.body)));
}));

router.post('/manage/cancel', manageLimiter, asyncHandler(async (req, res) => {
  const input = parse(z.object({
    ...manageAuth,
    reason: z.string().trim().min(3, 'Cuéntenos brevemente el motivo').max(150),
  }), req.body);
  res.json(await cancelByLink(req, input));
}));

router.post('/manage/reschedule', manageLimiter, asyncHandler(async (req, res) => {
  const input = parse(z.object({
    ...manageAuth,
    professionalId: id.nullable().optional(),
    siteId: id.nullable().optional(),
    date: dateStr,
    time: timeStr,
  }), req.body);
  res.json(await rescheduleByLink(req, input));
}));

export default router;
