// Exportación CSV de citas: permisos, alcance por sede, datos ocultos, fórmulas y auditoría.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { api, day, expect, fixture, login, PASSWORD, patient, pool, request, start, stop } from './helpers.js';

const tag = Date.now().toString(36);
let boss;
let A; let B;
let sentA; let sentB; let personA;
const c = {};

async function makeUser(name, profiles, scopes) {
  const username = `qa30_${name}_${tag}`;
  expect(await api('/admin/users', { method: 'POST', cookie: boss, body: { username, fullName: `QA ${name}`, password: PASSWORD, profiles, scopes } }), 201);
  return login(username);
}

before(async () => {
  await start();
  boss = await login('admin');
  // Nombre de servicio que Excel interpretaría como fórmula.
  const name = `=HIPERVINCULO("x") ${tag}`;
  const { id } = expect(await api('/staff/catalog/services', { method: 'POST', cookie: boss, body: { name, slotMinutes: 30 } }), 201);
  A = await fixture(boss, { service: { id, name } });
  B = await fixture(boss, { service: A.service });
  personA = patient();
  sentA = expect(await request(A, day(5), '08:00', personA), 201);
  sentB = expect(await request(B, day(6), '08:00'), 201);
  c.recepA = await makeUser('recepa', ['ADMISIONISTA'], [{ type: 'SEDE', siteId: A.site.id }]);
  c.consultaA = await makeUser('consultaa', ['CONSULTA'], [{ type: 'SEDE', siteId: A.site.id }]);
});
after(stop);

const exportCsv = (cookie, query = '') => api(`/staff/appointments/export?specialtyId=${A.service.id}${query}`, { cookie });

test('exporta solo lo del alcance, con las cabeceras de descarga y sin fórmulas', async () => {
  const res = await exportCsv(c.recepA);
  const csv = expect(res, 200);
  assert.match(res.headers.get('content-type'), /^text\/csv/);
  assert.match(res.headers.get('content-disposition'), /^attachment; filename="citas-\d{4}-\d{2}-\d{2}\.csv"$/);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.equal(res.headers.get('x-export-truncated'), 'false');
  assert.ok(csv.includes(sentA.code));
  assert.ok(!csv.includes(sentB.code), 'la otra sede no se exporta, ni pidiéndola');
  assert.ok(!expect(await exportCsv(c.recepA, `&siteId=${B.site.id}`), 200).includes(sentB.code));
  assert.ok(csv.includes(`"'=HIPERVINCULO(""x"") ${tag}"`));
  assert.ok(csv.includes(personA.documentNumber));
  assert.ok(!csv.includes(personA.email), 'el correo no se exporta');

  const all = expect(await exportCsv(boss), 200);
  assert.ok(all.includes(sentA.code) && all.includes(sentB.code));
});

test('sin permiso sobre pacientes el documento sale enmascarado y sin teléfono', async () => {
  const csv = expect(await exportCsv(c.consultaA), 200);
  assert.ok(csv.includes(sentA.code));
  assert.ok(!csv.includes(personA.documentNumber));
  assert.ok(!csv.includes(personA.phone));
  assert.ok(csv.includes(`••••${personA.documentNumber.slice(-3)}`));
});

test('sin sesión o sin reportes no se exporta', async () => {
  assert.equal((await api('/staff/appointments/export')).status, 401);
  assert.equal((await exportCsv(await login('profesional'))).status, 403);
});

test('la exportación queda auditada sin guardar el texto buscado ni los datos', async () => {
  expect(await exportCsv(boss, `&q=${personA.documentNumber}`), 200);
  const { rows } = await pool.query(`SELECT detail FROM audit_logs WHERE action = 'EXPORTAR_CITAS' ORDER BY id DESC LIMIT 1`);
  assert.equal(rows[0].detail.filas, 1);
  assert.equal(rows[0].detail.conBusqueda, true);
  assert.ok(!JSON.stringify(rows[0].detail).includes(personA.documentNumber));
});
