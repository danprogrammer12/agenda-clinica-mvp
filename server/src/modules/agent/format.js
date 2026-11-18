export const longDate = (d) => new Intl.DateTimeFormat('es-CO', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${d}T12:00:00Z`));

/** Estado que ve el paciente: «pendiente» nunca se presenta como cita confirmada. */
export const STATUS_TEXT = {
  PENDIENTE: 'pendiente de revisión (todavía no es una cita confirmada)',
  EN_GESTION: 'en revisión por el personal (todavía no es una cita confirmada)',
  INFO_SOLICITADA: 'el personal necesita más información tuya',
  REPROGRAMADA: 'reprogramada: debes reconfirmarla',
  CONFIRMADA: 'confirmada',
};

/** Fecha válida AAAA-MM-DD (rechaza 2026-02-30 y 2026-13-45, que pasan una expresión regular). */
export function isRealDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(`${value}T12:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}
