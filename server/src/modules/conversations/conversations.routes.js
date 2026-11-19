import { Router } from 'express';
import { z } from 'zod';
import { query, withTransaction } from '../../db/pool.js';
import { asyncHandler, badRequest, conflict, notFound, parse } from '../../lib/errors.js';
import { requireAuth, requirePermission } from '../../middleware/auth.js';
import { conversationScopeCondition, scopeCondition } from '../security/scope.js';
import { audit } from '../audit/audit.service.js';
import { queryId } from '../appointments/schemas.js';
import { maskRecipient } from '../communications/communications.routes.js';
import { channelConfigured } from '../communications/providers.js';
import { queueReply, systemNote } from './inbound.service.js';

/**
 * Bandeja de conversaciones de WhatsApp (atención humana). Un asesor toma la conversación, responde con texto libre
 * mientras la ventana de 24 h del último mensaje del paciente esté abierta, la devuelve al asistente automático o la cierra.
 * Cada acción queda en la bitácora. El asistente automático solo interviene mientras la conversación está en modo BOT.
 */
const router = Router();
router.use(requireAuth);
const read = requirePermission('conversations:read');
const reply = requirePermission('conversations:reply');
const assign = requirePermission('conversations:assign');
const close = requirePermission('conversations:close');

const STATUSES = ['BOT', 'ESPERA_ASESOR', 'ASESOR', 'CERRADA'];
const CODE_IN_TEXT = /(?<![A-Za-z0-9])SOL-[0-9]{4,10}(?![A-Za-z0-9])/gi;

/**
 * Solicitudes cuyo código escribió el paciente en la conversación. Es solo una REFERENCIA de lectura para el personal:
 * no asocia al paciente a la conversación, no verifica su identidad y no cambia nada. Solo se devuelve a quien puede
 * ver solicitudes (y, si es profesional, solo las de su agenda) y únicamente código, identificador y estado.
 */
async function mentionedRequests(user, messages) {
  if (!user.permissions.includes('appointments:read')) return [];
  const codes = [...new Set(messages.filter((m) => m.direction === 'ENTRANTE')
    .flatMap((m) => (m.body ?? '').match(CODE_IN_TEXT) ?? []).map((c) => c.toUpperCase()))].slice(0, 5);
  if (!codes.length) return [];
  const params = [codes];
  const inScope = scopeCondition(user.scope, { site: 'a.site_id', professional: 'a.professional_id' }, (v) => { params.push(v); return `$${params.length}`; });
  const { rows } = await query(`SELECT a.id, a.code, a.status FROM appointments a WHERE a.code = ANY($1::text[]) AND ${inScope} ORDER BY a.code`, params);
  return rows;
}
const idParam = z.object({ id: queryId });

/** Bloquea la conversación; si está fuera del alcance del usuario responde como si no existiera (404). */
async function lockConversation(db, id, user) {
  const params = [id];
  const inScope = conversationScopeCondition(user.scope, user.id, 'c', (v) => { params.push(v); return `$${params.length}`; });
  const { rows: [c] } = await db.query(`SELECT c.* FROM conversations c WHERE c.id = $1 AND ${inScope} FOR UPDATE OF c`, params);
  if (!c) throw notFound('Conversación no encontrada');
  return c;
}

