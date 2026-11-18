// Fase 6 (continuación): consulta de citas con validación de identidad y límites del agente (frecuencia por teléfono, herramientas por
// mensaje, concurrencia hacia el proveedor, plazo total, tope diario) con servidores de Meta y OpenAI SIMULADOS.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { config } from '../../src/config.js';
import { RATE_TEXT } from '../../src/modules/agent/messages.js';
import { api, day, expect, fixture, login, ownerPool, patient, pool, start, stop } from './helpers.js';
import { auditOf, botMessages, callTool, convOf, digits, inbound, lastBot, respond, resetAgent, startFakes, stopFakes } from './agent-env.js';

let admin;
let recepcion;
let fx;
let fakes;
before(async () => { await start(); admin = await login('admin'); recepcion = await login('recepcion'); fx = await fixture(admin); fakes = await startFakes(); });
after(async () => { await stopFakes(fakes); await stop(); });
beforeEach(() => resetAgent(fakes));

/** Paciente ficticio con teléfono CONFIRMADO y una solicitud activa a su nombre. */
async function titularConCita(date, time, { verified = true, status = null } = {}) {
  const t = patient();
  expect(await api('/staff/appointments', {
    method: 'POST', cookie: recepcion,
    body: { ...t, specialtyId: fx.service.id, siteId: fx.site.id, professionalId: fx.professional.id, date, time },
  }), 201);
  await pool.query(`UPDATE patients SET phone_verified_at = ${verified ? 'now()' : 'NULL'} WHERE document_number = $1`, [t.documentNumber]);
  if (status) await pool.query('UPDATE appointments SET status = $2 WHERE patient_id = (SELECT id FROM patients WHERE document_number = $1)', [t.documentNumber, status]);
  const { rows: [a] } = await pool.query('SELECT a.code FROM appointments a JOIN patients p ON p.id = a.patient_id WHERE p.document_number = $1', [t.documentNumber]);
  return { ...t, code: a.code, chat: `57${t.phone}` };
}

test('consulta de citas: con identidad validada el servidor lista las del propio paciente, sin pasar el detalle por el modelo', async () => {
  const t = await titularConCita(day(20), '08:00', { status: 'PENDIENTE' });
  fakes.ai.script = [callTool('consultar_mis_citas', { documentNumber: t.documentNumber })];
  await inbound(t.chat, `mi documento es ${t.documentNumber}, ¿qué citas tengo?`);
  const reply = await lastBot(t.chat);
  assert.ok(reply.includes(t.code), 'lista su propia solicitud');
  assert.match(reply, /todavía no es una cita confirmada/, 'una solicitud nunca se presenta como cita confirmada');
  assert.equal(fakes.ai.calls.length, 1, 'el modelo no recibe ni redacta el detalle');
  const entries = await auditOf('AGENTE_CONSULTA_CITAS', t.chat);
  assert.deepEqual(entries.map((e) => e.detail), [{ cantidad: 1 }]);
  assert.ok(!JSON.stringify(entries).includes(t.documentNumber) && !JSON.stringify(entries).includes(t.code), 'la bitácora no guarda datos personales');
});

test('consulta de citas: una cita confirmada se presenta como confirmada', async () => {
  const t = await titularConCita(day(20), '08:30', { status: 'CONFIRMADA' });
  fakes.ai.script = [callTool('consultar_mis_citas', { documentNumber: t.documentNumber })];
  await inbound(t.chat, 'mis citas');
  assert.match(await lastBot(t.chat), /Estado: confirmada/);
});

test('consulta de citas: el documento de OTRO paciente no revela nada', async () => {
  const owner = await titularConCita(day(20), '09:00');
  const other = await titularConCita(day(20), '09:30');
  fakes.ai.script = [callTool('consultar_mis_citas', { documentNumber: other.documentNumber })];
  await inbound(owner.chat, `mi documento es ${other.documentNumber}`);
  const reply = await lastBot(owner.chat);
  assert.match(reply, /No pude validar tu identidad/);
  assert.ok(!reply.includes(other.code) && !reply.includes(owner.code) && !reply.includes(other.documentNumber));
  assert.equal((await auditOf('AGENTE_CONSULTA_CITAS_RECHAZADA', owner.chat)).length, 1);
});

test('consulta de citas: un teléfono sin confirmar no valida identidad aunque el documento sea el correcto', async () => {
  const t = await titularConCita(day(20), '10:00', { verified: false });
  fakes.ai.script = [callTool('consultar_mis_citas', { documentNumber: t.documentNumber })];
  await inbound(t.chat, 'mis citas');
  const reply = await lastBot(t.chat);
  assert.match(reply, /No pude validar tu identidad/);
  assert.ok(!reply.includes(t.code));
});

