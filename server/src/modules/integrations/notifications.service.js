import crypto from 'node:crypto';
import { configuredChannels } from '../communications/providers.js';
import { enqueueEvent } from '../communications/queue.service.js';

/**
 * Notificaciones al paciente por eventos de sus citas.
 *
 * Cada evento relevante crea, dentro de la MISMA transacción que el cambio de estado, un mensaje por canal automático en
 * la cola de comunicaciones (ver communications/queue.service.js). La cola decide el estado real de cada mensaje:
 * PENDIENTE (se enviará), SIN_CANAL (el canal no tiene credenciales: no se envía nada), OMITIDO (sin destinatario,
 * sin autorización de contacto, sin plantilla o con baja). Nada se marca como enviado sin la aceptación del proveedor.
 */
export const NotificationEvent = Object.freeze({
  SOLICITUD_RECIBIDA: 'SOLICITUD_RECIBIDA',
  INFORMACION_SOLICITADA: 'INFORMACION_SOLICITADA',
  CITA_CONFIRMADA: 'CITA_CONFIRMADA',
  CITA_REPROGRAMADA: 'CITA_REPROGRAMADA',
  CITA_CANCELADA: 'CITA_CANCELADA',
  SOLICITUD_RECHAZADA: 'SOLICITUD_RECHAZADA',
  RECORDATORIO: 'RECORDATORIO', // lo genera el procesador según los ajustes (horas antes de la cita)
});

/** Canales con credenciales configuradas en este servidor. No implica que se hayan probado contra el proveedor. */
export function notificationChannelStatus() {
  const channels = configuredChannels();
  return { configured: channels.length > 0, channels };
}

/** Un mensaje por canal automático. Cada llamada es un evento nuevo (no se deduplica: la transacción ya lo garantiza). */
export async function enqueueNotification(db, { appointmentId, eventType }) {
  return enqueueEvent(db, { appointmentId, eventType, discriminator: `${Date.now()}:${crypto.randomUUID()}` });
}
