// D38: el público solo ve citas desde una fecha mínima (settings.booking_window); el personal no se ve afectado.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { api, day, expect, fixture, login, ownerPool, request, slotsFor, start, stop } from './helpers.js';

let admin; let fx;
const early = day(5);
const min = day(12);
const late = day(14);

before(async () => {
  await start();
  admin = await login('admin');
  fx = await fixture(admin);
  await ownerPool().query(
    "INSERT INTO settings (key, value) VALUES ('booking_window', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value",
    [JSON.stringify({ minDate: min })]);
});
after(async () => {
  await ownerPool().query("DELETE FROM settings WHERE key = 'booking_window'");
  await stop();
});

test('la disponibilidad pública no ofrece nada antes de la fecha mínima', async () => {
  assert.deepEqual(await slotsFor(fx, early), []);
  assert.ok((await slotsFor(fx, late)).length > 0);
});

test('«próximas fechas» arranca en la fecha mínima, aunque se pida desde antes', async () => {
  const r = expect(await api(`/catalog/next-availability?specialtyId=${fx.service.id}&from=${early}`), 200);
  assert.equal(r.days[0].date, min);
});

test('una solicitud pública antes de la fecha mínima se rechaza; desde ella se acepta', async () => {
  const res = await request(fx, early, '08:00');
  assert.equal(res.status, 400);
  assert.match(JSON.stringify(res.body ?? res), /desde el/);
  expect(await request(fx, late, '08:00'), 201);
});
