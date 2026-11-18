// Depuración de conversaciones de WhatsApp según CONVERSATION_RETENTION_DAYS (0 = desactivada).
// Se ejecuta con las credenciales del PROPIETARIO (DATABASE_ADMIN_URL): la API, con su rol de mínimo privilegio, no puede borrar historial.
// Uso:  npm run db:purge-conversations        (se puede programar con el cron del servidor, p. ej. una vez al día)
// Solo se registran cantidades en la bitácora; nunca contenido.
import './use-admin.js';
import { config } from '../config.js';
import { pool } from './pool.js';
import { purgeConversations } from '../modules/conversations/retention.service.js';

try {
  if (!config.retention.conversationDays) {
    console.log('Retención desactivada (CONVERSATION_RETENTION_DAYS = 0): no se borró nada. Defina el plazo con la Clínica antes de activarla.');
  } else {
    let total = { conversations: 0, messages: 0, events: 0 };
    for (;;) { // por lotes, hasta que no queden conversaciones vencidas
      const r = await purgeConversations();
      if (!r.conversations) break;
      total = { conversations: total.conversations + r.conversations, messages: total.messages + r.messages, events: total.events + r.events };
    }
    console.log(`Depuración terminada (plazo ${config.retention.conversationDays} días):`, total);
  }
} catch (err) {
  console.error('La depuración falló:', err.message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
