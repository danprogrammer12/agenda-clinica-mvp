import { config } from '../../config.js';
import { getAvailability } from '../catalog/availability.service.js';
import { MENU_TEXT, servicesText, sitesText } from '../conversations/bot.js';
import { longDate } from './format.js';

/**
 * TODO lo que el agente le escribe al paciente sale de aquí: plantillas fijas más datos de la base. El modelo NUNCA redacta texto
 * para el paciente: solo elige una acción (`responder` con una plantilla de la lista cerrada, `proponer_reserva`, `consultar_mis_citas`,
 * `transferir_a_asesor`). Por eso no existe una vía por la que pueda afirmar «tu cita quedó confirmada»: esa frase solo la genera
 * `confirmedText`, a partir de la respuesta exitosa del motor de reservas (la cita ya persistida).
 */
export const REPLY_KINDS = ['SALUDO', 'PEDIR_DATOS', 'MOSTRAR_SERVICIOS', 'MOSTRAR_SEDES', 'MOSTRAR_PROFESIONALES', 'MOSTRAR_HORARIOS', 'FUERA_DE_ALCANCE', 'NO_ENTENDI'];
export const FIELDS = {
  TIPO_DOCUMENTO: 'tipo de documento', NUMERO_DOCUMENTO: 'número de documento', NOMBRES: 'nombres', APELLIDOS: 'apellidos',
  SERVICIO: 'servicio', SEDE: 'sede', PROFESIONAL: 'profesional', FECHA: 'fecha', HORA: 'hora',
};

export const DOWN_TEXT = 'En este momento el asistente automático no está disponible. Puedes elegir una opción del menú o escribir 4 para hablar con un asesor.\n\n';
export const DOWN_TRANSFER_TEXT = 'El asistente automático no está disponible en este momento. Un asesor continuará esta conversación y te responderá por aquí.';
export const LIMIT_TEXT = 'Para ayudarte mejor, un asesor continuará esta conversación y te responderá por aquí.';
export const RATE_TEXT = 'Recibimos muchos mensajes seguidos. Espera un momento y escríbenos de nuevo, o escribe 4 para hablar con un asesor.';
export const OUT_OF_SCOPE_TEXT = 'Por este medio solo puedo ayudarte a conocer los servicios y sedes, solicitar una cita o consultar tus solicitudes. Escribe 4 para hablar con un asesor.\n\n';
export const GREETING_TEXT = 'Hola, soy el asistente de la Clínica Salud Divina de la Costa. Puedo ayudarte a solicitar una cita o consultar tus solicitudes. ¿Qué necesitas?';

/**
 * Identidad no confirmada con este número: el MISMO texto en todos los casos (documento nuevo, documento con otro teléfono, sin
 * teléfono registrado, proveedor caído), para que no revele si un documento corresponde a un paciente.
 */
export const IDENTITY_TEXT = 'Para proteger tus datos, la cita no se confirma automáticamente con este número. Si el documento tiene un teléfono registrado, le enviamos un código allí: escríbelo aquí para confirmar. Si no recibes ningún código, responde SOLICITAR y el personal revisará tu solicitud (quedará pendiente, NO confirmada). Para descartarla, responde CANCELAR.';
export const CODE_INVALID_TEXT = 'No pude validar ese código. Si tienes uno vigente, escríbelo de nuevo; si no, responde SOLICITAR para que el personal revise tu solicitud (quedará pendiente, NO confirmada) o CANCELAR para descartarla.';
export const SERVER_ERROR_TEXT = 'No pude registrar la cita por este medio. Un asesor revisará tu solicitud y te escribirá.';
export const DISCARDED_TEXT = 'Listo, descarté la solicitud. Si quieres otra cita, dime qué servicio necesitas.';

export function summaryText(p) {
  return [
    'Resumen de tu cita:',
    `• Servicio: ${p.serviceName}`,
    `• Sede: ${p.siteName}`,
    `• Profesional: ${p.professionalName}`,
    `• Fecha y hora: ${longDate(p.date)}, ${p.time}`,
    `• Paciente: ${p.firstNames} ${p.lastNames} · ${p.documentType} ${p.documentNumber}`,
    '',
    `Para continuar responde CONFIRMO. Al responder CONFIRMO también autorizas el tratamiento de tus datos personales para gestionar esta cita (texto de autorización en borrador, versión ${config.consentVersion}). Para descartarla responde CANCELAR.`,
    `Este resumen vence en ${config.agent.proposalMinutes} minutos.`,
  ].join('\n');
}

