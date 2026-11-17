/**
 * Plantillas de mensajes: sustitución de {{variables}} y construcción del HTML de los correos.
 * Los valores se escapan en el HTML; el texto plano de SMS y WhatsApp no se interpreta como marcado.
 */
const VAR = /\{\{\s*([a-z_][a-z0-9_]*)\s*\}\}/gi;

export const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/** Variables que una plantilla usa (en el orden en que aparecen, sin repetir). */
export function usedVariables(text) {
  return [...new Set([...String(text).matchAll(VAR)].map((m) => m[1]))];
}

/** Sustituye las variables. Falla si falta alguna: nunca se envía un mensaje con un hueco o con «{{code}}» a la vista. */
export function renderText(text, variables) {
  const missing = usedVariables(text).filter((v) => variables[v] === undefined || variables[v] === null || variables[v] === '');
  if (missing.length) throw new Error(`Faltan variables de la plantilla: ${missing.join(', ')}`);
  return String(text).replace(VAR, (_m, name) => String(variables[name]).replace(/[\r\n]+/g, ' '));
}

/** HTML del correo: párrafos y saltos de línea, con el nombre de la Clínica. Sin imágenes ni enlaces de seguimiento. */
export function renderEmailHtml(bodyText) {
  const paragraphs = escapeHtml(bodyText).split(/\n{2,}/).map((p) => `<p style="margin:0 0 14px">${p.replace(/\n/g, '<br>')}</p>`).join('');
  return `<!doctype html><html lang="es"><body style="margin:0;padding:24px;background:#f4f6f8;font-family:Segoe UI,Arial,sans-serif;color:#1b2733">`
    + `<div style="max-width:560px;margin:0 auto;background:#fff;border-radius:8px;padding:24px">`
    + `<p style="margin:0 0 18px;font-weight:600;color:#14345c">Clínica Salud Divina de la Costa S.A.S.</p>${paragraphs}`
    + `<p style="margin:18px 0 0;font-size:12px;color:#5a6776">Este mensaje es informativo. No incluye información clínica. Si no esperaba este mensaje, ignórelo.</p>`
    + `</div></body></html>`;
}

const MONTHS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
const WEEKDAYS = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];

/** «lun 23 nov 2026» a partir de una fecha local AAAA-MM-DD (sin zonas horarias: ya viene en hora de Colombia). */
export function formatDateEs(isoDate) {
  const [y, m, d] = isoDate.split('-').map(Number);
  const weekday = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return `${WEEKDAYS[weekday]} ${d} ${MONTHS[m - 1]} ${y}`;
}

/** «14:30» → «2:30 p. m.» */
export function formatTimeEs(hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  const suffix = h >= 12 ? 'p. m.' : 'a. m.';
  return `${h % 12 === 0 ? 12 : h % 12}:${String(m).padStart(2, '0')} ${suffix}`;
}
