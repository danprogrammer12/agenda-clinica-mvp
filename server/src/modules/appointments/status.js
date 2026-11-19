/**
 * Estados de una solicitud de cita.
 *
 * Una solicitud enviada por el paciente SIEMPRE nace en PENDIENTE (pendiente de revisión).
 * Solo una acción de un usuario administrativo la convierte en cita CONFIRMADA.
 */
export const Status = Object.freeze({
  PENDIENTE: 'PENDIENTE',                 // Solicitud recibida, pendiente de revisión
  EN_GESTION: 'EN_GESTION',               // Un usuario la tomó y la está revisando
  INFO_SOLICITADA: 'INFO_SOLICITADA',     // Se pidió información adicional al paciente
  CONFIRMADA: 'CONFIRMADA',               // Cita aprobada y confirmada por el personal
  REPROGRAMADA: 'REPROGRAMADA',           // Cambió de fecha/hora; debe reconfirmarse
  REGISTRADA_EN_SALUDSYSTEM12: 'REGISTRADA_EN_SALUDSYSTEM12', // Confirmada y digitada en SaludSystem12
  ATENDIDA: 'ATENDIDA',
  NO_ASISTIO: 'NO_ASISTIO',               // El paciente no se presentó a una cita confirmada
  RECHAZADA: 'RECHAZADA',
  CANCELADA: 'CANCELADA',
});

/** Estados cerrados sin atención (no se muestran como vigentes en agendas). */
export const RELEASED_STATUSES = [Status.CANCELADA, Status.RECHAZADA];
export const RELEASED_SQL = "('CANCELADA','RECHAZADA')";

/**
 * Estados que OCUPAN el turno del profesional: solo citas confirmadas por el personal.
 * Una solicitud pendiente, en revisión, con información solicitada o reprogramada (por reconfirmar)
 * expresa una preferencia y no bloquea el horario.
 * Mantener igual al índice appointments_no_double_booking (migración 004).
 */
export const BLOCKING_STATUSES = ['CONFIRMADA', 'REGISTRADA_EN_SALUDSYSTEM12', 'ATENDIDA'];
export const BLOCKING_SQL = "('CONFIRMADA','REGISTRADA_EN_SALUDSYSTEM12','ATENDIDA')";

/** Estados finales: no admiten más cambios. */
export const FINAL_STATUSES = [Status.CANCELADA, Status.RECHAZADA, Status.ATENDIDA, Status.NO_ASISTIO];
export const FINAL_SQL = "('CANCELADA','RECHAZADA','ATENDIDA','NO_ASISTIO')";

/** Estados vigentes: cuentan como solicitud activa del paciente y admiten acciones. */
export const ACTIVE_STATUSES = Object.values(Status).filter((s) => !FINAL_STATUSES.includes(s));

/** Estados en los que la cita ya fue aprobada por el personal. */
export const CONFIRMED_STATUSES = [Status.CONFIRMADA, Status.REGISTRADA_EN_SALUDSYSTEM12];

/** Estados que aún requieren una acción administrativa. */
export const UNRESOLVED_STATUSES = [Status.PENDIENTE, Status.EN_GESTION, Status.INFO_SOLICITADA, Status.REPROGRAMADA];

/** Máquina de estados: acción → estados de origen permitidos → estado destino. */
export const TRANSITIONS = Object.freeze({
  TOMAR: { from: [Status.PENDIENTE, Status.INFO_SOLICITADA], to: Status.EN_GESTION },
  SOLICITAR_INFO: { from: [Status.PENDIENTE, Status.EN_GESTION], to: Status.INFO_SOLICITADA },
  CONFIRMAR: {
    from: [Status.PENDIENTE, Status.EN_GESTION, Status.INFO_SOLICITADA, Status.REPROGRAMADA],
    to: Status.CONFIRMADA,
  },
  RECHAZAR: { from: [Status.PENDIENTE, Status.EN_GESTION, Status.INFO_SOLICITADA], to: Status.RECHAZADA },
  REPROGRAMAR: { from: ACTIVE_STATUSES, to: Status.REPROGRAMADA },
  CANCELAR: { from: ACTIVE_STATUSES, to: Status.CANCELADA },
  REGISTRAR_SALUDSYSTEM12: { from: [Status.CONFIRMADA], to: Status.REGISTRADA_EN_SALUDSYSTEM12 },
  ATENDER: { from: CONFIRMED_STATUSES, to: Status.ATENDIDA },
  MARCAR_NO_ASISTIO: { from: CONFIRMED_STATUSES, to: Status.NO_ASISTIO },
});

/** Permiso que exige cada acción. */
export const ACTION_PERMISSION = Object.freeze({
  TOMAR: 'appointments:update',
  SOLICITAR_INFO: 'appointments:update',
  CONFIRMAR: 'appointments:confirm',
  RECHAZAR: 'appointments:update',
  REPROGRAMAR: 'appointments:reschedule',
  CANCELAR: 'appointments:cancel',
  REGISTRAR_SALUDSYSTEM12: 'appointments:update',
  ATENDER: 'appointments:attend',
  MARCAR_NO_ASISTIO: 'appointments:mark_absent',
});

export function allowedActions(status) {
  return Object.entries(TRANSITIONS).filter(([, t]) => t.from.includes(status)).map(([action]) => action);
}

/**
 * Reglas para el paciente que gestiona su solicitud desde el enlace privado.
 * Si aún no había sido confirmada, se mueve de horario y sigue PENDIENTE; si ya estaba
 * confirmada queda REPROGRAMADA para que el personal la reconfirme. Nunca queda confirmada sola.
 */
export const PATIENT_TRANSITIONS = Object.freeze({
  REPROGRAMAR: {
    from: ACTIVE_STATUSES,
    to: (current) => (
      [Status.PENDIENTE, Status.EN_GESTION, Status.INFO_SOLICITADA].includes(current) ? Status.PENDIENTE : Status.REPROGRAMADA
    ),
  },
});
