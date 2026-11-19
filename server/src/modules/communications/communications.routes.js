import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { config } from '../../config.js';
import { query, withTransaction } from '../../db/pool.js';
import { asyncHandler, badRequest, conflict, HttpError, notFound, parse } from '../../lib/errors.js';
import { requireAuth, requirePermission } from '../../middleware/auth.js';
import { audit } from '../audit/audit.service.js';
import { IDEMPOTENCY_KEY } from '../booking/booking.service.js';
import { dateStr, queryId } from '../appointments/schemas.js';
import { CHANNELS, channelConfigured } from './providers.js';
import { enqueueManual } from './queue.service.js';
import { getSettings, updateSettings } from './settings.service.js';
import { usedVariables } from './templates.js';
import { communicationScopeCondition, scopeCondition } from '../security/scope.js';

/**
 * Centro de comunicaciones (panel): historial, envío manual con plantillas, reintentos, plantillas y ajustes.
 * Los mensajes manuales siguen las MISMAS reglas que los automáticos (autorización de contacto, bajas, canal configurado,
 * plantilla activa): si no se pueden enviar, se rechazan con el motivo y no se guarda nada.
 */
const router = Router();
router.use(requireAuth);

const read = requirePermission('communications:read');
const send = requirePermission('communications:send');
const manage = requirePermission('communications:manage');
const manageSettings = requirePermission('communications:manage', 'settings:manage');

const STATUSES = ['PENDIENTE', 'PROCESANDO', 'REINTENTO', 'ENVIADO', 'ENTREGADO', 'FALLIDO', 'OMITIDO', 'SIN_CANAL'];
const channelEnum = z.enum(CHANNELS);

/** El destinatario es un dato personal: en el listado se enmascara; el detalle (auditado) lo muestra completo. */
export function maskRecipient(value) {
  if (!value) return value;
  if (value.includes('@')) {
    const [user, domain] = value.split('@');
    return `${user[0]}•••@${domain}`;
  }
  return `${value.slice(0, 3)} ••• ••• ${value.slice(-4)}`;
}

// ---------------------------------------------------------------- historial

