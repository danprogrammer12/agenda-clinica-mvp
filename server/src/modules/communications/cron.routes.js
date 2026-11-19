import crypto from 'node:crypto';
import { Router } from 'express';
import { log } from '../../lib/logger.js';
import { runOnce } from './queue.service.js';

/**
 * Disparador del procesador de comunicaciones para plataformas sin proceso permanente (Vercel Cron).
 * En un servidor tradicional no se usa: ahí corre `npm run worker` o WORKER_INPROCESS=true.
 *
 * Seguridad: solo responde si existe CRON_SECRET y la petición trae `Authorization: Bearer <CRON_SECRET>`
 * (Vercel lo envía solo cuando la variable está definida en el proyecto). Sin secreto configurado queda DESHABILITADO (503).
 * No devuelve datos de pacientes: solo contadores.
 */
const digest = (value) => crypto.createHash('sha256').update(String(value)).digest();

export function createCronRouter({ run = runOnce, secret = () => process.env.CRON_SECRET } = {}) {
  const router = Router();

  router.get('/comunicaciones', async (req, res, next) => {
    const expected = secret();
    if (!expected) return res.status(503).json({ error: 'Tarea programada deshabilitada: falta CRON_SECRET' });
    const header = req.get('authorization') || '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : '';
    // Comparación en tiempo constante sobre resúmenes de igual longitud.
    if (!token || !crypto.timingSafeEqual(digest(token), digest(expected))) {
      return res.status(401).json({ error: 'No autorizado' });
    }
    try {
      const r = await run();
      const count = (x) => (x && typeof x === 'object' ? Object.fromEntries(Object.entries(x).filter(([, v]) => typeof v === 'number')) : {});
      log.info('cron_comunicaciones', { inbound: count(r.inbound), reminders: count(r.reminders), queue: count(r.queue) });
      res.json({ ok: true, inbound: count(r.inbound), reminders: count(r.reminders), queue: count(r.queue) });
    } catch (err) {
      next(err);
    }
  });

  return router;
}

export default createCronRouter();
