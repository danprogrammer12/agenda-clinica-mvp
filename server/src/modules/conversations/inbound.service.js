import crypto from 'node:crypto';
import { config } from '../../config.js';
import { withTransaction } from '../../db/pool.js';
import { log } from '../../lib/logger.js';
import { audit } from '../audit/audit.service.js';
import { agentTurn, runContinuation, sweepAgentState } from '../agent/agent.service.js';
import { matchPatient as matchConfirmedPatient } from './identity.js';
import { channelConfigured } from '../communications/providers.js';
import {
  ADVISOR_TEXT, bookText, detectIntent, FALLBACK_PREFIX, INTENT, MENU_TEXT, OPT_IN_TEXT, OPT_OUT_TEXT, servicesText, sitesText, UNSUPPORTED_TEXT,
} from './bot.js';

/**
 * Procesa los mensajes que llegan por WhatsApp (guardados por el webhook como eventos ENTRANTE):
 * asigna la conversación, guarda el mensaje una sola vez, asocia al paciente SOLO si el teléfono coincide con el
 * confirmado de un único paciente, y aplica el flujo automático mientras la conversación esté en modo automático.
 * Cada mensaje saliente pasa por la cola de comunicaciones (reintentos y estados reales de entrega).
 */
const WINDOW_HOURS = 24;
const SYSTEM_REQ = { ip: null, user: null };

