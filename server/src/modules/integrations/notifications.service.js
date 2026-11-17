import { config } from '../../config.js';

/**
 * Notificaciones al paciente — patrón "outbox".
 *
 * Cada evento relevante de una solicitud se registra en `notification_outbox` dentro de la misma
 * transacción que el cambio de estado. Ese registro es la cola de la que leerá el agente de
 * notificaciones cuando exista una integración real (WhatsApp Business Platform u otro canal).
 *
 * HOY NO HAY NINGÚN CANAL CONFIGURADO (`NOTIFICATION_PROVIDER=none`): los eventos quedan en
 * estado SIN_CANAL y NO se envía ni se simula ningún mensaje. La interfaz lo muestra así.
 *
 * Para integrar un canal:
 *  1. Implementar un proveedor en PROVIDERS con `send(event) → { ok, error? }`.
 *  2. Configurar NOTIFICATION_PROVIDER. Los eventos nuevos quedarán en PENDIENTE.
 *  3. Un proceso independiente (worker) toma los PENDIENTE, verifica que el paciente otorgó el
 *     consentimiento CONTACTO_NOTIFICACIONES, envía la plantilla aprobada y marca ENVIADO/FALLIDO.
 */
export const NotificationEvent = Object.freeze({
  SOLICITUD_RECIBIDA: 'SOLICITUD_RECIBIDA',
  INFORMACION_SOLICITADA: 'INFORMACION_SOLICITADA',
  CITA_CONFIRMADA: 'CITA_CONFIRMADA',
  CITA_REPROGRAMADA: 'CITA_REPROGRAMADA',
  CITA_CANCELADA: 'CITA_CANCELADA',
  SOLICITUD_RECHAZADA: 'SOLICITUD_RECHAZADA',
  RECORDATORIO: 'RECORDATORIO', // reservado: lo generará el agente de notificaciones
});

/** Proveedores disponibles. Ninguno implementado: no se inventa una integración. */
const PROVIDERS = Object.freeze({});

export function notificationChannelStatus() {
  const provider = PROVIDERS[config.notificationProvider];
  return { provider: config.notificationProvider, configured: Boolean(provider) };
}

export async function enqueueNotification(db, { appointmentId, eventType, payload }) {
  const status = notificationChannelStatus().configured ? 'PENDIENTE' : 'SIN_CANAL';
  await db.query(
    `INSERT INTO notification_outbox (appointment_id, channel, event_type, payload, status)
     VALUES ($1, 'WHATSAPP', $2, $3, $4)`,
    [appointmentId, eventType, JSON.stringify(payload), status],
  );
}
