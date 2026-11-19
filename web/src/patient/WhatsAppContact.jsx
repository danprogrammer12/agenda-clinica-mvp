/**
 * Botón «Contactar por WhatsApp» del portal. El servidor lo entrega ya validado (solo si el canal está activado y correcto) y con el
 * código de la solicitud precargado; aquí solo se muestra. Abrir WhatsApp NO modifica el estado de la solicitud.
 */
const INTRO = {
  consulta: '¿Tiene dudas sobre su solicitud? Escríbanos por WhatsApp.',
  gestion: '¿Necesita ayuda para cambiar o cancelar? Escríbanos por WhatsApp.',
  nueva_cita: '¿Quiere pedir una cita nueva? Escríbanos por WhatsApp y le orientamos.',
};

export default function WhatsAppContact({ contact }) {
  // Defensa adicional: solo enlaces wa.me generados por el servidor; cualquier otra cosa no se muestra.
  if (!contact?.url || !contact.url.startsWith('https://wa.me/') || !INTRO[contact.intent]) return null;
  return (
    <aside className="wa-contact" aria-labelledby="wa-contact-title">
      <h2 id="wa-contact-title">Hablar con la Clínica</h2>
      <p>{INTRO[contact.intent]}</p>
      <a className="btn btn-success btn-lg" href={contact.url} target="_blank" rel="noopener noreferrer">Contactar por WhatsApp</a>
      <p className="wa-number">Número de atención: <strong className="mono">{contact.number}</strong></p>
      <p className="muted small">
        {contact.intent === 'nueva_cita'
          ? 'Abrir WhatsApp no cambia el estado de su solicitud anterior. El mensaje solo lleva el código de esa solicitud.'
          : 'Abrir WhatsApp no cambia el estado de su solicitud: cualquier cambio o cancelación lo registra la Clínica en Salutis. El mensaje solo lleva el código de la solicitud.'}
      </p>
    </aside>
  );
}