router.get('/', read, asyncHandler(async (req, res) => {
  const f = parse(z.object({
    status: z.string().transform((s) => s.split(',').filter(Boolean)).pipe(z.array(z.enum(STATUSES))).optional(),
    mine: z.enum(['true', 'false']).transform((v) => v === 'true').optional(),
    q: z.string().trim().max(60).optional(),
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce.number().int().min(5).max(100).default(25),
  }), req.query);

  const where = [];
  const params = [];
  const add = (sql, v) => { params.push(v); where.push(sql.replace('?', `$${params.length}`)); };
  if (f.status?.length) add('c.status = ANY(?::text[])', f.status);
  else where.push("c.status <> 'CERRADA'");
  if (f.mine) add('c.assigned_to = ?', req.user.id);
  const push = (v) => { params.push(v); return `$${params.length}`; };
  where.push(conversationScopeCondition(req.user.scope, req.user.id, 'c', push));
  if (f.q) {
    params.push(`%${f.q}%`);
    where.push(`(c.contact LIKE $${params.length} OR p.full_name ILIKE $${params.length} OR p.document_number ILIKE $${params.length})`);
  }
  const { rows } = await query(
    `SELECT c.id, c.contact, c.status, c.unread_count AS unread, c.last_message_at AS "lastMessageAt",
            (c.window_expires_at > now()) AS "windowOpen", c.window_expires_at AS "windowExpiresAt",
            c.patient_id AS "patientId", p.full_name AS "patientName", u.username AS "assignedTo",
            (SELECT left(m.body, 90) FROM conversation_messages m WHERE m.conversation_id = c.id AND m.sender <> 'SISTEMA'
              ORDER BY m.created_at DESC, m.id DESC LIMIT 1) AS preview,
            count(*) OVER()::int AS total
       FROM conversations c
       LEFT JOIN patients p ON p.id = c.patient_id
       LEFT JOIN users u ON u.id = c.assigned_to
      WHERE ${where.join(' AND ')}
      ORDER BY (c.status = 'ESPERA_ASESOR') DESC, c.last_message_at DESC, c.id DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, f.pageSize, (f.page - 1) * f.pageSize],
  );
  const countParams = [];
  const countScope = conversationScopeCondition(req.user.scope, req.user.id, 'c', (v) => { countParams.push(v); return `$${countParams.length}`; });
  const { rows: counts } = await query(`SELECT c.status, count(*)::int AS n FROM conversations c WHERE c.status <> 'CERRADA' AND ${countScope} GROUP BY c.status`, countParams);
  res.json({
    items: rows.map(({ total: _t, contact, ...r }) => ({ ...r, contact: maskRecipient(contact) })),
    total: rows[0]?.total ?? 0, page: f.page, pageSize: f.pageSize,
    open: Object.fromEntries(counts.map((c) => [c.status, c.n])),
  });
}));

router.get('/:id', read, asyncHandler(async (req, res) => {
  const { id } = parse(idParam, req.params);
  const detailParams = [id];
  const detailScope = conversationScopeCondition(req.user.scope, req.user.id, 'c', (v) => { detailParams.push(v); return `$${detailParams.length}`; });
  const { rows: [c] } = await query(
    `SELECT c.id, c.contact, c.contact_name AS "contactName", c.status, c.assigned_to AS "assignedToId", u.username AS "assignedTo",
            (c.window_expires_at > now()) AS "windowOpen", c.window_expires_at AS "windowExpiresAt", c.created_at AS "createdAt",
            c.patient_id AS "patientId", p.full_name AS "patientName", p.document_type AS "documentType",
            p.document_number AS "documentNumber", c.unread_count AS unread
       FROM conversations c LEFT JOIN patients p ON p.id = c.patient_id LEFT JOIN users u ON u.id = c.assigned_to WHERE c.id = $1 AND ${detailScope}`,
    detailParams,
  );
  if (!c) throw notFound('Conversación no encontrada');
  const { rows: messages } = await query(
    `SELECT m.id, m.direction, m.sender, m.message_type AS type, m.body, m.created_at AS "createdAt", u.username AS "user",
            cm.status AS "deliveryStatus", cm.last_error AS "deliveryError", cm.delivered_at AS "deliveredAt", cm.read_at AS "readAt"
       FROM conversation_messages m
       LEFT JOIN users u ON u.id = m.user_id
       LEFT JOIN communications cm ON cm.id = m.communication_id
      WHERE m.conversation_id = $1 ORDER BY m.created_at, m.id`,
    [id],
  );
  // Abrir la conversación la marca como leída y muestra el teléfono completo y los datos del paciente: queda en la bitácora.
  await query('UPDATE conversations SET unread_count = 0 WHERE id = $1', [id]);
  await audit(req, { action: 'VER_CONVERSACION', module: 'whatsapp', entity: 'conversation', entityId: id });
  res.json({ ...c, unread: 0, messages, requests: await mentionedRequests(req.user, messages) });
}));

router.post('/:id/take', assign, asyncHandler(async (req, res) => {
  const { id } = parse(idParam, req.params);
  await withTransaction(async (db) => {
    const c = await lockConversation(db, id, req.user);
    if (c.status === 'CERRADA') throw conflict('La conversación está cerrada');
    if (c.status === 'ASESOR' && c.assigned_to !== req.user.id) throw conflict('Otra persona ya está atendiendo esta conversación');
    await db.query("UPDATE conversations SET status = 'ASESOR', assigned_to = $2, assigned_at = now(), flow_state = '{}', agent_state = '{}' WHERE id = $1", [id, req.user.id]);
    await systemNote(db, id, `${req.user.full_name} tomó la conversación`, req.user.id);
    await audit(req, { action: 'TOMAR_CONVERSACION', module: 'whatsapp', entity: 'conversation', entityId: id, detail: { estadoAnterior: c.status } }, db);
  });
  res.json({ id, status: 'ASESOR' });
}));

router.post('/:id/reply', reply, asyncHandler(async (req, res) => {
  const { id } = parse(idParam, req.params);
  const { text } = parse(z.object({ text: z.string().trim().min(1, 'Escriba el mensaje').max(1000, 'Máximo 1000 caracteres') }), req.body);
  if (!channelConfigured('WHATSAPP')) throw conflict('El canal de WhatsApp no está configurado');
  const result = await withTransaction(async (db) => {
    const c = await lockConversation(db, id, req.user);
    if (c.status !== 'ASESOR' || c.assigned_to !== req.user.id) throw conflict('Primero tome la conversación');
    if (!c.window_expires_at || new Date(c.window_expires_at) <= new Date()) {
      throw conflict('Pasaron más de 24 horas desde el último mensaje del paciente: solo se pueden enviar plantillas desde el centro de comunicaciones');
    }
    const communicationId = await queueReply(db, c, { sender: 'ASESOR', userId: req.user.id, body: text });
    await audit(req, { action: 'RESPONDER_CONVERSACION', module: 'whatsapp', entity: 'conversation', entityId: id, detail: { comunicacion: communicationId } }, db);
    return communicationId;
  });
  res.status(201).json({ communicationId: result, status: 'PENDIENTE' });
}));

router.post('/:id/release', assign, asyncHandler(async (req, res) => {
  const { id } = parse(idParam, req.params);
  await withTransaction(async (db) => {
    const c = await lockConversation(db, id, req.user);
    if (c.status === 'CERRADA') throw conflict('La conversación está cerrada');
    if (c.status === 'ASESOR' && c.assigned_to !== req.user.id) throw conflict('Otra persona está atendiendo esta conversación');
    await db.query("UPDATE conversations SET status = 'BOT', assigned_to = NULL, assigned_at = NULL, flow_state = '{}', agent_state = '{}' WHERE id = $1", [id]);
    await systemNote(db, id, `${req.user.full_name} devolvió la conversación al asistente automático`, req.user.id);
    await audit(req, { action: 'DEVOLVER_CONVERSACION', module: 'whatsapp', entity: 'conversation', entityId: id }, db);
  });
  res.json({ id, status: 'BOT' });
}));

router.post('/:id/close', close, asyncHandler(async (req, res) => {
  const { id } = parse(idParam, req.params);
  await withTransaction(async (db) => {
    const c = await lockConversation(db, id, req.user);
    if (c.status === 'CERRADA') throw badRequest('La conversación ya está cerrada');
    if (c.status === 'ASESOR' && c.assigned_to !== req.user.id) throw conflict('Otra persona está atendiendo esta conversación');
    await db.query("UPDATE conversations SET status = 'CERRADA', closed_at = now(), assigned_to = NULL, agent_state = '{}' WHERE id = $1", [id]);
    await systemNote(db, id, `${req.user.full_name} cerró la conversación`, req.user.id);
    await audit(req, { action: 'CERRAR_CONVERSACION', module: 'whatsapp', entity: 'conversation', entityId: id }, db);
  });
  res.json({ id, status: 'CERRADA' });
}));

export default router;
