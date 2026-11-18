export const TZ = 'America/Bogota';

// Estados de una solicitud. `color` se usa en el calendario; `tone` en las etiquetas.
// Colores del calendario (texto blanco encima): todos con contraste >= 4.5:1. Rediseño 2026-11-18.
// Una solicitud PENDIENTE nunca se presenta como cita confirmada.
export const STATUS = {
  PENDIENTE: { label: 'Pendiente de revisión', short: 'Pendiente', tone: 'orange', color: '#a85400' },
  EN_GESTION: { label: 'En revisión', short: 'En revisión', tone: 'blue', color: '#1f5fae' },
  INFO_SOLICITADA: { label: 'Información solicitada', short: 'Info. solicitada', tone: 'violet', color: '#6b4aa0' },
  CONFIRMADA: { label: 'Confirmada', short: 'Confirmada', tone: 'green', color: '#0b7a26' },
  REPROGRAMADA: { label: 'Reprogramada', short: 'Reprogramada', tone: 'teal', color: '#0e6f78' },
  REGISTRADA_EN_SALUDSYSTEM12: { label: 'Confirmada · en SaludSystem12', short: 'En SaludSystem12', tone: 'navy', color: '#04236b' },
  ATENDIDA: { label: 'Atendida', short: 'Atendida', tone: 'slate', color: '#4f5f73' },
  NO_ASISTIO: { label: 'No asistió', short: 'No asistió', tone: 'gray', color: '#6e6259' },
  RECHAZADA: { label: 'Rechazada', short: 'Rechazada', tone: 'red', color: '#b42318' },
  CANCELADA: { label: 'Cancelada', short: 'Cancelada', tone: 'gray', color: '#6b7585' },
};

/** Estados que aún requieren una acción del personal. */
export const UNRESOLVED = ['PENDIENTE', 'EN_GESTION', 'INFO_SOLICITADA', 'REPROGRAMADA'];

export const ACTION_LABEL = {
  CREAR: 'Solicitud recibida',
  TOMAR: 'Tomada para revisión',
  SOLICITAR_INFO: 'Información solicitada al paciente',
  CONFIRMAR: 'Cita confirmada',
  RECHAZAR: 'Solicitud rechazada',
  REPROGRAMAR: 'Cita reprogramada',
  CANCELAR: 'Cita cancelada',
  ATENDER: 'Cita atendida',
  MARCAR_NO_ASISTIO: 'El paciente no asistió',
  REGISTRAR_SALUDSYSTEM12: 'Registrada en SaludSystem12',
  OBSERVACION: 'Observación',
};

export const NOTIFICATION_LABEL = {
  SOLICITUD_RECIBIDA: 'Solicitud recibida',
  INFORMACION_SOLICITADA: 'Información solicitada',
  CITA_CONFIRMADA: 'Cita confirmada',
  CITA_REPROGRAMADA: 'Cambio de horario',
  CITA_CANCELADA: 'Cancelación',
  SOLICITUD_RECHAZADA: 'Solicitud rechazada',
  RECORDATORIO: 'Recordatorio',
};

export const NOTIFICATION_STATUS = {
  SIN_CANAL: 'No enviada: sin canal configurado',
  OMITIDO: 'No enviada: no corresponde enviarla',
  PENDIENTE: 'En cola',
  PROCESANDO: 'Enviándose',
  REINTENTO: 'Reintentando',
  ENVIADO: 'Aceptada por el proveedor',
  ENTREGADO: 'Entregada',
  FALLIDO: 'Falló el envío',
};

export const CHANNEL_NAME = { WHATSAPP: 'WhatsApp', SMS: 'SMS', EMAIL: 'Correo' };

export const DOC_TYPES = [
  ['CC', 'Cédula de ciudadanía'],
  ['TI', 'Tarjeta de identidad'],
  ['CE', 'Cédula de extranjería'],
  ['PA', 'Pasaporte'],
  ['RC', 'Registro civil'],
  ['PT', 'Permiso por protección temporal'],
];

export const WEEKDAYS = ['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado', 'Domingo']; // índice = día ISO - 1

export const EXCEPTION_KIND = {
  FESTIVO: 'Festivo',
  NO_LABORABLE: 'Día no laborable',
  BLOQUEO: 'Bloqueo de agenda',
  AUSENCIA: 'Ausencia de profesional',
  APERTURA_EXTRA: 'Apertura extraordinaria',
};

const fmt = (opts) => new Intl.DateTimeFormat('es-CO', { timeZone: TZ, ...opts });
const dateTimeF = fmt({ day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
const dateF = fmt({ weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' });
const timeF = fmt({ hour: '2-digit', minute: '2-digit', hour12: false });
const isoDateF = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });

export const fmtDateTime = (v) => (v ? dateTimeF.format(new Date(v)) : '—');
export const fmtDate = (v) => (v ? dateF.format(new Date(v)) : '—');
export const fmtTime = (v) => (v ? timeF.format(new Date(v)) : '—');

/** Fecha local de Bogotá en formato YYYY-MM-DD. */
export const isoDate = (d = new Date()) => isoDateF.format(new Date(d));

export function addDays(date, n) {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** "2026-10-02" → "vie 02 oct" (fecha pura, sin conversión de zona). */
export function fmtPlainDate(date, opts = { weekday: 'short', day: '2-digit', month: 'short' }) {
  return new Intl.DateTimeFormat('es-CO', { timeZone: 'UTC', ...opts }).format(new Date(`${date}T12:00:00Z`));
}

export const LONG_DATE = { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' };

/** "08:00" → "8:00 a. m." para el portal del paciente. */
export function fmtClock(time) {
  const [h, m] = time.split(':').map(Number);
  return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'a. m.' : 'p. m.'}`;
}

export const minutesLabel = (min) => (min >= 60 && min % 60 === 0 ? `${min / 60} h` : `${min} min`);
