// Registro en lote de festivos: cierra la agenda, omite repetidos, respeta alcance y es todo o nada.
// Las fechas son relativas a hoy (ficticias): no representan ningún calendario real.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { api, day, expect, fixture, login, PASSWORD, request, slotsFor, start, stop } from './helpers.js';

const tag = Date.now().toString(36);
let boss; let A; let coordA;

before(async () => {
  await start();
  boss = await login('admin');
  A = await fixture(boss);
  const username = `qa31_coord_${tag}`;
  expect(await api('/admin/users', { method: 'POST', cookie: boss, body: { username, fullName: 'QA coord', password: PASSWORD, profiles: ['COORDINADOR'], scopes: [{ type: 'SEDE', siteId: A.site.id }] } }), 201);
  coordA = await login(username);
});
after(stop);

const post = (cookie, body) => api('/staff/catalog/exceptions/holidays', { method: 'POST', cookie, body });

test('registra varias fechas de una sede, cierra esos días y omite las ya registradas', async () => {
  expect(await request(A, day(8), '08:00'), 201);
  const items = [{ date: day(8), reason: 'Festivo ficticio' }, { date: day(10) }, { date: day(10) }];
  const first = expect(await post(coordA, { siteId: A.site.id, items }), 201);
  assert.deepEqual(first, { created: 2, skipped: 0, affectedAppointments: 1 });
  assert.deepEqual(await slotsFor(A, day(8)), []);
  assert.deepEqual(await slotsFor(A, day(10)), []);
  assert.ok((await slotsFor(A, day(9))).length > 0);
  assert.deepEqual(expect(await post(coordA, { siteId: A.site.id, items }), 201), { created: 0, skipped: 2, affectedAppointments: 0 });
});

test('con alcance de una sede no crea cierres generales ni de otra sede, y sin permiso nada', async () => {
  const other = await fixture(boss);
  const items = [{ date: day(12) }];
  assert.equal((await post(coordA, { items })).status, 404);
  assert.equal((await post(coordA, { siteId: other.site.id, items })).status, 404);
  assert.equal((await post(await login('consulta'), { siteId: A.site.id, items })).status, 403);
  assert.ok((await slotsFor(A, day(12))).length > 0);
});

test('una fecha inválida rechaza todo el lote', async () => {
  const res = await post(coordA, { siteId: A.site.id, items: [{ date: day(14) }, { date: '2030-02-31' }] });
  assert.equal(res.status, 400);
  assert.ok((await slotsFor(A, day(14))).length > 0);
});
