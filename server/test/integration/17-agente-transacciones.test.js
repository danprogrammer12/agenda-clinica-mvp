// Fase 6: el agente NO mantiene transacciones abiertas mientras espera a proveedores externos, y una respuesta tardía solo se aplica si
// sigue vigente. Servidores de Meta y OpenAI simulados; durante la espera del «modelo» se inspecciona la base.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { testOtpInbox } from '../../src/modules/integrations/otp-channels.js';
import { DOWN_TEXT } from '../../src/modules/agent/messages.js';
import { MENU_TEXT } from '../../src/modules/conversations/bot.js';
import { confirmedPerson, day, fixture, login, ownerPool, pool, start, stop } from './helpers.js';
import { auditOf, botMessages, callTool, convOf, digits, inbound, lastBot, respond, resetAgent, startFakes, stopFakes } from './agent-env.js';

let fx;
let fakes;
before(async () => { await start(); fx = await fixture(await login('admin')); fakes = await startFakes(); });
after(async () => { await stopFakes(fakes); await stop(); });
beforeEach(() => resetAgent(fakes));

const idleInTransaction = async () => (await ownerPool().query(
  "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND state LIKE 'idle in transaction%'",
)).rows[0].n;

test('durante la llamada a OpenAI no hay transacciones abiertas ni la conversación está bloqueada', async () => {
  const from = digits();
  await inbound(from, 'hola'); // abre la conversación
  const seen = {};
  fakes.ai.script = [async () => {
    seen.idle = await idleInTransaction();
    const client = await ownerPool().connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT id FROM conversations WHERE contact = $1 FOR UPDATE NOWAIT', [`+${from}`]); // falla si algo la tiene bloqueada
      seen.unlocked = true;
    } catch (e) { seen.unlocked = false; seen.error = e.message; } finally { await client.query('ROLLBACK'); client.release(); }
    return respond('SALUDO');
  }];
  await inbound(from, 'necesito algo');
  assert.equal(seen.idle, 0, 'ninguna transacción inactiva abierta');
  assert.equal(seen.unlocked, true, seen.error);
  assert.match(await lastBot(from), /soy el asistente de la Clínica/);
});

test('un asesor toma la conversación mientras el modelo tarda: la respuesta tardía no se envía', async () => {
  const from = digits();
  await inbound(from, 'hola');
  fakes.ai.script = [async () => {
    await ownerPool().query("UPDATE conversations SET status = 'ASESOR' WHERE contact = $1", [`+${from}`]);
    return respond('SALUDO');
  }];
  const before = (await botMessages(from)).length;
  await inbound(from, 'necesito algo');
  assert.equal((await botMessages(from)).length, before, 'el agente no le habla a una conversación que atiende un asesor');
  assert.equal((await auditOf('AGENTE_RESULTADO_DESCARTADO', from)).length, 1);
});

test('la conversación se cierra mientras el modelo tarda: la respuesta tardía no se envía', async () => {
  const from = digits();
  await inbound(from, 'hola');
  fakes.ai.script = [async () => {
    await ownerPool().query("UPDATE conversations SET status = 'CERRADA', closed_at = now() WHERE contact = $1", [`+${from}`]);
    return respond('SALUDO');
  }];
  const before = (await botMessages(from)).length;
  await inbound(from, 'necesito algo');
  assert.equal((await botMessages(from)).length, before);
});

test('llega otro mensaje del paciente mientras el modelo tarda con el primero: solo se responde al segundo', async () => {
  const from = digits();
  await inbound(from, 'hola');
  fakes.ai.script = [
    async () => { await inbound(from, 'segundo mensaje'); return respond('MOSTRAR_SEDES'); }, // respuesta TARDÍA al primero
    respond('SALUDO'), // respuesta al segundo
  ];
  const before = (await botMessages(from)).length;
  await inbound(from, 'primer mensaje');
  const after = (await botMessages(from)).slice(before);
  assert.equal(after.length, 1, 'una sola respuesta');
  assert.match(after[0], /soy el asistente de la Clínica/, 'la del segundo mensaje');
  assert.ok(!after.some((m) => /^Sedes:|Por ahora no hay sedes/.test(m)), 'la respuesta tardía al primero se descartó');
  assert.equal((await auditOf('AGENTE_RESULTADO_DESCARTADO', from)).length, 1);
});

