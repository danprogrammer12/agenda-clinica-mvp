import { z } from 'zod';
import { config } from '../../config.js';
import { assertPublicDate, getAvailability } from '../catalog/availability.service.js';
import { findAlternatives } from '../booking/booking.service.js';
import { matchPatient } from '../conversations/identity.js';
import { isRealDate, longDate, STATUS_TEXT } from './format.js';
import { composeReply, FIELDS, REPLY_KINDS } from './messages.js';

/**
 * Herramientas del agente. El texto del paciente es entrada NO confiable para un modelo con herramientas, así que:
 *  - Hay dos clases. Las de DATOS (consultar_*) devuelven información al modelo. Las TERMINALES cierran el turno y fijan la ÚNICA
 *    salida hacia el paciente: `responder` (plantilla de una lista cerrada; el texto lo redacta el servidor), `proponer_reserva`
 *    (solo deja una propuesta), `consultar_mis_citas` (el servidor valida la identidad y arma el detalle) y `transferir_a_asesor`.
 *  - Ninguna confirma, cancela ni modifica citas. La confirmación la hace el servidor con la palabra fija «CONFIRMO» (agent.service.js).
 *  - Todo se valida aquí con los mismos cálculos del motor. Solo lectura de catálogo público; no hay datos clínicos.
 *  - Una herramienta que no está en esta lista se rechaza. Hay tope de herramientas por mensaje y las llamadas idénticas se memorizan.
 * Las herramientas corren FUERA de la transacción de la conversación: `ctx.db` es una conexión de lectura aparte.
 */
const date = z.string().refine(isRealDate, 'Fecha AAAA-MM-DD válida'); // rechaza 2026-02-30 y 2026-13-45, que pasan una regex
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Hora HH:MM (24 h)');
const id = z.number().int().positive().max(2147483647); // el máximo evita desbordar la columna INT de la base

const SCHEMAS = {
  consultar_servicios: z.object({}).strict(),
  consultar_sedes: z.object({}).strict(),
  consultar_profesionales: z.object({ specialtyId: id, siteId: id.optional() }).strict(),
  consultar_disponibilidad: z.object({ specialtyId: id, date, siteId: id.optional(), professionalId: id.optional() }).strict(),
  responder: z.object({
    mensaje: z.enum(REPLY_KINDS),
    campos: z.array(z.enum(Object.keys(FIELDS))).max(9).optional(),
    specialtyId: id.optional(), siteId: id.optional(), professionalId: id.optional(), date: date.optional(),
  }).strict(),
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
  fn('consultar_servicios', 'DATOS: lista los servicios odontológicos activos (id, nombre, duración).'),
  fn('consultar_sedes', 'DATOS: lista las sedes activas (id, nombre, dirección, teléfono).'),
  fn('consultar_profesionales', 'DATOS: profesionales que atienden un servicio, opcionalmente en una sede.', { specialtyId: num, siteId: num }, ['specialtyId']),
  fn('consultar_disponibilidad', 'DATOS: horarios libres de un servicio en una fecha (AAAA-MM-DD).', { specialtyId: num, date: str, siteId: num, professionalId: num }, ['specialtyId', 'date']),
  fn('responder',
    'TERMINAL: responde al paciente con una plantilla; el servidor redacta el texto (tú no escribes nada para el paciente). SALUDO; PEDIR_DATOS (lista en `campos` lo que falta); MOSTRAR_SERVICIOS; MOSTRAR_SEDES; MOSTRAR_PROFESIONALES (specialtyId, siteId opcional); MOSTRAR_HORARIOS (specialtyId, date, siteId/professionalId opcionales); FUERA_DE_ALCANCE; NO_ENTENDI.',
    { mensaje: { type: 'string', enum: REPLY_KINDS }, campos: { type: 'array', items: { type: 'string', enum: Object.keys(FIELDS) } }, specialtyId: num, siteId: num, professionalId: num, date: str },
    ['mensaje']),
  fn('proponer_reserva',
    'TERMINAL: registra una PROPUESTA de cita con los datos que el paciente escribió. No confirma nada: el sistema enviará el resumen y esperará que el paciente responda CONFIRMO. Úsala solo con horario libre verificado y datos completos del paciente.',
    { documentType: str, documentNumber: str, firstNames: str, lastNames: str, specialtyId: num, siteId: num, professionalId: num, date: str, time: str },
    ['documentType', 'documentNumber', 'firstNames', 'lastNames', 'specialtyId', 'siteId', 'professionalId', 'date', 'time']),
  fn('consultar_mis_citas',
    'TERMINAL: consulta las citas y solicitudes activas del paciente que escribe. Pide antes su número de documento. El sistema valida la identidad y le envía el detalle al paciente; tú solo recibes si fue posible.',
    { documentNumber: str }, ['documentNumber']),
  fn('transferir_a_asesor', 'TERMINAL: pasa la conversación a una persona. Úsala si el paciente lo pide, si hay dudas de identidad, o para cambiar o cancelar citas.', { motivo: str }),
];

/** Disponibilidad con memoria dentro de un mensaje: las mismas consultas no se repiten (propuesta fallida + alternativas, etc.). */
export function memoAvailability(ctx) {
  ctx.availabilityMemo ??= new Map();
  return async (args, db = ctx.db) => {
    const key = JSON.stringify([args.specialtyId, args.siteId ?? null, args.professionalId ?? null, args.date]);
    if (!ctx.availabilityMemo.has(key)) ctx.availabilityMemo.set(key, await getAvailability(args, db));
    return ctx.availabilityMemo.get(key);
  };
}

