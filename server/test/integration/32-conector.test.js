// Conector de la clínica contra la API real (SQL simulado), llave revocable y pantalla local protegida.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createPanel, createSalutis, mergeConfig, syncOnce } from '../../../connector/nucleo.js';
import { api, apiBaseUrl, day, expect, fixture, login, pool, start, stop } from './helpers.js';

let admin; let fx;
before(async () => {
  await start();
  admin = await login('admin');
  fx = await fixture(admin, { start: '07:00', end: '12:00' });
});
after(stop);

test('la llave autoriza al conector, entrega turnos y se puede anular', async () => {
  const code = `K${Date.now() % 1e9}`;
  expect(await api(`/staff/saludsystem/professionals/${fx.professional.id}/codes`, { method: 'PUT', cookie: admin, body: { codes: [{ code, isPrimary: true }] } }), 200);
  const { key } = expect(await api('/staff/saludsystem/connector/key', { method: 'POST', cookie: admin }), 200);
  const stored = (await pool.query("SELECT value FROM settings WHERE key = 'saludsystem_connector'")).rows[0].value;
  assert.ok(!JSON.stringify(stored).includes(key), 'solo se guarda la huella');

  const origin = apiBaseUrl();
  const fecha = day(3).replaceAll('-', '');
  const slots = Array.from({ length: 400 }, (_, i) => ({ numero: `C${code}-${i}`, codigoMed: code, fecha, hora: '09:00', horaFin: null }));
  const r = await syncOnce({ salutis: createSalutis({ url: origin, llave: key }), readSlots: async () => slots });
  assert.equal(r.fetched, 400, 'admite más que el límite general de 20 kB');
  await syncOnce({ salutis: createSalutis({ url: origin, llave: key }), readSlots: async () => [...slots, slots[0]] }); // número repetido: no falla

  await assert.rejects(createSalutis({ url: origin, llave: 'x'.repeat(43) }).config(), /401/);
  expect(await api('/staff/saludsystem/connector/key', { method: 'DELETE', cookie: admin }), 200);
  await assert.rejects(createSalutis({ url: origin, llave: key }).config(), /401/);
});

test('los datos del paciente llegan cifrados, se ven en el calendario con auditoría y se pueden apagar', async () => {
  const code = `P${Date.now() % 1e9}`;
  expect(await api(`/staff/saludsystem/professionals/${fx.professional.id}/codes`, { method: 'PUT', cookie: admin, body: { codes: [{ code, isPrimary: true }] } }), 200);
  const { key } = expect(await api('/staff/saludsystem/connector/key', { method: 'POST', cookie: admin }), 200);
  const salutis = createSalutis({ url: apiBaseUrl(), llave: key });
  const paciente = { nombre: 'ANA PRUEBA CALENDARIO', tipoDoc: 'CC', documento: '99887766', telefono: '3001112233', admin: 'ESS007', tipoCita: '1- PRIMERA VEZ' };
  const fecha = day(3);
  const slots = [
    { numero: `P${code}-1`, codigoMed: code, fecha: fecha.replaceAll('-', ''), hora: '09:00', horaFin: null, paciente },
    { numero: `P${code}-2`, codigoMed: code, fecha: fecha.replaceAll('-', ''), hora: '10:00', horaFin: null }, // sin procedimiento nuevo: solo el turno
  ];
  await syncOnce({ salutis, readSlots: async () => slots });

  const sealed = (await pool.query('SELECT source_ref, patient_sealed FROM external_busy_slots WHERE source_ref = ANY($1)', [slots.map((s) => s.numero)])).rows;
  assert.ok(sealed.find((r) => r.source_ref === slots[0].numero).patient_sealed, 'se guarda');
  assert.ok(!JSON.stringify(sealed).includes('ANA PRUEBA') && !JSON.stringify(sealed).includes('99887766'), 'cifrado, nunca en claro');
  assert.equal(sealed.find((r) => r.source_ref === slots[1].numero).patient_sealed, null);

  const range = `/staff/saludsystem/busy?from=${day(2)}&to=${day(5)}&professionalId=${fx.professional.id}`;
  const shown = expect(await api(range, { cookie: admin }), 200);
  const withPatient = shown.find((r) => r.ref === slots[0].numero);
  assert.equal(withPatient.patient.name, paciente.nombre);
  assert.equal(withPatient.patient.document, paciente.documento);
  assert.equal(withPatient.patient.phone, paciente.telefono);
  assert.ok(!('sealed' in withPatient));
  assert.equal(shown.find((r) => r.ref === slots[1].numero).patient, undefined);
  const logged = await pool.query("SELECT 1 FROM audit_logs WHERE action = 'CONSULTAR_PACIENTES_SALUDSYSTEM'");
  assert.ok(logged.rowCount >= 1, 'la consulta queda auditada');
  assert.equal((await api(range)).status, 401, 'sin sesión no se ve nada');

  // Apagado: el calendario deja de mostrar datos y lo que llegue ya no se guarda.
  expect(await api('/staff/saludsystem/settings', { method: 'PUT', cookie: admin, body: { patientData: { enabled: false } } }), 200);
  const hidden = expect(await api(range, { cookie: admin }), 200);
  assert.equal(hidden.find((r) => r.ref === slots[0].numero).patient, undefined);
  await syncOnce({ salutis, readSlots: async () => slots });
  assert.equal((await pool.query('SELECT patient_sealed FROM external_busy_slots WHERE source_ref = $1', [slots[0].numero])).rows[0].patient_sealed, null);
  expect(await api('/staff/saludsystem/settings', { method: 'PUT', cookie: admin, body: { patientData: { enabled: true } } }), 200);
  const cfg = await createSalutis({ url: apiBaseUrl(), llave: key }).config();
  const dias = (new Date(`${cfg.hasta.slice(0, 4)}-${cfg.hasta.slice(4, 6)}-${cfg.hasta.slice(6)}T12:00:00Z`) - new Date(`${cfg.desde.slice(0, 4)}-${cfg.desde.slice(4, 6)}-${cfg.desde.slice(6)}T12:00:00Z`)) / 86400000;
  assert.equal(dias, 365, 'el calendario recibe tantos días como la ventana de agendar (365), nunca menos');
  expect(await api('/staff/saludsystem/connector/key', { method: 'DELETE', cookie: admin }), 200);
});

