import { config } from '../../config.js';

/**
 * Flujo automático de WhatsApp: un menú CONTROLADO, sin IA y sin respuestas libres.
 *
 * Reglas:
 *  - Solo responde con información que existe en la base de datos (servicios y sedes publicados). Si no hay, lo dice.
 *  - No entrega datos de ningún paciente, no confirma ni agenda citas (eso es del motor y de la fase 6) y no da información clínica.
 *  - Una respuesta por mensaje recibido. Tras dos mensajes que no entiende seguidos, pasa a un asesor.
 *  - «BAJA» deja de enviar avisos automáticos; «ALTA» quita la baja.
 */
export const INTENT = Object.freeze({
  MENU: 'MENU', SERVICES: 'SERVICES', SITES: 'SITES', BOOK: 'BOOK', ADVISOR: 'ADVISOR', OPT_OUT: 'OPT_OUT', OPT_IN: 'OPT_IN', UNKNOWN: 'UNKNOWN',
});

/** Minúsculas, sin acentos ni signos: «¡Baja!» → «baja». */
export function normalize(text) {
  return String(text ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9 ñ]/g, ' ').replace(/\s+/g, ' ').trim();
}

const WORDS = {
  [INTENT.OPT_OUT]: ['baja', 'stop', 'no mas', 'no mas avisos', 'cancelar avisos', 'dejar de recibir'],
  [INTENT.OPT_IN]: ['alta', 'start', 'activar'],
  [INTENT.MENU]: ['hola', 'buenas', 'buenos dias', 'buenas tardes', 'buenas noches', 'menu', 'inicio', 'ayuda', '0'],
  [INTENT.SERVICES]: ['1', 'servicios', 'servicio'],
  [INTENT.SITES]: ['2', 'sedes', 'sede', 'contacto', 'direccion', 'telefono'],
  [INTENT.BOOK]: ['3', 'cita', 'citas', 'agendar', 'solicitar cita', 'pedir cita'],
  [INTENT.ADVISOR]: ['4', 'asesor', 'humano', 'persona', 'agente', 'hablar con alguien'],
};

export function detectIntent(text) {
  const t = normalize(text);
  if (!t) return INTENT.UNKNOWN;
  for (const [intent, words] of Object.entries(WORDS)) if (words.includes(t)) return intent;
  return INTENT.UNKNOWN;
}

export const MENU_TEXT = 'Clínica Salud Divina de la Costa. Responde con un número:\n1. Servicios\n2. Sedes y contacto\n3. Solicitar una cita\n4. Hablar con un asesor\nPara no recibir más avisos escribe BAJA.';

export function servicesText(services) {
  if (!services.length) return 'Por ahora no hay servicios publicados. Escribe 4 para hablar con un asesor.';
  return `Servicios disponibles:\n${services.map((s) => `• ${s.name} (${s.slot_minutes} min)`).join('\n')}\n\nEscribe 3 para solicitar una cita o 0 para volver al menú.`;
}

export function sitesText(sites) {
  if (!sites.length) return 'Por ahora no hay sedes publicadas. Escribe 4 para hablar con un asesor.';
  const lines = sites.map((s) => [`• ${s.name}`, [s.address, s.city].filter(Boolean).join(', '), s.phone && `Tel. ${s.phone}`].filter(Boolean).join(' · '));
  return `Sedes:\n${lines.join('\n')}\n\nEscribe 0 para volver al menú.`;
}

export const bookText = () => `Puedes solicitar tu cita en el portal: ${config.webOrigin}/agendar\nLa solicitud queda pendiente de revisión; la Clínica la confirma. Si prefieres, escribe 4 para hablar con un asesor.`;
export const ADVISOR_TEXT = 'Listo: un asesor revisará tu mensaje y te responderá por aquí. Mientras tanto, no compartas información clínica por este medio.';
export const OPT_OUT_TEXT = 'Listo: no recibirás más avisos automáticos por WhatsApp. Si necesitas algo, escríbenos. Para volver a recibirlos escribe ALTA.';
export const OPT_IN_TEXT = 'Listo: quitamos la baja. Recibirás avisos de tus citas si autorizaste el contacto al solicitarlas.';
export const UNSUPPORTED_TEXT = 'Por ahora solo puedo leer mensajes de texto. Escribe 4 para hablar con un asesor.';
export const FALLBACK_PREFIX = 'No entendí tu mensaje.\n';