/**
 * Ejecuta una herramienta. Devuelve un objeto serializable; los errores salen como { error } para que el modelo se corrija.
 * Las terminales dejan `ctx.terminal`; el bucle del agente se detiene en la primera.
 */
export async function runTool(name, rawArgs, ctx) {
  const schema = SCHEMAS[name];
  if (!schema) return { error: 'Herramienta no disponible.' };
  let args;
  try { args = schema.parse(rawArgs ?? {}); } catch (e) { return { error: `Parámetros inválidos: ${e.issues?.map((i) => `${i.path.join('.')} ${i.message}`).join('; ') ?? e.message}` }; }

  ctx.memo ??= new Map();
  const memoKey = `${name}:${JSON.stringify(args)}`;
  if (ctx.memo.has(memoKey) && !name.match(/^(responder|proponer_reserva|consultar_mis_citas|transferir_a_asesor)$/)) return ctx.memo.get(memoKey);
  ctx.calls = (ctx.calls ?? 0) + 1;
  if (ctx.calls > config.agent.maxToolCalls) {
    return { error: 'Se alcanzó el límite de herramientas para este mensaje. Responde con la plantilla adecuada o transfiere a un asesor.' };
  }
  const result = await execute(name, args, ctx);
  ctx.memo.set(memoKey, result);
  return result;
}

async function execute(name, args, ctx) {
  const { db } = ctx;
  const availability = memoAvailability(ctx);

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
    try { await assertPublicDate(args.date, db); } catch (e) { return { error: e.message }; }
    const slots = await availability({ specialtyId: args.specialtyId, siteId: args.siteId ?? null, professionalId: args.professionalId ?? null, date: args.date });
    return { fecha: args.date, horarios: slots.slice(0, 12).map((s) => ({ time: s.time, professionalId: s.professionalId, professional: s.professionalName, siteId: s.siteId, site: s.siteName })), hayMas: slots.length > 12 };
  }

  if (name === 'responder') {
    if (args.mensaje === 'MOSTRAR_HORARIOS') {
      if (!args.specialtyId || !args.date) return { error: 'MOSTRAR_HORARIOS necesita specialtyId y date.' };
      try { await assertPublicDate(args.date, db); } catch (e) { return { error: e.message }; }
    }
    if (args.mensaje === 'MOSTRAR_PROFESIONALES' && !args.specialtyId) return { error: 'MOSTRAR_PROFESIONALES necesita specialtyId.' };
    ctx.terminal = { type: 'REPLY', text: await composeReply(args.mensaje, args, db), kind: args.mensaje };
    return { ok: true };
  }

  if (name === 'proponer_reserva') {
    try { await assertPublicDate(args.date, db); } catch (e) { return { error: e.message }; }
    const slots = await availability({ specialtyId: args.specialtyId, siteId: args.siteId, professionalId: args.professionalId, date: args.date });
    const slot = slots.find((s) => s.time === args.time && s.professionalId === args.professionalId && s.siteId === args.siteId);
    if (!slot) {
      const alternatives = await findAlternatives({ specialtyId: args.specialtyId, siteId: args.siteId, professionalId: args.professionalId, date: args.date, time: args.time, limit: 3 }, { availability });
      return { error: 'Ese horario no está disponible. No se registró ninguna propuesta.', alternativas: alternatives.map((s) => ({ date: s.date, time: s.time, professionalId: s.professionalId })) };
    }
    const { rows: [svc] } = await db.query('SELECT name FROM specialties WHERE id = $1', [args.specialtyId]);
    ctx.terminal = { type: 'PROPOSAL', proposal: { ...args, serviceName: svc?.name ?? '', siteName: slot.siteName, professionalName: slot.professionalName } };
    return { ok: true };
  }

  if (name === 'consultar_mis_citas') {
    // La identidad la decide el servidor, nunca el modelo: teléfono confirmado del chat (exactamente un paciente) + su documento.
    const norm = (v) => String(v ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
    const patient = await matchPatient(db, ctx.conv.contact);
    if (!patient || norm(patient.document_number) !== norm(args.documentNumber)) {
      // Mismo mensaje en todos los casos: no revela si el documento existe ni de quién es.
      ctx.terminal = {
        type: 'DIRECT',
        text: 'No pude validar tu identidad con este número y ese documento, así que no puedo mostrarte información de citas. Escribe 4 para que un asesor te ayude.',
        audit: { action: 'AGENTE_CONSULTA_CITAS_RECHAZADA', detail: {} },
      };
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
    ctx.terminal = {
      type: 'DIRECT',
      text: rows.length
        ? `Estas son tus citas y solicitudes activas:\n${rows.map((r) => `• ${r.code} · ${r.service}${r.site ? ` · ${r.site}` : ''}\n  ${longDate(r.date)}, ${r.time} · ${r.professional}\n  Estado: ${STATUS_TEXT[r.status]}`).join('\n')}\nPara cambiar o cancelar una cita escribe 4 y un asesor te ayuda.`
        : 'No encontré citas ni solicitudes activas a tu nombre. Si quieres pedir una, dime qué servicio necesitas.',
      audit: { action: 'AGENTE_CONSULTA_CITAS', detail: { cantidad: rows.length } },
    };
    return { ok: true, cantidad: rows.length };
  }

  if (name === 'transferir_a_asesor') {
    ctx.terminal = { type: 'TRANSFER', reason: args.motivo || 'Solicitud del paciente' };
    return { ok: true };
  }
  return { error: 'Herramienta no disponible.' };
}
