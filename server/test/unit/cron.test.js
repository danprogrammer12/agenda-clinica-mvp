import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';

process.env.JWT_SECRET ||= 'secreto-exclusivo-de-pruebas-0123456789abcdef';
process.env.DATABASE_URL ||= 'postgresql://sin-uso@127.0.0.1:1/sin-uso';

const { createCronRouter } = await import('../../src/modules/communications/cron.routes.js');

async function serve(opts) {
  const app = express();
  app.use('/api/cron', createCronRouter(opts));
  app.use((err, _req, res, _next) => res.status(500).json({ error: 'interno' }));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  return { url: `http://127.0.0.1:${server.address().port}/api/cron/comunicaciones`, close: () => new Promise((r) => server.close(r)) };
}

const done = { inbound: { processed: 2 }, reminders: { scheduled: 1 }, queue: { processed: 3, texto: 'no sale' } };

test('cron: sin CRON_SECRET queda deshabilitado (503) y no ejecuta nada', async () => {
  let calls = 0;
  const s = await serve({ secret: () => undefined, run: async () => { calls++; return done; } });
  const res = await fetch(s.url, { headers: { authorization: 'Bearer lo-que-sea' } });
  assert.equal(res.status, 503);
  assert.equal(calls, 0);
  await s.close();
});

test('cron: sin cabecera o con secreto incorrecto responde 401 y no ejecuta nada', async () => {
  let calls = 0;
  const s = await serve({ secret: () => 'secreto-correcto', run: async () => { calls++; return done; } });
  assert.equal((await fetch(s.url)).status, 401);
  assert.equal((await fetch(s.url, { headers: { authorization: 'Bearer incorrecto' } })).status, 401);
  assert.equal((await fetch(s.url, { headers: { authorization: 'secreto-correcto' } })).status, 401); // sin «Bearer»
  assert.equal(calls, 0);
  await s.close();
});

test('cron: con el secreto correcto ejecuta una vuelta y devuelve solo contadores numéricos', async () => {
  let calls = 0;
  const s = await serve({ secret: () => 'secreto-correcto', run: async () => { calls++; return done; } });
  const res = await fetch(s.url, { headers: { authorization: 'Bearer secreto-correcto' } });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.deepEqual(body, { ok: true, inbound: { processed: 2 }, reminders: { scheduled: 1 }, queue: { processed: 3 } });
  assert.equal(calls, 1);
  await s.close();
});

test('cron: si la vuelta falla, responde 500 sin detalles internos', async () => {
  const s = await serve({ secret: () => 's', run: async () => { throw new Error('detalle interno'); } });
  const res = await fetch(s.url, { headers: { authorization: 'Bearer s' } });
  assert.equal(res.status, 500);
  assert.ok(!JSON.stringify(await res.json()).includes('detalle interno'));
  await s.close();
});