test('consulta de citas: un teléfono que coincide con DOS pacientes no valida a ninguno', async () => {
  const a = await titularConCita(day(20), '10:30');
  const b = await titularConCita(day(20), '11:00');
  await pool.query('UPDATE patients SET phone = $1, phone_verified_at = now() WHERE document_number = $2', [a.phone, b.documentNumber]);
  fakes.ai.script = [callTool('consultar_mis_citas', { documentNumber: a.documentNumber })];
  await inbound(a.chat, 'mis citas');
  const reply = await lastBot(a.chat);
  assert.match(reply, /No pude validar tu identidad/);
  assert.ok(!reply.includes(a.code) && !reply.includes(b.code));
});

test('consulta de citas: el modelo no puede elegir al paciente (parámetros extra se rechazan)', async () => {
  const t = await titularConCita(day(20), '11:30');
  const { rows: [p] } = await pool.query('SELECT id FROM patients WHERE document_number = $1', [t.documentNumber]);
  fakes.ai.script = [callTool('consultar_mis_citas', { documentNumber: t.documentNumber, patientId: p.id }), respond('PEDIR_DATOS', { campos: ['NUMERO_DOCUMENTO'] })];
  await inbound(t.chat, 'mis citas');
  const toolMsg = JSON.parse(fakes.ai.calls[1].body.messages.find((m) => m.role === 'tool').content);
  assert.match(toolMsg.error, /Parámetros inválidos/);
  assert.ok(!(await lastBot(t.chat)).includes(t.code));
});

test('identidad: el teléfono guardado con espacios o guiones sigue coincidiendo con el del chat', async () => {
  const t = await titularConCita(day(21), '08:00', { status: 'PENDIENTE' });
  const formatted = `${t.phone.slice(0, 3)} ${t.phone.slice(3, 6)}-${t.phone.slice(6)}`;
  await pool.query('UPDATE patients SET phone = $1 WHERE document_number = $2', [formatted, t.documentNumber]);
  fakes.ai.script = [callTool('consultar_mis_citas', { documentNumber: t.documentNumber })];
  await inbound(t.chat, 'mis citas');
  assert.ok((await lastBot(t.chat)).includes(t.code));
});

test('parámetros peligrosos del modelo (entero fuera de rango, fecha imposible) no rompen la conversación', async () => {
  const from = digits();
  fakes.ai.script = [
    callTool('consultar_disponibilidad', { specialtyId: 3000000000, date: day(3) }),
    callTool('consultar_disponibilidad', { specialtyId: fx.service.id, date: '2026-02-30' }),
    callTool('consultar_disponibilidad', { specialtyId: fx.service.id, date: '2026-13-45' }),
    respond('PEDIR_DATOS', { campos: ['FECHA'] }),
  ];
  await inbound(from, 'quiero ver horarios');
  const errors = fakes.ai.calls.slice(1).map((c) => JSON.parse(c.body.messages.filter((m) => m.role === 'tool').at(-1).content).error);
  assert.ok(errors.every((e) => /Parámetros inválidos/.test(e)), errors.join(' | '));
  assert.equal(await lastBot(from), 'Para continuar necesito: fecha.');
});

test('una herramienta que falla en la base no deja a la conversación sin respuesta', async () => {
  const from = digits();
  fakes.ai.script = [callTool('consultar_profesionales', { specialtyId: fx.service.id, siteId: fx.site.id })];
  const owner = ownerPool();
  await owner.query('ALTER TABLE professional_sites RENAME TO professional_sites_prueba');
  try {
    await inbound(from, 'qué profesionales hay');
  } finally {
    await owner.query('ALTER TABLE professional_sites_prueba RENAME TO professional_sites');
  }
  assert.match(await lastBot(from), /asistente automático no está disponible/);
  assert.equal((await convOf(from)).status, 'BOT');
});

// ------------------------------------------------------------------ límites

test('tope diario global: al superarlo el agente se apaga solo y el chat usa el menú', async () => {
  const { rows: [u] } = await pool.query("SELECT COALESCE(sum(tokens), 0)::int AS n FROM agent_usage WHERE day = (now() AT TIME ZONE 'America/Bogota')::date");
  config.agent.maxTokensPerDay = u.n + 30; // la primera llamada (40 tokens) cabe; después el tope queda superado
  const a = digits();
  const b = digits();
  fakes.ai.script = [respond('SALUDO'), respond('SALUDO')];
  await inbound(a, 'necesito algo');
  assert.equal(fakes.ai.calls.length, 1);
  await inbound(b, 'necesito algo');
  assert.equal(fakes.ai.calls.length, 1, 'con el tope superado no se llama al modelo');
  assert.match(await lastBot(b), /No entendí tu mensaje/);
  assert.equal((await auditOf('AGENTE_TOPE_DIARIO', b)).length, 1);
});