test('el mismo mensaje entregado dos veces por Meta (reintento) no duplica la respuesta', async () => {
  const from = digits();
  await inbound(from, 'hola');
  const id = `wamid.REINTENTO${Math.random().toString(36).slice(2)}`;
  fakes.ai.script = [async () => { await inbound(from, 'necesito algo', { id }); return respond('SALUDO'); }]; // reentrega durante la espera
  const before = (await botMessages(from)).length;
  await inbound(from, 'necesito algo', { id });
  assert.equal((await botMessages(from)).length - before, 1);
  assert.equal(fakes.ai.calls.length, 1);
});

test('el código de verificación se envía FUERA de la transacción (el proveedor no se llama con una transacción abierta)', async () => {
  const person = await confirmedPerson();
  const chat = digits();
  fakes.ai.script = [callTool('proponer_reserva', {
    documentType: person.documentType, documentNumber: person.documentNumber, firstNames: person.firstNames, lastNames: person.lastNames,
    specialtyId: fx.service.id, siteId: fx.site.id, professionalId: fx.professional.id, date: day(30), time: '08:00',
  })];
  await inbound(chat, 'quiero cita');
  let observed;
  const original = testOtpInbox.messages.push;
  testOtpInbox.messages.push = function patched(...args) { observed = idleInTransaction(); return original.apply(this, args); };
  try { await inbound(chat, 'CONFIRMO'); } finally { testOtpInbox.messages.push = original; }
  assert.ok(observed, 'se envió el código');
  assert.equal(await observed, 0, 'ninguna transacción inactiva abierta al enviar el código');
});

test('recuperación: una respuesta del agente que quedó atascada se resuelve con un aviso veraz', async () => {
  const stuck = digits();
  await inbound(stuck, 'hola');
  await pool.query("UPDATE conversations SET agent_pending_message_id = 999999, agent_pending_at = now() - interval '10 minutes' WHERE contact = $1", [`+${stuck}`]);
  const before = (await botMessages(stuck)).length;
  await inbound(digits(), 'hola'); // cualquier entrante dispara el barrido
  const replies = (await botMessages(stuck)).slice(before);
  assert.deepEqual(replies, [DOWN_TEXT + MENU_TEXT]);
  const c = await convOf(stuck);
  assert.equal(c.agent_pending_message_id, null);
  assert.equal((await auditOf('AGENTE_RESPUESTA_ATASCADA', stuck)).length, 1);
});

test('una respuesta pendiente reciente NO se toca (solo las atascadas)', async () => {
  const from = digits();
  await inbound(from, 'hola');
  await pool.query("UPDATE conversations SET agent_pending_message_id = 999998, agent_pending_at = now() WHERE contact = $1", [`+${from}`]);
  const before = (await botMessages(from)).length;
  await inbound(digits(), 'hola');
  assert.equal((await botMessages(from)).length, before);
});

test('el barrido borra las propuestas vencidas (con documento y nombres) aunque el paciente no vuelva a escribir', async () => {
  const from = digits();
  await inbound(from, 'hola');
  await pool.query(
    `UPDATE conversations SET agent_state = $2 WHERE contact = $1`,
    [`+${from}`, JSON.stringify({ stage: 'CONFIRM', proposal: { documentNumber: '123456789', firstNames: 'Ana', expiresAt: new Date(Date.now() - 60_000).toISOString() } })],
  );
  await inbound(digits(), 'hola');
  assert.deepEqual((await convOf(from)).agent_state, {});
});

test('los contadores de frecuencia no guardan el teléfono en claro y se limpian al vencer', async () => {
  const from = digits();
  fakes.ai.script = [respond('SALUDO')];
  await inbound(from, 'necesito algo');
  const { rows } = await pool.query("SELECT key FROM rate_limits WHERE key LIKE 'agent:%'");
  assert.ok(rows.length >= 2);
  assert.ok(rows.every((r) => !r.key.includes(from.slice(2))), 'ninguna clave contiene el número');
  await pool.query("UPDATE rate_limits SET reset_at = now() - interval '1 minute' WHERE key LIKE 'agent:%'");
  await inbound(digits(), 'hola'); // dispara el barrido
  const { rows: left } = await pool.query("SELECT key FROM rate_limits WHERE key LIKE 'agent:%' AND reset_at < now()");
  assert.equal(left.length, 0);
});
