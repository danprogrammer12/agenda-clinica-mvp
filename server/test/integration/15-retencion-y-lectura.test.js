// Política de retención de conversaciones y acuses de lectura en la bandeja. Todo con datos ficticios.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { config } from '../../src/config.js';
import { purgeConversations } from '../../src/modules/conversations/retention.service.js';
import { api, expect, login, newPhone, ownerPool, pool, start, stop } from './helpers.js';

let admin;
before(async () => { await start(); admin = await login('admin'); });
after(stop);

// La depuración corre con la conexión del PROPIETARIO (como el procedimiento administrativo real); la API no puede borrar.
async function asOwner(fn) {
  const client = await ownerPool().connect();
  try {
    await client.query('BEGIN');
    const r = await fn(client);
    await client.query('COMMIT');
    return r;
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally { client.release(); }
}
const purge = (opts = {}) => purgeConversations({ ...opts, transaction: asOwner });

const rnd = () => Math.random().toString(36).slice(2, 10);

/** Conversación con un mensaje del paciente, una respuesta enviada por la cola y los eventos crudos de Meta de ambos. */
async function seed({ status = 'CERRADA', closedDaysAgo = 100 } = {}) {
  const phone = `57${newPhone()}`;
  const contact = `+${phone}`;
  const { rows: [c] } = await pool.query(
    `INSERT INTO conversations (contact, status, closed_at, last_message_at)
     VALUES ($1, $2::varchar, CASE WHEN $2::varchar = 'CERRADA' THEN now() - make_interval(days => $3::int) END, now() - make_interval(days => $3::int)) RETURNING id`,
    [contact, status, closedDaysAgo],
  );
  const { rows: [comm] } = await pool.query(
    `INSERT INTO communications (channel, kind, event_type, recipient, body, body_html, variables, status, max_attempts, idempotency_key, provider_response, read_at, delivered_at)
     VALUES ('WHATSAPP','CONVERSACION','CONVERSACION',$1,'Texto sensible enviado al paciente','<p>x</p>','{"nombre":"Paciente"}','ENTREGADO',3,$2,'{"eco":"texto"}', now(), now()) RETURNING id`,
    [contact, `CONV:${c.id}:${rnd()}`],
  );
  await pool.query("INSERT INTO conversation_messages (conversation_id, direction, sender, body) VALUES ($1,'ENTRANTE','PACIENTE','Mi cédula es 12345 y me duele una muela')", [c.id]);
  await pool.query("INSERT INTO conversation_messages (conversation_id, direction, sender, body, communication_id) VALUES ($1,'SALIENTE','BOT','Texto sensible enviado al paciente', $2)", [c.id, comm.id]);
  await pool.query(
    `INSERT INTO communication_events (provider, event_id, event_type, applied, payload, created_at)
     VALUES ('meta-whatsapp', $1, 'ENTRANTE', TRUE, $2::jsonb, now() - make_interval(days => $3))`,
    [`wamid.${rnd()}`, JSON.stringify({ id: `wamid.${rnd()}`, from: phone, type: 'text', text: { body: 'Mi cédula es 12345 y me duele una muela' } }), closedDaysAgo + 1],
  );
  await pool.query(
    "INSERT INTO communication_events (provider, event_id, communication_id, event_type, applied, payload) VALUES ('meta-whatsapp', $1, $2, 'ENTREGADO', TRUE, $3::jsonb)",
    [`${rnd()}:delivered`, comm.id, JSON.stringify({ recipient_id: phone, status: 'delivered' })],
  );
  return { id: c.id, contact, phone, commId: comm.id };
}

test('retención desactivada por defecto: no se borra nada (la Clínica no definió el plazo)', async () => {
  assert.equal(config.retention.conversationDays, 0);
  const s = await seed();
  const r = await purge();
  assert.deepEqual(r, { enabled: false, conversations: 0, messages: 0, events: 0 });
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM conversations WHERE id = $1', [s.id])).rows[0].n, 1);
});

test('retención: depura las cerradas hace más de N días y elimina TODO rastro del texto', async () => {
  const old = await seed({ closedDaysAgo: 100 });
  const recent = await seed({ closedDaysAgo: 5 });
  const open = await seed({ status: 'BOT', closedDaysAgo: 100 });

  const r = await purge({ days: 30 });
  assert.equal(r.enabled, true);
  assert.ok(r.conversations >= 1);

  const exists = async (id) => (await pool.query('SELECT count(*)::int AS n FROM conversations WHERE id = $1', [id])).rows[0].n;
  assert.equal(await exists(old.id), 0, 'la cerrada hace 100 días se depura');
  assert.equal(await exists(recent.id), 1, 'la cerrada hace 5 días se conserva');
  assert.equal(await exists(open.id), 1, 'una conversación abierta nunca se depura');
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM conversation_messages WHERE conversation_id = $1', [old.id])).rows[0].n, 0);

  // El texto saliente, el destinatario y la respuesta del proveedor desaparecen; la fila se conserva para las estadísticas.
  const { rows: [c] } = await pool.query('SELECT body, body_html, recipient, variables, provider_response, status FROM communications WHERE id = $1', [old.commId]);
  assert.match(c.body, /eliminado por la política de retención/);
  assert.equal(c.body_html, null);
  assert.equal(c.provider_response, null);
  assert.deepEqual(c.variables, {});
  assert.ok(!c.recipient.includes(old.phone));
  assert.equal(c.status, 'ENTREGADO');

  // La carga cruda de Meta (texto y teléfono del paciente) también se limpia: sin eso la retención sería falsa.
  const { rows: events } = await pool.query(
    "SELECT payload FROM communication_events WHERE communication_id = $1 OR regexp_replace(COALESCE(payload->>'from',''), '\\D', '', 'g') = $2", [old.commId, old.phone],
  );
  assert.ok(events.length >= 1);
  assert.ok(events.every((e) => e.payload.redacted === true), JSON.stringify(events));
  const { rows: kept } = await pool.query("SELECT payload FROM communication_events WHERE regexp_replace(COALESCE(payload->>'from',''), '\\D', '', 'g') = $1", [recent.phone]);
  assert.ok(kept.every((e) => e.payload.text?.body), 'los eventos de conversaciones vigentes no se tocan');

  // La bitácora guarda solo cantidades.
  const { rows: [a] } = await pool.query("SELECT detail FROM audit_logs WHERE action = 'DEPURAR_CONVERSACIONES' ORDER BY id DESC LIMIT 1");
  assert.deepEqual(Object.keys(a.detail).sort(), ['conversations', 'dias', 'enabled', 'events', 'messages']);
  assert.ok(!JSON.stringify(a.detail).includes(old.phone));
});

test('la API no puede borrar historial: la depuración exige las credenciales del propietario', async () => {
  const s = await seed();
  await assert.rejects(() => purgeConversations({ days: 30 }), /permission denied/);
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM conversations WHERE id = $1', [s.id])).rows[0].n, 1);
});

test('la bandeja muestra el acuse de lectura del mensaje saliente', async () => {
  const s = await seed({ status: 'ASESOR', closedDaysAgo: 0 });
  const thread = expect(await api(`/staff/conversations/${s.id}`, { cookie: admin }), 200);
  const out = thread.messages.find((m) => m.direction === 'SALIENTE');
  assert.equal(out.deliveryStatus, 'ENTREGADO');
  assert.ok(out.readAt, 'incluye la hora de lectura');
  assert.ok(out.deliveredAt);
});