router.get('/', read, asyncHandler(async (req, res) => {
  const f = parse(z.object({
    channel: channelEnum.optional(),
    status: z.string().transform((s) => s.split(',').filter(Boolean)).pipe(z.array(z.enum(STATUSES))).optional(),
    kind: z.enum(['AUTOMATICA', 'RECORDATORIO', 'MANUAL']).optional(),
    patientId: queryId.optional(),
    appointmentId: queryId.optional(),
    q: z.string().trim().max(60).optional(),
    dateFrom: dateStr.optional(),
    dateTo: dateStr.optional(),
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce.number().int().min(5).max(100).default(25),
  }), req.query);

  const where = [];
  const params = [];
  const add = (sql, value) => { params.push(value); where.push(sql.replace('?', `$${params.length}`)); };
  if (f.channel) add('c.channel = ?', f.channel);
  if (f.status?.length) add('c.status = ANY(?::text[])', f.status);
  if (f.kind) add('c.kind = ?', f.kind);
  if (f.patientId) add('c.patient_id = ?', f.patientId);
  if (f.appointmentId) add('c.appointment_id = ?', f.appointmentId);
  if (f.dateFrom) add("c.created_at >= (?::date::timestamp AT TIME ZONE 'America/Bogota')", f.dateFrom);
  if (f.dateTo) add("c.created_at < ((?::date + 1)::timestamp AT TIME ZONE 'America/Bogota')", f.dateTo);
  if (f.q) {
    params.push(`%${f.q}%`);
    where.push(`(a.code ILIKE $${params.length} OR p.full_name ILIKE $${params.length} OR p.document_number ILIKE $${params.length})`);
  }
  where.push(communicationScopeCondition(req.accessContext.scope, 'c', (v) => { params.push(v); return `$${params.length}`; }));
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const { rows } = await query(
    `SELECT c.id, c.channel, c.kind, c.event_type AS "eventType", c.status, c.recipient, c.attempts, c.max_attempts AS "maxAttempts",
            c.last_error AS error, c.created_at AS "createdAt", c.sent_at AS "sentAt", c.delivered_at AS "deliveredAt",
            c.patient_id AS "patientId", p.full_name AS "patientName", a.id AS "appointmentId", a.code AS "appointmentCode",
            u.username AS "createdBy", count(*) OVER()::int AS total
       FROM communications c
       LEFT JOIN appointments a ON a.id = c.appointment_id
       LEFT JOIN patients p ON p.id = c.patient_id
       LEFT JOIN users u ON u.id = c.created_by
       ${clause}
      ORDER BY c.created_at DESC, c.id DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, f.pageSize, (f.page - 1) * f.pageSize],
  );
  const countParams = [];
  const countScope = communicationScopeCondition(req.accessContext.scope, 'c', (v) => { countParams.push(v); return `$${countParams.length}`; });
  const { rows: counts } = await query(
    `SELECT c.status, count(*)::int AS n FROM communications c WHERE c.created_at > now() - interval '7 days' AND ${countScope} GROUP BY c.status`,
    countParams,
  );
  res.json({
    items: rows.map(({ total: _t, recipient, ...r }) => ({ ...r, recipient: maskRecipient(recipient) })),
    total: rows[0]?.total ?? 0, page: f.page, pageSize: f.pageSize,
    last7days: Object.fromEntries(counts.map((c) => [c.status, c.n])),
  });
}));

// ---------------------------------------------------------------- plantillas y ajustes (antes de /:id)

const ALLOWED_VARIABLES = ['code', 'date', 'time', 'site'];

router.get('/templates', read, asyncHandler(async (_req, res) => {
  const { rows } = await query(
    `SELECT t.id, t.code, t.channel, t.language, t.subject, t.body, t.variables, t.provider_template_name AS "providerTemplateName",
            t.provider_approved AS "providerApproved", t.active, t.version, t.updated_at AS "updatedAt", u.username AS "updatedBy"
       FROM message_templates t LEFT JOIN users u ON u.id = t.updated_by ORDER BY t.code, t.channel`,
  );
  res.json({ items: rows, allowedVariables: ALLOWED_VARIABLES });
}));

const templatePatch = z.object({
  subject: z.string().trim().max(200).nullable().optional(),
  body: z.string().trim().min(10, 'El texto es muy corto').max(1000).optional(),
  active: z.boolean().optional(),
  providerTemplateName: z.string().trim().regex(/^[a-z0-9_]{1,80}$/, 'Solo minúsculas, números y guion bajo (como lo aprobó Meta)').nullable().optional(),
  providerApproved: z.boolean().optional(),
});

router.patch('/templates/:id', manage, asyncHandler(async (req, res) => {
  const { id } = parse(z.object({ id: queryId }), req.params);
  const patch = parse(templatePatch, req.body);
  if (!Object.keys(patch).length) throw badRequest('Nada que actualizar');

  const result = await withTransaction(async (db) => {
    const { rows: [t] } = await db.query('SELECT * FROM message_templates WHERE id = $1 FOR UPDATE', [id]);
    if (!t) throw notFound('Plantilla no encontrada');
    const next = {
      subject: patch.subject !== undefined ? (patch.subject || null) : t.subject,
      body: patch.body ?? t.body,
      active: patch.active ?? t.active,
      provider_template_name: patch.providerTemplateName !== undefined ? patch.providerTemplateName : t.provider_template_name,
      provider_approved: patch.providerApproved ?? t.provider_approved,
    };
    const textChanged = next.body !== t.body || next.subject !== t.subject;

    if (t.channel === 'EMAIL' && !next.subject) throw badRequest('El correo necesita un asunto');
    if (t.channel !== 'EMAIL' && next.subject) throw badRequest('Solo el correo lleva asunto');
    if (t.channel === 'SMS' && next.body.length > 480) throw badRequest('El SMS no debe pasar de 480 caracteres');
    const used = [...new Set([...usedVariables(next.body), ...usedVariables(next.subject ?? '')])];
    const unknown = used.filter((v) => !ALLOWED_VARIABLES.includes(v));
    if (unknown.length) throw badRequest(`Variables no permitidas: ${unknown.join(', ')}. Use: ${ALLOWED_VARIABLES.join(', ')}`);

    if (t.channel !== 'WHATSAPP' && (patch.providerTemplateName != null || patch.providerApproved)) {
      throw badRequest('La aprobación de Meta solo aplica a las plantillas de WhatsApp');
    }
    if (patch.providerApproved) {
      if (textChanged) throw badRequest('Si cambia el texto, la plantilla debe volver a aprobarla Meta: guarde el texto y registre la aprobación después');
      if (!next.provider_template_name) throw badRequest('Indique el nombre de la plantilla tal como la aprobó Meta');
    }
    // Un cambio de texto invalida la aprobación de Meta (el texto aprobado ya no es el que se enviaría).
    if (t.channel === 'WHATSAPP' && (textChanged || (patch.providerTemplateName !== undefined && patch.providerTemplateName !== t.provider_template_name))) {
      next.provider_approved = false;
    }
    const version = textChanged ? t.version + 1 : t.version;
    await db.query(
      `UPDATE message_templates SET subject = $2, body = $3, variables = $4, active = $5, provider_template_name = $6,
              provider_approved = $7, version = $8, updated_by = $9, updated_at = now() WHERE id = $1`,
      [id, next.subject, next.body, used, next.active, next.provider_template_name, next.provider_approved, version, req.user.id],
    );
    await audit(req, {
      action: 'CAMBIAR_PLANTILLA', module: 'communications', entity: 'message_template', entityId: `${t.code}/${t.channel}`,
      detail: { campos: Object.keys(patch), version, aprobadaPorMeta: next.provider_approved },
    }, db);
    return { id, version, providerApproved: next.provider_approved };
  });
  res.json(result);
}));

router.get('/settings', requirePermission('communications:read', 'settings:read'), asyncHandler(async (_req, res) => {
  res.json({
    settings: await getSettings(),
    // «Configurado» = hay credenciales cargadas. NO significa que la conexión se haya probado (ver docs/INTEGRACIONES.md).
    channels: Object.fromEntries(CHANNELS.map((c) => [c, { credentials: channelConfigured(c) }])),
    queue: { maxAttempts: config.comms.maxAttempts, retryBaseSeconds: config.comms.retryBaseSeconds, workerInProcess: config.comms.workerInProcess },
  });
}));

router.put('/settings', manageSettings, asyncHandler(async (req, res) => {
  const body = parse(z.object({
    reminder_hours: z.array(z.number()).optional(),
    auto_channels: z.array(z.string()).optional(),
    quiet_hours: z.object({ start: z.string(), end: z.string() }).optional(),
    whatsapp_contact: z.object({
      enabled: z.boolean(),
      phone: z.string().max(40).optional(),
      messages: z.object({ consulta: z.string().max(600), gestion: z.string().max(600), nueva_cita: z.string().max(600) }).partial().optional(),
    }).strict().optional(),
  }), req.body);
  const settings = await withTransaction(async (db) => {
    const saved = await updateSettings(body, req.user.id, db);
    await audit(req, { action: 'CAMBIAR_AJUSTES_COMUNICACIONES', module: 'communications', entity: 'settings', detail: body.whatsapp_contact ? { ...body, whatsapp_contact: saved.whatsapp_contact } : body }, db);
    return saved;
  });
  res.json({ settings });
}));

// ---------------------------------------------------------------- envío manual

router.post('/', send, asyncHandler(async (req, res) => {
  const body = parse(z.object({ appointmentId: queryId, channel: channelEnum, templateCode: z.string().trim().regex(/^[A-Z_]{3,40}$/) }), req.body);
  const key = req.get('idempotency-key');
  if (key && !IDEMPOTENCY_KEY.test(key)) throw new HttpError(400, 'Idempotency-Key inválida');
  try {
    const created = await withTransaction(async (db) => {
      // El identificador de la solicitud lo envía el cliente: se comprueba que esté dentro del alcance del usuario.
      const sendParams = [body.appointmentId];
      const sendScope = scopeCondition(req.accessContext.scope, { site: 'a.site_id', professional: 'a.professional_id' }, (v) => { sendParams.push(v); return `$${sendParams.length}`; });
      const { rows: visible } = await db.query(`SELECT 1 FROM appointments a WHERE a.id = $1 AND ${sendScope}`, sendParams);
      if (!visible[0]) throw notFound('Solicitud no encontrada');
      const row = await enqueueManual(db, { ...body, key: key ?? crypto.randomUUID(), userId: req.user.id });
      if (row && !row.replayed) {
        await audit(req, {
          action: 'ENVIAR_COMUNICACION', module: 'communications', entity: 'communication', entityId: row.id,
          detail: { canal: body.channel, plantilla: body.templateCode, solicitud: body.appointmentId },
        }, db);
      }
      return row;
    });
    res.status(created.replayed ? 200 : 201).json({ id: created.id, status: created.status, channel: created.channel, replayed: Boolean(created.replayed) });
  } catch (err) {
    if (err instanceof HttpError && err.status === 409) {
      await audit(req, {
        action: 'ENVIAR_COMUNICACION', module: 'communications', entity: 'appointment', entityId: body.appointmentId, result: 'FALLO',
        detail: { canal: body.channel, plantilla: body.templateCode, motivo: err.message },
      });
    }
    throw err;
  }
}));

// ---------------------------------------------------------------- detalle y reintento

router.get('/:id', read, asyncHandler(async (req, res) => {
  const { id } = parse(z.object({ id: queryId }), req.params);
  const detailParams = [id];
  const detailScope = communicationScopeCondition(req.accessContext.scope, 'c', (v) => { detailParams.push(v); return `$${detailParams.length}`; });
  const { rows: [c] } = await query(
    `SELECT c.id, c.channel, c.kind, c.event_type AS "eventType", c.status, c.recipient, c.template_code AS "templateCode",
            c.template_version AS "templateVersion", c.subject, c.body, c.provider, c.provider_message_id AS "providerMessageId",
            c.attempts, c.max_attempts AS "maxAttempts", c.next_attempt_at AS "nextAttemptAt", c.last_error AS error,
            c.provider_response AS "providerResponse", c.created_at AS "createdAt", c.sent_at AS "sentAt",
            c.delivered_at AS "deliveredAt", c.read_at AS "readAt", c.failed_at AS "failedAt",
            c.patient_id AS "patientId", p.full_name AS "patientName", a.id AS "appointmentId", a.code AS "appointmentCode",
            u.username AS "createdBy"
       FROM communications c
       LEFT JOIN appointments a ON a.id = c.appointment_id
       LEFT JOIN patients p ON p.id = c.patient_id
       LEFT JOIN users u ON u.id = c.created_by
      WHERE c.id = $1 AND ${detailScope}`,
    detailParams,
  );
  if (!c) throw notFound('Comunicación no encontrada');
  const { rows: events } = await query(
    `SELECT id, event_type AS "eventType", occurred_at AS "occurredAt", error, created_at AS "receivedAt"
       FROM communication_events WHERE communication_id = $1 ORDER BY occurred_at NULLS LAST, id`,
    [id],
  );
  // Ver el detalle muestra el destinatario completo (dato personal): queda en la bitácora.
  await audit(req, { action: 'VER_COMUNICACION', module: 'communications', entity: 'communication', entityId: id });
  res.json({ ...c, events });
}));

router.post('/:id/retry', send, asyncHandler(async (req, res) => {
  const { id } = parse(z.object({ id: queryId }), req.params);
  const row = await withTransaction(async (db) => {
    const retryParams = [id];
    const retryScope = communicationScopeCondition(req.accessContext.scope, 'c', (v) => { retryParams.push(v); return `$${retryParams.length}`; });
    const { rows: [c] } = await db.query(`SELECT c.id, c.status, c.channel, c.last_error FROM communications c WHERE c.id = $1 AND ${retryScope} FOR UPDATE OF c`, retryParams);
    if (!c) throw notFound('Comunicación no encontrada');
    if (!['FALLIDO', 'SIN_CANAL'].includes(c.status)) throw conflict('Solo se pueden reintentar mensajes fallidos o sin canal');
    if (!channelConfigured(c.channel)) throw conflict('El canal no está configurado: no hay credenciales cargadas');
    // El procesador vuelve a comprobar la autorización de contacto y las bajas antes de enviar.
    await db.query(
      "UPDATE communications SET status = 'PENDIENTE', attempts = 0, next_attempt_at = now(), locked_until = NULL, failed_at = NULL WHERE id = $1",
      [id],
    );
    await audit(req, {
      action: 'REINTENTAR_COMUNICACION', module: 'communications', entity: 'communication', entityId: id,
      detail: { estadoAnterior: c.status, errorAnterior: c.last_error },
    }, db);
    return c;
  });
  res.json({ id: row.id, status: 'PENDIENTE' });
}));

export default router;