test('la pantalla local exige su clave y no reutiliza secretos hacia otro destino', async () => {
  const saved = { servidor: 'localhost', puerto: 1433, url: 'https://a.example', clave: 'c', llave: 'l' };
  const input = { servidor: 'localhost', usuario: 'u', url: 'https://a.example' };
  assert.equal(mergeConfig(input, saved).llave, 'l');
  assert.throws(() => mergeConfig({ ...input, url: 'https://otro.example' }, saved), /llave/);
  assert.throws(() => mergeConfig({ ...input, servidor: 'otro' }, saved), /clave/);
  assert.throws(() => mergeConfig({ ...input, url: 'http://a.example' }, saved), /https/);

  let port;
  const key = 'a'.repeat(48);
  const panel = createPanel({ key, port: () => port, store: { load: () => saved }, status: () => 'ok', onTest: async () => 'probado', onSave: async () => 'ok' });
  await new Promise((r) => panel.listen(0, '127.0.0.1', r));
  port = panel.address().port;
  const get = (path, headers = {}) => new Promise((resolve) => http.get({ host: '127.0.0.1', port, path, headers }, (res) => {
    let body = ''; res.on('data', (d) => { body += d; }); res.on('end', () => resolve({ status: res.statusCode, body }));
  }));
  assert.equal((await get('/')).status, 403);
  assert.equal((await get(`/?k=${key}`, { host: 'malo.example' })).status, 403);
  const ok = await get(`/?k=${key}`);
  assert.equal(ok.status, 200);
  assert.ok(!ok.body.includes('value="c"') && !ok.body.includes('value="l"'), 'no devuelve secretos');
  panel.close();
});

test('próximas fechas: devuelve solo días con horas, desde el primero disponible', async () => {
  const r = expect(await api(`/catalog/next-availability?specialtyId=${fx.service.id}&siteId=${fx.site.id}`), 200);
  assert.ok(r.days.length > 0 && r.days.length <= 5);
  assert.ok(r.days.every((d) => d.slots.length > 0));
  assert.deepEqual(r.days.map((d) => d.date), r.days.map((d) => d.date).sort());
  expect(await api(`/catalog/next-availability?specialtyId=${fx.service.id}&from=2000-01-01`), 400);
});