/** «Cita confirmada»: SOLO se genera con la respuesta exitosa del motor (cita ya persistida y en estado CONFIRMADA). */
export function confirmedText({ code }, p) {
  return `Tu cita quedó confirmada. Código: ${code}\n• ${p.serviceName} · ${p.siteName}\n• ${p.professionalName}\n• ${longDate(p.date)}, ${p.time}\nPara cambiarla o cancelarla escribe 4 y un asesor te ayuda.`;
}

/** Solicitud pendiente (identidad sin prueba fuerte): se dice expresamente que NO es una cita confirmada. */
export function requestedText({ code }, p) {
  return `Recibimos tu solicitud. Código: ${code}\n• ${p.serviceName} · ${p.siteName}\n• ${p.professionalName}\n• ${longDate(p.date)}, ${p.time}\nEstá pendiente de revisión: todavía NO es una cita confirmada. El personal te confirmará por este medio.`;
}

export const alternativesText = (alts) => (alts.length
  ? `Ese horario acaba de ocuparse y no se registró la cita. Opciones libres:\n${alts.map((s) => `• ${longDate(s.date)}, ${s.time}`).join('\n')}\nDime cuál prefieres.`
  : 'Ese horario acaba de ocuparse y no se registró la cita. Dime otra fecha y busco opciones.');

/** Texto de una plantilla de `responder`. `db` solo lee (conexión fuera de transacción). */
export async function composeReply(kind, args, db) {
  if (kind === 'SALUDO') return GREETING_TEXT;
  if (kind === 'NO_ENTENDI') return `No entendí tu mensaje.\n${MENU_TEXT}`;
  if (kind === 'FUERA_DE_ALCANCE') return OUT_OF_SCOPE_TEXT + MENU_TEXT;
  if (kind === 'PEDIR_DATOS') {
    const labels = [...new Set((args.campos ?? []).map((c) => FIELDS[c]).filter(Boolean))];
    return labels.length ? `Para continuar necesito: ${labels.join(', ')}.` : GREETING_TEXT;
  }
  if (kind === 'MOSTRAR_SERVICIOS') {
    const { rows } = await db.query('SELECT name, slot_minutes FROM specialties WHERE active ORDER BY name LIMIT 20');
    return servicesText(rows);
  }
  if (kind === 'MOSTRAR_SEDES') {
    const { rows } = await db.query('SELECT name, address, city, phone FROM sites WHERE active ORDER BY name LIMIT 10');
    return sitesText(rows);
  }
  if (kind === 'MOSTRAR_PROFESIONALES') {
    const { rows } = await db.query(
      `SELECT p.full_name AS name FROM professionals p JOIN professional_services ps ON ps.professional_id = p.id AND ps.specialty_id = $1
        WHERE p.active AND ($2::int IS NULL OR EXISTS (SELECT 1 FROM professional_sites s WHERE s.professional_id = p.id AND s.site_id = $2))
        ORDER BY p.full_name LIMIT 20`,
      [args.specialtyId, args.siteId ?? null],
    );
    return rows.length ? `Profesionales disponibles:\n${rows.map((r) => `• ${r.name}`).join('\n')}` : 'Por ahora no hay profesionales para ese servicio. Escribe 4 para hablar con un asesor.';
  }
  if (kind === 'MOSTRAR_HORARIOS') {
    const slots = await getAvailability({ specialtyId: args.specialtyId, siteId: args.siteId ?? null, professionalId: args.professionalId ?? null, date: args.date }, db);
    if (!slots.length) return `No hay horarios libres el ${longDate(args.date)}. Dime otra fecha y busco opciones.`;
    return `Horarios libres el ${longDate(args.date)}:\n${slots.slice(0, 10).map((s) => `• ${s.time} · ${s.professionalName} · ${s.siteName}`).join('\n')}${slots.length > 10 ? '\n…y más. Dime a qué hora te sirve.' : ''}`;
  }
  return OUT_OF_SCOPE_TEXT + MENU_TEXT;
}
