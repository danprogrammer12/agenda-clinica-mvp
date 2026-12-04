import express, { Router } from 'express';
import { config } from '../../config.js';
import { withTransaction } from '../../db/pool.js';
import { HttpError } from '../../lib/errors.js';
import { limiter } from '../../lib/rate-limit.js';
import { log } from '../../lib/logger.js';
import { applyEvent, recordEvent } from './delivery.service.js';
import { processQueue } from './queue.service.js';
import { processInbound } from '../conversations/inbound.service.js';
import { verifyMetaSignature, verifySvixSignature, verifyTwilioSignature } from './signatures.js';

/**
 * Webhooks de los proveedores. Reglas comunes:
 *  - Se lee el cuerpo CRUDO (los bytes exactos) y se valida la FIRMA antes de interpretarlo; sin firma válida → 401
 *    y no se toca nada. Estas rutas no pasan por el analizador JSON general ni por la regla «toda mutación es JSON»
 *    (Twilio envía formularios); el resto de la API conserva ambas.
 *  - Un evento ya recibido (mismo id) no se procesa dos veces; se responde 200 para que el proveedor deje de reintentar.
 *  - Los intentos con firma inválida cuentan contra un límite por IP.
 *
 * Estado: validados con firmas calculadas de forma independiente en las pruebas; NO contrastados con eventos reales de
 * Meta, Twilio ni Resend (ver docs/INTEGRACIONES.md).
 */
const router = Router();
const raw = express.raw({ type: () => true, limit: '256kb' });
const badSignatures = limiter('webhook-firma', { limit: 30, skipSuccessfulRequests: true, message: 'Demasiados intentos' });
const rawBody = (req) => (Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0));
const unauthorized = () => new HttpError(401, 'Firma inválida');
const seconds = (ts) => (ts ? new Date(Number(ts) * 1000) : null);

/** Guarda y aplica los eventos de un webhook en una sola transacción. Devuelve cuántos eran nuevos. */
async function ingest(events) {
  let fresh = 0;
  await withTransaction(async (db) => {
    for (const ev of events) {
      const id = await recordEvent(db, ev);
      if (id) {
        fresh++;
        await applyEvent(db, id);
      }
    }
  });
  return fresh;
}

// ---------------------------------------------------------------- Meta (WhatsApp Cloud API)

// Verificación de la suscripción: Meta llama con hub.mode, hub.verify_token y hub.challenge.
router.get('/meta', (req, res) => {
  const { 'hub.mode': mode, 'hub.verify_token': token, 'hub.challenge': challenge } = req.query;
  const expected = config.whatsapp.verifyToken;
  if (mode === 'subscribe' && expected && typeof token === 'string' && token.length === expected.length
      && token === expected && typeof challenge === 'string') {
    return res.status(200).type('text/plain').send(challenge.slice(0, 200));
  }
  return res.status(403).json({ error: 'Verificación rechazada' });
});

export function metaEvents(payload) {
  const events = [];
  for (const entry of payload?.entry ?? []) {
    for (const change of entry.changes ?? []) {
      const v = change.value ?? {};
      for (const s of v.statuses ?? []) {
        const type = { sent: 'ENVIADO', delivered: 'ENTREGADO', read: 'LEIDO', failed: 'FALLIDO' }[s.status];
        if (!type || !s.id) continue;
        const err = s.errors?.[0];
        events.push({
          provider: 'meta-whatsapp', eventId: `${s.id}:${s.status}:${s.timestamp ?? ''}`, providerMessageId: s.id, type,
          occurredAt: seconds(s.timestamp), error: err ? `${err.code}: ${err.title ?? err.message ?? ''}`.slice(0, 300) : null,
          payload: { id: s.id, status: s.status, timestamp: s.timestamp, errors: s.errors ?? undefined },
        });
      }
      for (const m of v.messages ?? []) {
        if (!m.id) continue;
        // Mensaje entrante: se guarda para la bandeja de conversaciones (fase 5). Aquí no se responde nada.
        events.push({
          provider: 'meta-whatsapp', eventId: m.id, type: 'ENTRANTE', occurredAt: seconds(m.timestamp),
          payload: { id: m.id, from: m.from, type: m.type, text: m.text?.body, timestamp: m.timestamp, context: m.context?.id },
        });
      }
    }
  }
  return events;
}