/** Encola un mensaje saliente de la conversación. Devuelve el id de la comunicación. */
export async function queueReply(db, conv, { sender, userId = null, body, eventType = 'CONVERSACION' }) {
  const status = channelConfigured('WHATSAPP') ? 'PENDIENTE' : 'SIN_CANAL';
  const { rows: [c] } = await db.query(
    `INSERT INTO communications (channel, kind, event_type, patient_id, recipient, body, status, max_attempts, idempotency_key, created_by, last_error)
     VALUES ('WHATSAPP','CONVERSACION',$1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
    [eventType, conv.patient_id, conv.contact, body, status, config.comms.maxAttempts, `CONV:${conv.id}:${crypto.randomUUID()}`, userId,
      status === 'SIN_CANAL' ? 'El canal no está configurado: no se envió ningún mensaje' : null],
  );
  await db.query(
    `INSERT INTO conversation_messages (conversation_id, direction, sender, user_id, body, communication_id)
     VALUES ($1,'SALIENTE',$2,$3,$4,$5)`,
    [conv.id, sender, userId, body, c.id],
  );
  await db.query('UPDATE conversations SET last_message_at = now() WHERE id = $1', [conv.id]);
  return c.id;
}

/** Nota interna del sistema en la conversación (no se envía al paciente). */
export async function systemNote(db, convId, body, userId = null) {
  await db.query(
    "INSERT INTO conversation_messages (conversation_id, direction, sender, user_id, body) VALUES ($1,'SALIENTE','SISTEMA',$2,$3)",
    [convId, userId, body],
  );
}

async function transferToAdvisor(db, conv, text) {
  await db.query("UPDATE conversations SET status = 'ESPERA_ASESOR', flow_state = '{}', agent_state = '{}' WHERE id = $1", [conv.id]);
  await queueReply(db, conv, { sender: 'BOT', body: text });
  await audit(SYSTEM_REQ, { action: 'CONVERSACION_A_ASESOR', module: 'whatsapp', entity: 'conversation', entityId: conv.id }, db);
}

/** Salidas de una conversación dentro de una transacción: responder con la cola o pasar a un asesor. */
const makeIo = (db, conv) => ({
  reply: (body) => queueReply(db, conv, { sender: 'BOT', body }),
  transfer: (text) => transferToAdvisor(db, conv, text),
});

/** Devuelve la continuación del agente (fases B y C), si la hay: se ejecuta DESPUÉS del COMMIT de esta transacción. */
async function runFlow(db, conv, payload, { messageId }) {
  const text = payload.type === 'text' ? payload.text : null;
  const intent = text === null ? INTENT.UNKNOWN : detectIntent(text);

  // La baja y el alta se atienden siempre, también con un asesor.
  if (intent === INTENT.OPT_OUT) {
    await db.query("INSERT INTO communication_optouts (channel, recipient, source) VALUES ('WHATSAPP', $1, 'RESPUESTA_PACIENTE') ON CONFLICT DO NOTHING", [conv.contact]);
    await queueReply(db, conv, { sender: 'BOT', body: OPT_OUT_TEXT, eventType: 'BAJA' });
    await audit(SYSTEM_REQ, { action: 'BAJA_WHATSAPP', module: 'whatsapp', entity: 'conversation', entityId: conv.id }, db);
    return;
  }
  if (intent === INTENT.OPT_IN) {
    await db.query("DELETE FROM communication_optouts WHERE channel = 'WHATSAPP' AND recipient = $1", [conv.contact]);
    await queueReply(db, conv, { sender: 'BOT', body: OPT_IN_TEXT, eventType: 'ALTA' });
    await audit(SYSTEM_REQ, { action: 'ALTA_WHATSAPP', module: 'whatsapp', entity: 'conversation', entityId: conv.id }, db);
    return;
  }
  // Con un asesor (o esperándolo) el flujo automático no interviene.
  if (conv.status !== 'BOT') return;

  const reply = (body) => queueReply(db, conv, { sender: 'BOT', body });
  const resetFallbacks = () => db.query("UPDATE conversations SET flow_state = '{}', agent_state = '{}' WHERE id = $1", [conv.id]);

  // Fase 6: con el agente activado, los mensajes libres y «3» / «cita» / «agendar» los atiende el agente. «1», «2», «4», «0», «asesor»,
  // BAJA/ALTA y «menú» siguen siendo deterministas. Si el agente no responde (apagado, fuera de piloto o con fallo), sigue el menú de abajo.
  if (intent === INTENT.UNKNOWN || intent === INTENT.BOOK) {
    const turn = await agentTurn(db, conv, payload, makeIo(db, conv), { messageId });
    if (turn.handled) return turn.continuation;
  }

  if (intent === INTENT.MENU) { await resetFallbacks(); return reply(MENU_TEXT); }
  if (intent === INTENT.SERVICES) {
    await resetFallbacks();
    const { rows } = await db.query('SELECT name, slot_minutes FROM specialties WHERE active ORDER BY name LIMIT 20');
    return reply(servicesText(rows));
  }
  if (intent === INTENT.SITES) {
    await resetFallbacks();
    const { rows } = await db.query('SELECT name, address, city, phone FROM sites WHERE active ORDER BY name LIMIT 10');
    return reply(sitesText(rows));
  }
  if (intent === INTENT.BOOK) { await resetFallbacks(); return reply(bookText()); }
  if (intent === INTENT.ADVISOR) return transferToAdvisor(db, conv, ADVISOR_TEXT);

  // No entendió: una vez se muestra el menú; a la segunda seguida pasa a un asesor.
  const fallbacks = (conv.flow_state?.fallbacks ?? 0) + 1;
  if (fallbacks >= 2) return transferToAdvisor(db, conv, ADVISOR_TEXT);
  await db.query('UPDATE conversations SET flow_state = $2 WHERE id = $1', [conv.id, JSON.stringify({ fallbacks })]);
  return reply(text === null ? UNSUPPORTED_TEXT : FALLBACK_PREFIX + MENU_TEXT);
}

async function handleMessage(db, ev) {
  const p = ev.payload;
  const contact = `+${String(p.from ?? '').replace(/\D/g, '')}`;
  if (!/^\+[1-9]\d{7,14}$/.test(contact)) return; // sin remitente válido: no hay conversación que abrir

  await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`conv:${contact}`]);
  let { rows: [conv] } = await db.query("SELECT * FROM conversations WHERE channel = 'WHATSAPP' AND contact = $1 AND status <> 'CERRADA' FOR UPDATE", [contact]);
  if (!conv) {
    ({ rows: [conv] } = await db.query("INSERT INTO conversations (contact, patient_id) VALUES ($1, $2) RETURNING *", [contact, (await matchConfirmedPatient(db, contact))?.id ?? null]));
  }

  const sentAt = p.timestamp ? new Date(Number(p.timestamp) * 1000) : (ev.occurred_at ?? new Date());
  const body = p.type === 'text' && p.text ? String(p.text).slice(0, 4000) : `[${p.type ?? 'mensaje'}]`;
  const { rows: inserted } = await db.query(
    `INSERT INTO conversation_messages (conversation_id, direction, sender, message_type, body, provider, provider_message_id, created_at)
     VALUES ($1,'ENTRANTE','PACIENTE',$2,$3,'meta-whatsapp',$4,$5) ON CONFLICT (provider, provider_message_id) DO NOTHING RETURNING id`,
    [conv.id, p.type ?? 'text', body, p.id, sentAt],
  );
  if (!inserted.length) return; // el mismo mensaje ya se procesó

  const { rows: [bumped] } = await db.query(
    `UPDATE conversations SET last_inbound_at = $2, window_expires_at = $2::timestamptz + make_interval(hours => $3),
            unread_count = unread_count + 1, last_message_at = now(), patient_id = COALESCE(patient_id, $4),
            agent_pending_message_id = NULL, agent_pending_at = NULL, agent_version = agent_version + 1
      WHERE id = $1 RETURNING agent_version`,
    [conv.id, sentAt, WINDOW_HOURS, conv.patient_id ? null : (await matchConfirmedPatient(db, contact))?.id ?? null],
  );
  // Cada mensaje del paciente sube la versión: una respuesta tardía del agente a un mensaje anterior ya no se aplica.
  conv.agent_version = bumped.agent_version;
  const outcome = await runFlow(db, conv, p, { messageId: inserted[0].id });
  // Varias ramas de runFlow devuelven el id de un mensaje encolado: solo una continuación del agente (con `type`) se ejecuta después.
  return outcome && typeof outcome === 'object' && typeof outcome.type === 'string' ? outcome : undefined;
}

/** Procesa los mensajes entrantes pendientes. Seguro con varias instancias (SKIP LOCKED). */
export async function processInbound({ limit = 50 } = {}) {
  let processed = 0;
  // Mantenimiento: respuestas del agente atascadas y propuestas vencidas.
  await sweepAgentState(makeIo).catch((err) => log.error('agente_barrido_fallido', { error: err }));
  for (let i = 0; i < limit; i++) {
    let eventId = null;
    try {
      let continuation;
      const done = await withTransaction(async (db) => {
        const { rows: [ev] } = await db.query(
          `SELECT * FROM communication_events WHERE provider = 'meta-whatsapp' AND event_type = 'ENTRANTE' AND NOT applied
            ORDER BY occurred_at NULLS LAST, id FOR UPDATE SKIP LOCKED LIMIT 1`,
        );
        if (!ev) return false;
        eventId = ev.id;
        continuation = await handleMessage(db, ev);
        await db.query('UPDATE communication_events SET applied = TRUE WHERE id = $1', [ev.id]);
        return true;
      });
      if (!done) break;
      processed++;
      // Fases B y C del agente: DESPUÉS del COMMIT, sin transacción abierta mientras se espera a OpenAI o al proveedor del código.
      if (continuation) {
        await runContinuation(continuation, makeIo).catch((err) => log.error('agente_continuacion_fallida', { error: err }));
      }
    } catch (err) {
      // Un mensaje que no se puede procesar no debe bloquear a los demás: se marca con su error y se registra.
      log.error('conversacion_mensaje_fallido', { eventId, error: err });
      if (eventId) await withTransaction((db) => db.query('UPDATE communication_events SET applied = TRUE, error = left($2, 300) WHERE id = $1', [eventId, err.message]));
    }
  }
  return processed;
}
