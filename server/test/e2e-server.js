// Servidor para las pruebas de extremo a extremo (Playwright, en web/e2e).
// Levanta un PostgreSQL TEMPORAL, aplica las migraciones, carga los datos ficticios de demostración y sirve
// la API + el build del frontend en un solo puerto. Todo se borra al terminar. Nunca usa DATABASE_URL.
//
// Exclusivo de pruebas: con NODE_ENV=test el canal OTP es la bandeja en memoria, y este archivo expone
// /__e2e/otp para que la prueba lea el código «recibido» (equivale a mirar el teléfono). Esa ruta no existe
// en la aplicación real: solo la agrega este arnés.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { embeddedDatabase } from './support/temp-db.js';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const port = Number(process.env.E2E_PORT || 4310);

if (!process.env.E2E_SKIP_BUILD_CHECK) {
  const fs = await import('node:fs');
  if (!fs.existsSync(path.join(root, '..', 'web', 'dist', 'index.html'))) {
    console.error('Falta el build del frontend: ejecute «npm run build» en web/ antes de las pruebas e2e.');
    process.exit(1);
  }
}

const db = await embeddedDatabase();
if (!db) {
  console.error('Las pruebas e2e necesitan embedded-postgres (npm install en server/).');
  process.exit(1);
}

const env = {
  DATABASE_URL: db.url,
  DB_SSL: 'disable',
  NODE_ENV: 'test',
  JWT_SECRET: 'secreto-exclusivo-de-pruebas-e2e-0123456789abcdef',
  DEMO_MODE: 'true',
  OTP_TEST_PROVIDER: 'true',
  PORTAL_VERIFICATION: 'optional',
  CAPTCHA_MODE: 'off',
  LOG_LEVEL: 'warn',
  PORT: String(port),
};
Object.assign(process.env, env);
// Las pruebas parten SIN fecha mínima para el público (la migración 021 la siembra para producción).
const noMin = ['-e', "const pg=require('pg');const c=new pg.Client({connectionString:process.env.DATABASE_URL});c.connect().then(()=>c.query(\"DELETE FROM settings WHERE key='booking_window'\")).then(()=>c.end())"];
for (const script of ['src/db/migrate.js', 'src/db/seed.js', noMin]) {
  const r = spawnSync(process.execPath, Array.isArray(script) ? script : [script], { cwd: root, env: { ...process.env }, stdio: 'inherit' });
  if (r.status !== 0) {
    await db.stop();
    process.exit(1);
  }
}

// Conversaciones ficticias para la bandeja de WhatsApp (solo en esta base temporal): una en espera de asesor con la ventana de 24 h abierta.
{
  const { pool } = await import('../src/db/pool.js');
  // El semillero reparte los estados al azar y según el día; las pruebas necesitan estos dos siempre iguales.
  for (const [code, status] of [['SOL-000006', 'CONFIRMADA'], ['SOL-000012', 'CANCELADA']]) {
    await pool.query('UPDATE appointments SET status = $2 WHERE code = $1', [code, status]);
  }
  for (const [contact, status, minutes, texts] of [
    ['573000000101', 'ESPERA_ASESOR', 5, ['Hola', '4']],
    ['573000000102', 'BOT', 60, ['Buenas tardes']],
    // Menciona solicitudes del semillero (SOL-000006 confirmada, SOL-000012 cancelada) y un código que no existe.
    ['573000000103', 'BOT', 120, ['Hola, quiero cambiar mi cita. Mi código es sol-000006 y la otra era SOL-000012. SOL-999999 no existe.']],
  ]) {
    const { rows: [c] } = await pool.query(
      `INSERT INTO conversations (contact, status, unread_count, last_message_at, window_expires_at)
       VALUES ($1, $2, $3, now() - ($4 || ' minutes')::interval, now() - ($4 || ' minutes')::interval + interval '24 hours') RETURNING id`,
      [contact, status, texts.length, String(minutes)],
    );
    for (const [i, body] of texts.entries()) {
      await pool.query(
        `INSERT INTO conversation_messages (conversation_id, direction, sender, message_type, body, provider, provider_message_id, created_at)
         VALUES ($1, 'ENTRANTE', 'PACIENTE', 'text', $2, 'e2e', $3, now() - ($4 || ' minutes')::interval + ($5 || ' seconds')::interval)`,
        [c.id, body, `e2e-${contact}-${i}`, String(minutes), String(i)],
      );
    }
  }
}

const express = (await import('express')).default;
const { createApp } = await import('../src/app.js');
const { testOtpInbox } = await import('../src/modules/integrations/otp-channels.js');

const outer = express();
outer.get('/__e2e/otp', (req, res) => {
  const last = testOtpInbox.last(String(req.query.to || ''));
  res.json({ code: last?.code ?? null });
});
outer.use(createApp());
const server = outer.listen(port, '127.0.0.1', () => console.log(`E2E listo en http://127.0.0.1:${port}`));

async function shutdown() {
  server.close();
  const { pool } = await import('../src/db/pool.js');
  await pool.end().catch(() => {});
  await db.stop();
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
