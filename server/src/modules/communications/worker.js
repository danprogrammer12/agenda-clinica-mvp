import { config } from '../../config.js';
import { log } from '../../lib/logger.js';
import { runOnce } from './queue.service.js';

/**
 * Procesador en segundo plano: cada COMMS_POLL_SECONDS crea los recordatorios que correspondan y envía los mensajes
 * pendientes. Se puede ejecutar como proceso aparte (npm run worker, recomendado en producción) o dentro de la API
 * (WORKER_INPROCESS=true). Es seguro con varias instancias: cada mensaje lo toma una sola (SKIP LOCKED).
 */
export function startWorker({ pollSeconds = config.comms.pollSeconds } = {}) {
  let stopped = false;
  let timer;
  let running = Promise.resolve();

  const tick = async () => {
    if (stopped) return;
    try {
      const r = await runOnce();
      if (r.reminders.scheduled || r.queue.processed) log.info('comunicaciones_vuelta', r);
    } catch (err) {
      log.error('comunicaciones_vuelta_fallida', { error: err });
    }
    if (!stopped) timer = setTimeout(() => { running = tick(); }, pollSeconds * 1000);
  };
  running = tick();

  return async function stop() {
    stopped = true;
    clearTimeout(timer);
    await running;
  };
}
