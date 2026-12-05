import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import { config } from './config.js';
import { pool } from './db/pool.js';
import { appliedSchemaVersion, expectedSchemaVersion } from './db/schema-version.js';
import { HttpError } from './lib/errors.js';
import { log, requestLogger } from './lib/logger.js';
import authRoutes from './modules/auth/auth.routes.js';
import catalogRoutes from './modules/catalog/catalog.routes.js';
import publicRoutes from './modules/public/public.routes.js';
import appointmentRoutes from './modules/appointments/appointments.routes.js';
import adminRoutes from './modules/admin/admin.routes.js';
import patientRoutes from './modules/patients/patients.routes.js';
import catalogAdminRoutes from './modules/catalog/catalog-admin.routes.js';
import saludsystemRoutes from './modules/saludsystem/saludsystem.routes.js';
import connectorRoutes from './modules/connector/connector.routes.js';
import webhookRoutes from './modules/communications/webhooks.js';
import communicationRoutes from './modules/communications/communications.routes.js';
import conversationRoutes from './modules/conversations/conversations.routes.js';
import cronRoutes from './modules/communications/cron.routes.js';

// Webhooks de proveedores (Meta, Twilio, Resend): cada ruta lee el cuerpo CRUDO y valida la firma del proveedor antes
// de interpretarlo; por eso van antes del analizador JSON general y fuera de la regla «toda mutación es JSON»
// (Twilio envía formularios). Solo esta ruta tiene la excepción.
export const WEBHOOK_PREFIX = '/api/webhooks';

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  if (process.env.TRUST_PROXY) app.set('trust proxy', trustProxyValue(process.env.TRUST_PROXY));

  app.use(requestLogger);

  // CSP explícita: solo recursos propios. Los estilos en línea los necesita el calendario (FullCalendar).
  // El CAPTCHA (Cloudflare Turnstile), si está activo, necesita su script y su marco.
  const captcha = config.captchaMode === 'required' && !config.captchaTestProvider ? ['https://challenges.cloudflare.com'] : [];
  app.use(helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'", ...captcha],
        frameSrc: ["'self'", ...captcha],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:'],
        connectSrc: ["'self'", ...captcha],
        frameAncestors: ["'none'"],
        formAction: ["'self'"],
        objectSrc: ["'none'"],
      },
    },
    referrerPolicy: { policy: 'no-referrer' }, // el enlace privado del paciente no viaja en la cabecera Referer
  }));

  // Los webhooks van ANTES del analizador JSON: necesitan los bytes exactos para validar la firma.
  app.use(WEBHOOK_PREFIX, webhookRoutes);

  // El conector envía listas de turnos: tiene su propio límite y se autentica con llave (sin cookies).
  app.use('/api/connector', connectorRoutes);

  app.use(express.json({ limit: '20kb' }));
  app.use(cookieParser());

  // CORS: solo el origen del frontend configurado (en desarrollo Vite actúa como proxy y no se necesita).
  app.use('/api', (req, res, next) => {
    const origin = req.get('origin');
    if (origin && origin === config.webOrigin) {
      res.set('Access-Control-Allow-Origin', origin);
      res.set('Access-Control-Allow-Credentials', 'true');
      res.set('Access-Control-Allow-Headers', 'Content-Type');
      res.set('Access-Control-Allow-Methods', 'GET,POST,PATCH,PUT,DELETE');
      if (req.method === 'OPTIONS') return res.status(204).end();
    }
    next();
  });

  // Protección CSRF complementaria a SameSite=Strict: toda mutación debe ser JSON (los webhooks ya se atendieron arriba).
  app.use('/api', (req, _res, next) => {
    if (['POST', 'PATCH', 'PUT', 'DELETE'].includes(req.method) && !req.is('application/json')) {
      return next(new HttpError(415, 'Se requiere Content-Type: application/json'));
    }
    next();
  });

  // Vivo: el proceso responde. Listo: además alcanza la base de datos (lo usan el balanceador y el monitoreo).
  app.get('/api/health', (_req, res) => res.json({ ok: true, service: 'salutis' }));
  app.get('/api/health/ready', async (_req, res) => {
    try {
      await pool.query('SELECT 1');
    } catch {
      return res.status(503).json({ ok: false, db: 'sin conexión' });
    }
    // El esquema de la base debe estar, al menos, al nivel del código. Si el código se publicó ANTES que sus migraciones, fallan
    // el inicio de sesión y otras rutas (columnas inexistentes): esto lo hace visible a la publicación y al monitoreo.
    const expected = expectedSchemaVersion();
    let applied;
    try {
      applied = await appliedSchemaVersion(pool);
    } catch {
      return res.json({ ok: true, db: 'ok', schema: { expected, applied: 'no verificable' } });
    }
    const ok = !expected || (applied !== null && applied >= expected);
    return res.status(ok ? 200 : 503).json({ ok, db: 'ok', schema: { expected, applied, ok } });
  });
  app.use('/api/auth', authRoutes);
  app.use('/api/catalog', catalogRoutes);
  app.use('/api/public', publicRoutes);
  // Los módulos específicos van antes del router general de /api/staff.
  app.use('/api/staff/patients', patientRoutes);
  app.use('/api/staff/catalog', catalogAdminRoutes);
  app.use('/api/staff/saludsystem', saludsystemRoutes);
  app.use('/api/staff/communications', communicationRoutes);
  app.use('/api/staff/conversations', conversationRoutes);
  app.use('/api/staff', appointmentRoutes);
  app.use('/api/admin', adminRoutes);
  app.use('/api/cron', cronRoutes); // solo con CRON_SECRET (Vercel Cron); deshabilitado por omisión
  app.use('/api', (_req, _res, next) => next(new HttpError(404, 'Ruta no encontrada')));

  // Si existe el build del frontend (npm run build), se sirve desde el mismo servidor.
  const webDist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../web/dist');
  if (fs.existsSync(webDist)) {
    app.use(express.static(webDist));
    app.get('/{*ruta}', (_req, res) => res.sendFile(path.join(webDist, 'index.html'))); // sintaxis de Express 5
  }

  // Manejador de errores: nunca expone trazas ni detalles internos al cliente.
  app.use((err, req, res, _next) => {
    if (err instanceof HttpError) {
      return res.status(err.status).json({ error: err.message, details: err.details, code: err.code });
    }
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'JSON inválido' });
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'La petición es demasiado grande' });
    log.error('error_no_controlado', { requestId: req.id, path: req.originalUrl.split('?')[0], error: err });
    res.status(500).json({ error: 'Error interno del servidor', requestId: req.id });
  });

  return app;
}

/** TRUST_PROXY: número de saltos (recomendado), "loopback", lista de redes, o true/false. */
export function trustProxyValue(raw) {
  if (/^\d+$/.test(raw)) return Number(raw);
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  return raw;
}
