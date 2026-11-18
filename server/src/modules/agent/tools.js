import { z } from 'zod';
import { assertBookableDate, getAvailability } from '../catalog/availability.service.js';
import { findAlternatives } from '../booking/booking.service.js';
import { matchPatient } from '../conversations/identity.js';
import { isRealDate, longDate, STATUS_TEXT } from './format.js';

/**
 * Herramientas del agente. Principios (el modelo recibe texto de un paciente: se trata como entrada NO confiable):
 *  - Ninguna herramienta confirma, cancela ni modifica citas: «proponer_reserva» solo deja una PROPUESTA; la confirmación
 *    la hace el servidor cuando el paciente responde la palabra fija «CONFIRMO» (ver agent.service.js).
 *  - Todo se valida aquí en el servidor con los mismos cálculos del motor (disponibilidad, ventana de agendamiento).
 *  - Solo lectura de catálogo público (servicios, sedes, profesionales, cupos). No hay acceso a pacientes ni a datos clínicos.
 *  - Una herramienta que no está en esta lista se rechaza.
 */
const date = z.string().refine(isRealDate, 'Fecha AAAA-MM-DD válida'); // rechaza 2026-02-30 y 2026-13-45, que pasan una regex
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Hora HH:MM (24 h)');
const id = z.number().int().positive().max(2147483647); // el máximo evita desbordar la columna INT de la base

const SCHEMAS = {
  consultar_servicios: z.object({}).strict(),
  consultar_sedes: z.object({}).strict(),
  consultar_profesionales: z.object({ specialtyId: id, siteId: id.optional() }).strict(),
  consultar_disponibilidad: z.object({ specialtyId: id, date, siteId: id.optional(), professionalId: id.optional() }).strict(),
  proponer_reserva: z.object({
    documentType: z.string().trim().min(1).max(5),
    documentNumber: z.string().trim().min(4).max(20),
    firstNames: z.string().trim().min(2).max(80),
    lastNames: z.string().trim().min(2).max(80),
    specialtyId: id, siteId: id, professionalId: id, date, time,
  }).strict(),
  consultar_mis_citas: z.object({ documentNumber: z.string().trim().min(4).max(20) }).strict(),
  transferir_a_asesor: z.object({ motivo: z.string().trim().max(200).optional() }).strict(),
};

const fn = (name, description, properties = {}, required = []) => ({
  type: 'function', function: { name, description, parameters: { type: 'object', properties, required, additionalProperties: false } },
});
const num = { type: 'integer' };
const str = { type: 'string' };

export const TOOL_DEFINITIONS = [
  fn('consultar_servicios', 'Lista los servicios odontológicos activos (id, nombre, duración).'),
  fn('consultar_sedes', 'Lista las sedes activas (id, nombre, dirección, teléfono).'),
  fn('consultar_profesionales', 'Profesionales que atienden un servicio, opcionalmente en una sede.', { specialtyId: num, siteId: num }, ['specialtyId']),
  fn('consultar_disponibilidad', 'Horarios libres de un servicio en una fecha (AAAA-MM-DD).', { specialtyId: num, date: str, siteId: num, professionalId: num }, ['specialtyId', 'date']),
  fn('proponer_reserva',
    'Registra una PROPUESTA de cita con los datos que el paciente escribió. No confirma nada: el sistema enviará el resumen y esperará que el paciente responda CONFIRMO. Úsala solo con horario libre verificado y datos completos del paciente.',
    { documentType: str, documentNumber: str, firstNames: str, lastNames: str, specialtyId: num, siteId: num, professionalId: num, date: str, time: str },
    ['documentType', 'documentNumber', 'firstNames', 'lastNames', 'specialtyId', 'siteId', 'professionalId', 'date', 'time']),
  fn('consultar_mis_citas',
    'Consulta las citas y solicitudes activas del paciente que escribe. Pide antes su número de documento. El sistema valida la identidad y le envía el detalle al paciente; tú solo recibes si fue posible. No puedes ver ni repetir los datos de las citas.',
    { documentNumber: str }, ['documentNumber']),
  fn('transferir_a_asesor', 'Pasa la conversación a una persona. Úsala si el paciente lo pide, si hay dudas de identidad, o para cambiar o cancelar citas.', { motivo: str }),
];

