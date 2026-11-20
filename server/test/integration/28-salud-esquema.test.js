// La preparación (/api/health/ready) compara el esquema de la base con el que espera el código: así una publicación del código
// ANTES que sus migraciones se detecta (503) en lugar de descubrirse cuando alguien intenta iniciar sesión.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { api, ownerPool, start, stop } from './helpers.js';
import { expectedSchemaVersion } from '../../src/db/schema-version.js';

before(start);
after(stop);

test('1. Con el esquema al día, la preparación responde 200 e informa las dos versiones', async () => {
  const res = await api('/health/ready');
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.schema.expected, expectedSchemaVersion());
  assert.equal(res.body.schema.applied, expectedSchemaVersion());
  assert.equal(res.body.schema.ok, true);
});

test('2. Si a la base le falta la última migración (código por delante), responde 503 con el detalle; al restaurarla vuelve a 200', async () => {
  const owner = ownerPool();
  const last = expectedSchemaVersion();
  const { rows: [saved] } = await owner.query('SELECT name, applied_at, checksum FROM schema_migrations WHERE name = $1', [last]);
  assert.ok(saved, 'la última migración debe estar aplicada en la base de pruebas');
  await owner.query('DELETE FROM schema_migrations WHERE name = $1', [last]);
  try {
    const res = await api('/health/ready');
    assert.equal(res.status, 503);
    assert.equal(res.body.ok, false);
    assert.equal(res.body.schema.expected, last);
    assert.ok(res.body.schema.applied < last);
  } finally {
    await owner.query('INSERT INTO schema_migrations (name, applied_at, checksum) VALUES ($1,$2,$3)', [saved.name, saved.applied_at, saved.checksum]);
  }
  assert.equal((await api('/health/ready')).status, 200);
});

test('3. Una base más nueva que el código (por ejemplo, tras revertir el código) sigue siendo compatible', async () => {
  const owner = ownerPool();
  await owner.query("INSERT INTO schema_migrations (name, checksum) VALUES ('999_futura_de_prueba.sql', NULL)");
  try {
    assert.equal((await api('/health/ready')).status, 200);
  } finally {
    await owner.query("DELETE FROM schema_migrations WHERE name = '999_futura_de_prueba.sql'");
  }
});
