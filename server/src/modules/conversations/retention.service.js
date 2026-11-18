import { config } from '../../config.js';
import { withTransaction } from '../../db/pool.js';
import { audit } from '../audit/audit.service.js';

/**
 * Política de retención de conversaciones de WhatsApp (y, con ellas, de la memoria del agente: el agente solo lee los últimos
 * mensajes de la conversación abierta, así que borrar la conversación borra su memoria).
 *
 * `CONVERSATION_RETENTION_DAYS` = 0 (por defecto) DESACTIVA la depuración: la Clínica todavía no definió el plazo.
 * Con N > 0 se depuran las conversaciones CERRADAS hace más de N días. Se elimina TODO rastro del texto, no solo la conversación:
 *  - los mensajes de la conversación;
 *  - el texto, el destinatario y la respuesta del proveedor de los mensajes salientes (`communications`, que se conservan
 *    sin contenido para las estadísticas de envío);
 *  - la carga cruda de los eventos de Meta (`communication_events.payload`), que incluye el texto del paciente y su número.
 * La bitácora solo registra cantidades, nunca contenido.
 */
const SYSTEM_REQ = { ip: null, user: null };
const REDACTED = '[eliminado por la política de retención]';

/**
 * La API (rol de mínimo privilegio) NO puede borrar estas tablas: la depuración es un procedimiento administrativo que se ejecuta
 * con las credenciales del propietario (`npm run db:purge-conversations`, programable con el cron del servidor).
 * `transaction` permite inyectar otra forma de abrir la transacción (las pruebas usan la conexión del propietario).
 */
export async function purgeConversations({ days = config.retention.conversationDays, batch = 200, transaction = withTransaction } = {}) {
  if (!days) return { enabled: false, conversations: 0, messages: 0, events: 0 };
  return transaction(async (db) => {
    const { rows: convs } = await db.query(
      `SELECT id, contact FROM conversations
        WHERE status = 'CERRADA' AND closed_at < now() - make_interval(days => $1)
        ORDER BY closed_at LIMIT $2 FOR UPDATE SKIP LOCKED`,
      [days, batch],
    );
    if (!convs.length) return { enabled: true, conversations: 0, messages: 0, events: 0 };
    const ids = convs.map((c) => c.id);
    const digits = [...new Set(convs.map((c) => String(c.contact).replace(/\D/g, '')))];

    const { rows: comms } = await db.query(
      'SELECT DISTINCT communication_id AS id FROM conversation_messages WHERE conversation_id = ANY($1::bigint[]) AND communication_id IS NOT NULL', [ids],
    );
    const commIds = comms.map((c) => c.id);

    // Eventos de estado de los mensajes salientes y mensajes entrantes (anteriores al plazo) de estos números.
    const events = await db.query(
      `UPDATE communication_events SET payload = '{"redacted":true}'::jsonb
        WHERE payload <> '{"redacted":true}'::jsonb AND (
              communication_id = ANY($1::bigint[])
           OR (event_type = 'ENTRANTE' AND applied AND created_at < now() - make_interval(days => $3)
               AND regexp_replace(COALESCE(payload->>'from', ''), '\\D', '', 'g') = ANY($2::text[])))`,
      [commIds, digits, days],
    );
    await db.query(
      `UPDATE communications SET body = $2::text, body_html = NULL, subject = NULL, recipient = $2::text, variables = '{}'::jsonb, provider_response = NULL
        WHERE id = ANY($1::bigint[])`,
      [commIds, REDACTED],
    );
    const msgs = await db.query('DELETE FROM conversation_messages WHERE conversation_id = ANY($1::bigint[])', [ids]);
    await db.query('DELETE FROM conversations WHERE id = ANY($1::bigint[])', [ids]);

    const result = { enabled: true, conversations: ids.length, messages: msgs.rowCount, events: events.rowCount };
    await audit(SYSTEM_REQ, { action: 'DEPURAR_CONVERSACIONES', module: 'whatsapp', entity: 'conversation', entityId: null, detail: { dias: days, ...result } }, db);
    return result;
  });
}