test('el consumo de una llamada fallida también cuenta en el tope diario', async () => {
  const before = (await pool.query('SELECT COALESCE(sum(calls), 0)::int AS n FROM agent_usage')).rows[0].n;
  fakes.ai.script = [{ status: 500 }];
  await inbound(digits(), 'necesito algo');
  const after = (await pool.query('SELECT COALESCE(sum(calls), 0)::int AS n FROM agent_usage')).rows[0].n;
  assert.equal(after, before + 1);
});

test('plazo total por mensaje: varias rondas lentas no retienen la conversación más allá del plazo', async () => {
  config.agent.totalTimeoutMs = 400;
  const from = digits();
  fakes.ai.script = [callTool('consultar_servicios', {}, { top: { delayMs: 250 } }), callTool('consultar_servicios', {}, { top: { delayMs: 250 } }), respond('SALUDO')];
  const t0 = Date.now();
  await inbound(from, 'qué servicios hay');
  assert.ok(Date.now() - t0 < 2500, 'no espera las tres rondas');
  assert.match(await lastBot(from), /asistente automático no está disponible/);
});

test('frecuencia por teléfono: el exceso no llega al modelo, se avisa UNA vez y después se calla', async () => {
  config.agent.maxMessagesPerMinute = 2;
  const from = digits();
  fakes.ai.script = [respond('SALUDO'), respond('SALUDO'), respond('SALUDO'), respond('SALUDO')];
  for (const text of ['uno', 'dos', 'tres', 'cuatro', 'cinco']) await inbound(from, text);
  assert.equal(fakes.ai.calls.length, 2, 'solo los dos primeros llegaron al modelo');
  const replies = await botMessages(from);
  assert.equal(replies.filter((r) => r === RATE_TEXT).length, 1, 'un único aviso');
  assert.equal(replies.length, 3, 'dos respuestas del agente y un aviso; el resto se ignora');
  assert.ok((await auditOf('AGENTE_FRECUENCIA_EXCEDIDA', from)).length >= 2);
});

test('la frecuencia se cuenta por teléfono: otro número no se ve afectado', async () => {
  config.agent.maxMessagesPerMinute = 1;
  const a = digits();
  const b = digits();
  fakes.ai.script = [respond('SALUDO'), respond('SALUDO')];
  await inbound(a, 'uno');
  await inbound(a, 'dos');
  await inbound(b, 'uno');
  assert.equal(fakes.ai.calls.length, 2);
});

test('tope de herramientas por mensaje: la excedente se rechaza; las llamadas idénticas repetidas no cuentan de nuevo', async () => {
  config.agent.maxToolCalls = 1;
  const from = digits();
  fakes.ai.script = [
    callTool('consultar_servicios', {}), callTool('consultar_servicios', {}), // la idéntica se memoriza: no cuenta ni se vuelve a consultar
    callTool('consultar_sedes', {}), // segunda distinta: excede el tope
    respond('NO_ENTENDI'),
  ];
  await inbound(from, 'qué hay');
  const dup = JSON.parse(fakes.ai.calls[2].body.messages.filter((m) => m.role === 'tool').at(-1).content);
  assert.ok(dup.servicios, 'la repetida devolvió lo memorizado, no un error');
  const over = JSON.parse(fakes.ai.calls[3].body.messages.filter((m) => m.role === 'tool').at(-1).content);
  assert.match(over.error, /límite de herramientas/);
});

test('concurrencia hacia el proveedor: con un solo cupo, la espera acotada termina en «asistente no disponible»', async () => {
  config.agent.maxConcurrency = 1;
  config.agent.queueWaitMs = 200;
  const a = digits();
  const b = digits();
  fakes.ai.script = [{ ...respond('SALUDO'), delayMs: 900 }, respond('SALUDO')];
  await Promise.all([inbound(a, 'primero'), (async () => { await new Promise((r) => setTimeout(r, 200)); return inbound(b, 'segundo'); })()]);
  assert.match(await lastBot(a), /soy el asistente de la Clínica/, 'el primero se atiende');
  assert.match(await lastBot(b), /asistente automático no está disponible/, 'el segundo no apila llamadas lentas');
  assert.equal(fakes.ai.calls.length, 1, 'el segundo ni siquiera llamó al proveedor');
});

test('el aviso de «no disponible» no se acumula: tras recuperarse, el contador de fallos se reinicia', async () => {
  const from = digits();
  fakes.ai.script = [{ status: 500 }, respond('SALUDO'), { status: 500 }];
  await inbound(from, 'uno');
  await inbound(from, 'dos');
  assert.equal((await convOf(from)).status, 'BOT');
  await inbound(from, 'tres'); // un fallo suelto después de un éxito: no pasa a un asesor
  assert.equal((await convOf(from)).status, 'BOT');
});
