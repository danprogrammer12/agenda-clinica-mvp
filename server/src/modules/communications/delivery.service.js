/**
 * Eventos de los proveedores (estados de entrega) y su reflejo en las comunicaciones.
 *
 *  - Cada evento se guarda UNA vez (clave única proveedor + id del evento): un webhook repetido no se procesa dos veces.
 *  - Se aplican en orden y sin retroceder: un «enviado» tardío no deshace un «entregado».
 *  - Si el evento llega antes de que el mensaje se guarde como ENVIADO (el proveedor responde muy rápido), queda
 *    pendiente y se aplica en cuanto el procesador registra el identificador (ver reconcile).
 */

/** Guarda el evento. Devuelve su id, o null si ya existía (duplicado). */
export async function recordEvent(db, { provider, eventId, providerMessageId = null, type, occurredAt = null, error = null, payload }) {
  const { rows } = await db.query(
    `INSERT INTO communication_events (provider, event_id, provider_message_id, event_type, occurred_at, error, payload, applied)
     VALUES ($1,$2,$3,$4,$5,$6,$7, FALSE)
     ON CONFLICT (provider, event_id) DO NOTHING RETURNING id`,
    [provider, eventId, providerMessageId, type, occurredAt, error, JSON.stringify(payload)],
  );
  return rows[0]?.id ?? null;
}

/** Aplica un evento a su comunicación. Devuelve true si encontró el mensaje. */
export async function applyEvent(db, eventId) {
  const { rows: [ev] } = await db.query('SELECT * FROM communication_events WHERE id = $1', [eventId]);
  if (!ev || ev.applied || !ev.provider_message_id) return false;
  const { rows: [c] } = await db.query(
    `SELECT id, channel, recipient, status FROM communications
      WHERE provider = $1 AND provider_message_id = $2 FOR UPDATE`,
    [ev.provider, ev.provider_message_id],
  );
  if (!c) return false; // todavía no se guardó el envío: queda pendiente

  const at = ev.occurred_at ?? new Date();
  if (ev.event_type === 'ENTREGADO' && ['ENVIADO', 'ENTREGADO'].includes(c.status)) {
    await db.query("UPDATE communications SET status = 'ENTREGADO', delivered_at = COALESCE(delivered_at, $2) WHERE id = $1", [c.id, at]);
  } else if (ev.event_type === 'LEIDO' && ['ENVIADO', 'ENTREGADO'].includes(c.status)) {
    await db.query(
      `UPDATE communications SET status = 'ENTREGADO', delivered_at = COALESCE(delivered_at, $2), read_at = COALESCE(read_at, $2) WHERE id = $1`,
      [c.id, at],
    );
  } else if (ev.event_type === 'FALLIDO' && c.status === 'ENVIADO') {
    await db.query("UPDATE communications SET status = 'FALLIDO', failed_at = $2, last_error = left($3, 300) WHERE id = $1", [c.id, at, ev.error ?? 'El proveedor informó que no se pudo entregar']);
  } else if (ev.event_type === 'QUEJA') {
    // El destinatario marcó el correo como no deseado: no se le vuelve a escribir por este canal.
    await db.query(
      'INSERT INTO communication_optouts (channel, recipient, source) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING',
      [c.channel, c.recipient, 'QUEJA_PROVEEDOR'],
    );
  }
  await db.query('UPDATE communication_events SET applied = TRUE, communication_id = $2 WHERE id = $1', [ev.id, c.id]);
  return true;
}

/** Aplica, en orden, los eventos que llegaron antes de que el mensaje quedara registrado. */
export async function reconcile(db, provider, providerMessageId) {
  const { rows } = await db.query(
    `SELECT id FROM communication_events WHERE provider = $1 AND provider_message_id = $2 AND NOT applied
      ORDER BY occurred_at NULLS LAST, id`,
    [provider, providerMessageId],
  );
  for (const r of rows) await applyEvent(db, r.id);
}