/** Ejecuta una herramienta. Devuelve siempre un objeto serializable; los errores salen como { error } para que el modelo se corrija. */
export async function runTool(name, rawArgs, ctx) {
  const schema = SCHEMAS[name];
  if (!schema) return { error: 'Herramienta no disponible.' };
  let args;
  try { args = schema.parse(rawArgs ?? {}); } catch (e) { return { error: `Parámetros inválidos: ${e.issues?.map((i) => `${i.path.join('.')} ${i.message}`).join('; ') ?? e.message}` }; }
  const { db } = ctx;

  if (name === 'consultar_servicios') {
    const { rows } = await db.query('SELECT id, name, slot_minutes AS "minutes" FROM specialties WHERE active ORDER BY name LIMIT 20');
    return { servicios: rows };
  }
  if (name === 'consultar_sedes') {
    const { rows } = await db.query('SELECT id, name, address, city, phone FROM sites WHERE active ORDER BY name LIMIT 10');
    return { sedes: rows };
  }
  if (name === 'consultar_profesionales') {
    const { rows } = await db.query(
      `SELECT p.id, p.full_name AS name FROM professionals p
        JOIN professional_services ps ON ps.professional_id = p.id AND ps.specialty_id = $1
       WHERE p.active AND ($2::int IS NULL OR EXISTS (SELECT 1 FROM professional_sites s WHERE s.professional_id = p.id AND s.site_id = $2))
       ORDER BY p.full_name LIMIT 20`,
      [args.specialtyId, args.siteId ?? null],
    );
    return { profesionales: rows };
  }
  if (name === 'consultar_disponibilidad') {
    try { assertBookableDate(args.date); } catch (e) { return { error: e.message }; }
    const slots = await getAvailability({ specialtyId: args.specialtyId, siteId: args.siteId ?? null, professionalId: args.professionalId ?? null, date: args.date }, db);
    return { fecha: args.date, horarios: slots.slice(0, 12).map((s) => ({ time: s.time, professionalId: s.professionalId, professional: s.professionalName, siteId: s.siteId, site: s.siteName })), hayMas: slots.length > 12 };
  }
  if (name === 'proponer_reserva') {
    try { assertBookableDate(args.date); } catch (e) { return { error: e.message }; }
    const slots = await getAvailability({ specialtyId: args.specialtyId, siteId: args.siteId, professionalId: args.professionalId, date: args.date }, db);
    const slot = slots.find((s) => s.time === args.time && s.professionalId === args.professionalId && s.siteId === args.siteId);
    if (!slot) {
      const alternatives = await findAlternatives({ specialtyId: args.specialtyId, siteId: args.siteId, professionalId: args.professionalId, date: args.date, time: args.time, limit: 3 });
      return { error: 'Ese horario no está disponible. No se registró ninguna propuesta.', alternativas: alternatives.map((s) => ({ date: s.date, time: s.time, professionalId: s.professionalId })) };
    }
    const { rows: [svc] } = await db.query('SELECT name FROM specialties WHERE id = $1', [args.specialtyId]);
    ctx.proposal = { ...args, serviceName: svc?.name ?? '', siteName: slot.siteName, professionalName: slot.professionalName };
    return { ok: true, mensaje: 'Propuesta registrada. El sistema enviará el resumen al paciente. No escribas que la cita está confirmada.' };
  }
  if (name === 'consultar_mis_citas') {
    // La identidad la decide el servidor, nunca el modelo: teléfono confirmado del chat (exactamente un paciente) + su documento.
    const norm = (v) => String(v ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
    const patient = await matchPatient(db, ctx.conv.contact);
    if (!patient || norm(patient.document_number) !== norm(args.documentNumber)) {
      // Mismo mensaje en todos los casos: no revela si el documento existe ni de quién es.
      ctx.directReply = 'No pude validar tu identidad con este número y ese documento, así que no puedo mostrarte información de citas. Escribe 4 para que un asesor te ayude.';
      ctx.audit = { action: 'AGENTE_CONSULTA_CITAS_RECHAZADA', detail: {} };
      return { ok: false };
    }
    const { rows } = await db.query(
      `SELECT a.code, a.status, to_char(a.start_at AT TIME ZONE 'America/Bogota', 'YYYY-MM-DD') AS date,
              to_char(a.start_at AT TIME ZONE 'America/Bogota', 'HH24:MI') AS time,
              s.name AS service, si.name AS site, p.full_name AS professional
         FROM appointments a
         JOIN specialties s ON s.id = a.specialty_id
         LEFT JOIN sites si ON si.id = a.site_id
         JOIN professionals p ON p.id = a.professional_id
        WHERE a.patient_id = $1 AND a.status = ANY($2::text[]) AND a.start_at >= now() - interval '1 day'
        ORDER BY a.start_at LIMIT 5`,
      [patient.id, Object.keys(STATUS_TEXT)],
    );
    // El detalle lo arma el servidor y va directo al paciente: el modelo solo sabe cuántas hay (menos datos personales hacia OpenAI
    // y sin posibilidad de que cambie un estado o invente una cita).
    ctx.directReply = rows.length
      ? `Estas son tus citas y solicitudes activas:\n${rows.map((r) => `• ${r.code} · ${r.service}${r.site ? ` · ${r.site}` : ''}\n  ${longDate(r.date)}, ${r.time} · ${r.professional}\n  Estado: ${STATUS_TEXT[r.status]}`).join('\n')}\nPara cambiar o cancelar una cita escribe 4 y un asesor te ayuda.`
      : 'No encontré citas ni solicitudes activas a tu nombre. Si quieres pedir una, dime qué servicio necesitas.';
    ctx.audit = { action: 'AGENTE_CONSULTA_CITAS', detail: { cantidad: rows.length } };
    return { ok: true, cantidad: rows.length };
  }
  if (name === 'transferir_a_asesor') {
    ctx.transfer = args.motivo || 'Solicitud del paciente';
    return { ok: true };
  }
  return { error: 'Herramienta no disponible.' };
}