router.post('/meta', raw, badSignatures, async (req, res, next) => {
  try {
    const body = rawBody(req);
    if (!verifyMetaSignature(body, req.get('x-hub-signature-256'), config.whatsapp.appSecret)) throw unauthorized();
    let payload;
    try { payload = JSON.parse(body.toString('utf8')); } catch { throw new HttpError(400, 'JSON inválido'); }
    const fresh = await ingest(metaEvents(payload));
    log.info('webhook_meta', { eventos_nuevos: fresh });
    // Los mensajes entrantes se atienden enseguida; si falla, el procesador en segundo plano los retoma.
    if (fresh) await processInbound().catch((err) => log.error('conversaciones_entrantes_fallidas', { error: err }));
    // Sin procesador permanente (p. ej. Vercel) las respuestas se envían en la misma petición; lo que falle queda en la cola.
    if (fresh && config.comms.sendOnWebhook) await processQueue().catch((err) => log.error('respuestas_inmediatas_fallidas', { error: err }));
    res.json({ ok: true });
  } catch (err) { next(err); }
});

// ---------------------------------------------------------------- Twilio (SMS)

export function twilioEvents(params) {
  const sid = params.MessageSid || params.SmsSid;
  if (!sid) return [];
  const status = params.MessageStatus || params.SmsStatus;
  if (status) {
    const type = { sent: 'ENVIADO', delivered: 'ENTREGADO', read: 'LEIDO', undelivered: 'FALLIDO', failed: 'FALLIDO' }[status];
    if (!type) return []; // queued, sending…: todavía no hay nada que reflejar
    return [{
      provider: 'twilio', eventId: `${sid}:${status}`, providerMessageId: sid, type,
      error: params.ErrorCode ? `Código ${params.ErrorCode}` : null,
      payload: { MessageSid: sid, MessageStatus: status, ErrorCode: params.ErrorCode },
    }];
  }
  if (params.Body !== undefined) {
    return [{ provider: 'twilio', eventId: sid, type: 'ENTRANTE', payload: { id: sid, from: params.From, text: params.Body } }];
  }
  return [];
}

router.post('/twilio', raw, badSignatures, async (req, res, next) => {
  try {
    const body = rawBody(req);
    const params = Object.fromEntries(new URLSearchParams(body.toString('utf8')));
    // Twilio firma la URL exacta que se le configuró: PUBLIC_BASE_URL + /api/webhooks/twilio.
    const url = `${config.publicBaseUrl}/api/webhooks/twilio`;
    if (!config.publicBaseUrl || !verifyTwilioSignature(url, params, req.get('x-twilio-signature'), config.twilio.authToken)) throw unauthorized();
    const fresh = await ingest(twilioEvents(params));
    log.info('webhook_twilio', { eventos_nuevos: fresh });
    res.type('text/xml').send('<?xml version="1.0" encoding="UTF-8"?><Response></Response>');
  } catch (err) { next(err); }
});

// ---------------------------------------------------------------- Resend (correo, firmas Svix)

export function resendEvents(payload, svixId) {
  const type = {
    'email.sent': 'ENVIADO', 'email.delivered': 'ENTREGADO', 'email.opened': 'LEIDO',
    'email.bounced': 'FALLIDO', 'email.failed': 'FALLIDO', 'email.complained': 'QUEJA',
  }[payload?.type];
  const emailId = payload?.data?.email_id;
  if (!type || !emailId || !svixId) return [];
  return [{
    provider: 'resend', eventId: svixId, providerMessageId: emailId, type,
    occurredAt: payload.created_at ? new Date(payload.created_at) : null,
    error: type === 'FALLIDO' ? String(payload.data?.bounce?.message ?? payload.data?.reason ?? 'Rebote del correo').slice(0, 300) : null,
    payload: { type: payload.type, email_id: emailId, created_at: payload.created_at },
  }];
}

router.post('/resend', raw, badSignatures, async (req, res, next) => {
  try {
    const body = rawBody(req);
    const ok = verifySvixSignature({
      id: req.get('svix-id'), timestamp: req.get('svix-timestamp'), signature: req.get('svix-signature'),
      rawBody: body, secret: config.resend.webhookSecret,
    });
    if (!ok) throw unauthorized();
    let payload;
    try { payload = JSON.parse(body.toString('utf8')); } catch { throw new HttpError(400, 'JSON inválido'); }
    const fresh = await ingest(resendEvents(payload, req.get('svix-id')));
    log.info('webhook_resend', { eventos_nuevos: fresh });
    res.json({ ok: true });
  } catch (err) { next(err); }
});

export default router;
