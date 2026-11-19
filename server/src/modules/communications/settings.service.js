import { query } from '../../db/pool.js';
import { badRequest } from '../../lib/errors.js';
import { validateWhatsappContact, WHATSAPP_CONTACT_DEFAULT } from './whatsapp-contact.js';

/**
 * Ajustes administrables de las comunicaciones (tabla settings). Se validan al guardar: un valor inválido
 * nunca llega a la base de datos.
 */
const CHANNELS = ['WHATSAPP', 'SMS', 'EMAIL'];
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

const VALIDATORS = {
  reminder_hours: (v) => {
    if (!Array.isArray(v) || v.length > 4 || !v.every((h) => Number.isInteger(h) && h >= 1 && h <= 168)) {
      throw badRequest('reminder_hours: hasta 4 valores enteros entre 1 y 168 (horas antes de la cita)');
    }
    return [...new Set(v)].sort((a, b) => b - a);
  },
  auto_channels: (v) => {
    if (!Array.isArray(v) || v.length > 3 || !v.every((c) => CHANNELS.includes(c))) {
      throw badRequest('auto_channels: lista de WHATSAPP, SMS o EMAIL');
    }
    return [...new Set(v)];
  },
  quiet_hours: (v) => {
    if (!v || !HHMM.test(v.start ?? '') || !HHMM.test(v.end ?? '')) throw badRequest('quiet_hours: {start, end} en formato HH:MM');
    return { start: v.start, end: v.end };
  },
  // Canal público de atención por WhatsApp (número al que escribe el paciente). Ver whatsapp-contact.js.
  whatsapp_contact: validateWhatsappContact,
};

export const SETTING_KEYS = Object.keys(VALIDATORS);

const DEFAULTS = { reminder_hours: [24, 2], auto_channels: ['WHATSAPP'], quiet_hours: { start: '21:00', end: '07:00' }, whatsapp_contact: WHATSAPP_CONTACT_DEFAULT };

/** Lee todos los ajustes (con `db` si se está dentro de una transacción). */
export async function getSettings(db = { query }) {
  const { rows } = await db.query('SELECT key, value FROM settings WHERE key = ANY($1)', [SETTING_KEYS]);
  return { ...DEFAULTS, ...Object.fromEntries(rows.map((r) => [r.key, r.value])) };
}

export async function updateSettings(patch, userId, db = { query }) {
  const entries = Object.entries(patch);
  if (!entries.length) throw badRequest('Nada que actualizar');
  for (const [key, value] of entries) {
    if (!VALIDATORS[key]) throw badRequest(`Ajuste desconocido: ${key}`);
    const clean = VALIDATORS[key](value);
    await db.query(
      `INSERT INTO settings (key, value, updated_by, updated_at) VALUES ($1, $2, $3, now())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`,
      [key, JSON.stringify(clean), userId],
    );
  }
  return getSettings(db);
}

/** ¿La hora local (HH:MM, Colombia) cae dentro del rango de silencio? Admite rangos que cruzan la medianoche. */
export function inQuietHours(hhmm, quiet) {
  const { start, end } = quiet;
  if (start === end) return false;
  return start < end ? hhmm >= start && hhmm < end : hhmm >= start || hhmm < end;
}
