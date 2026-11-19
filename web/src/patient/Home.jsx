import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api.js';
import { minutesLabel, WEEKDAYS } from '../format.js';
import { StatusBadge, usePublicConfig } from '../ui.jsx';

// Fotografía institucional de la portada. Mientras la clínica no entregue imágenes autorizadas queda en null y no se
// muestra nada. Cuando existan: { src: '/brand/portada.jpg', alt: 'Descripción de lo que muestra la foto' }.
const HERO_PHOTO = null;

const FAQ = [
  ['¿Al enviar el formulario mi cita queda confirmada?',
    'No. Usted envía una solicitud con su fecha y horario de preferencia. El personal de la Clínica la revisa y, si es posible atenderla, la confirma. Solo cuando el estado es «Confirmada» tiene una cita asignada.'],
  ['¿Cómo sé si mi cita fue confirmada?',
    'Al enviar la solicitud recibe un código. Con ese código y su número de documento puede consultar el estado en cualquier momento desde «Consultar mi solicitud».'],
  ['¿Puedo cambiar o cancelar mi solicitud?',
    'Sí. Al enviar la solicitud recibe un enlace privado para verla, cambiar el horario o cancelarla. Si la cita ya estaba confirmada y usted cambia el horario, el personal debe confirmarla de nuevo.'],
  ['¿Qué datos me piden y para qué?',
    'Solo los necesarios para identificarlo y contactarlo: documento, nombres, apellidos, teléfono y correo. No se solicita información clínica. Puede leer el detalle en el aviso de privacidad.'],
  ['¿Qué pasa si no encuentro horarios disponibles?',
    'Los horarios dependen de la agenda configurada por la Clínica. Pruebe con otro día, otro profesional u otra sede, o comuníquese con la sede por los datos de contacto publicados.'],
  ['¿Necesito crear una cuenta?',
    'No. El portal no usa cuentas de paciente: su solicitud se consulta con el código y su número de documento.'],
];

/** Agrupa el horario de una sede: "Lunes a viernes 07:00–18:00". */
function hoursText(hours) {
  const byDay = new Map();
  for (const h of hours) byDay.set(h.weekday, [...(byDay.get(h.weekday) ?? []), `${h.open}–${h.close}`]);
  const days = [...byDay.entries()].sort((a, b) => a[0] - b[0]).map(([d, blocks]) => [d, blocks.join(' y ')]);
  const groups = [];
  for (const [d, text] of days) {
    const last = groups.at(-1);
    if (last && last.text === text && last.to === d - 1) last.to = d;
    else groups.push({ from: d, to: d, text });
  }
  return groups.map((g) => `${WEEKDAYS[g.from - 1]}${g.to > g.from ? ` a ${WEEKDAYS[g.to - 1].toLowerCase()}` : ''} ${g.text}`);
}

export default function Home() {
  const config = usePublicConfig();
  const [services, setServices] = useState(null);
  const [sites, setSites] = useState(null);

  useEffect(() => {
    api('/catalog/services').then(setServices).catch(() => setServices([]));
    api('/catalog/sites').then(setSites).catch(() => setSites([]));
  }, []);

  return (
    <>
      <section className="hero">
        <div className="hero-inner">
          <div>
            <h1>Su cita de salud, clara de principio a fin</h1>
            <p className="lead">
              Salutis reúne en un solo lugar la solicitud de su cita y el seguimiento de su estado. Una persona del
              equipo de la Clínica la revisa y se la confirma.
            </p>
            <div className="row-actions">
              <Link to="/agendar" className="btn btn-success btn-lg">Solicitar una cita</Link>
              <Link to="/consultar" className="btn btn-outline btn-lg">Consultar mi solicitud</Link>
            </div>
            <p className="hero-note">Portal de citas de la Clínica Salud Divina de la Costa.</p>
            <ul className="hero-facts">
              <li><strong>Sin crear cuenta</strong>Se identifica con su documento.</li>
              <li><strong>Una persona confirma</strong>La solicitud no es una cita hasta entonces.</li>
              <li><strong>Siga su estado</strong>Con el código que recibe al enviar.</li>
            </ul>
          </div>
          <div className="hero-side">
            {HERO_PHOTO && (
              <figure className="hero-photo"><img src={HERO_PHOTO.src} alt={HERO_PHOTO.alt} /></figure>
            )}
            <aside className="hero-aside" aria-label="Estados de una solicitud">
              <h2>Su solicitud no es una cita hasta que la Clínica la confirma</h2>
              <ul className="status-flow">
                <li><StatusBadge status="PENDIENTE" /><span>Recibimos su solicitud y está en revisión.</span></li>
                <li><StatusBadge status="CONFIRMADA" /><span>El personal aprobó la fecha y la hora: ya tiene cita.</span></li>
                <li><StatusBadge status="REPROGRAMADA" /><span>Se propuso un nuevo horario y debe reconfirmarse.</span></li>
                <li><StatusBadge status="RECHAZADA" /><span>No fue posible atender la solicitud.</span></li>
              </ul>
            </aside>
          </div>
        </div>
      </section>

      <section className="section" id="proceso">
        <div className="section-inner">
          <h2>Cómo funciona</h2>
          <p className="section-lead">Cuatro pasos, y en todo momento puede saber en qué va su solicitud.</p>
          <ol className="steps">
            <li><strong>Diligencie el formulario</strong><span>Sus datos de contacto, el servicio, la sede y el horario de preferencia.</span></li>
            <li><strong>Reciba su comprobante</strong><span>Un código de solicitud con la fecha y hora de recepción.</span></li>
            <li><strong>La Clínica la revisa</strong><span>El personal autorizado la aprueba, la reprograma o le pide información adicional.</span></li>
            <li><strong>Consulte el estado</strong><span>Con su código y su documento, cuando quiera.</span></li>
          </ol>
        </div>
      </section>

      <section className="section section-alt" id="servicios">
        <div className="section-inner">
          <h2>Servicios disponibles</h2>
          <p className="section-lead">Servicios habilitados actualmente para solicitud en línea.</p>
          {services === null ? null : services.length === 0 ? (
            <p className="pending-note">
              El catálogo de servicios se está configurando. Vuelva pronto o comuníquese con la Clínica.
            </p>
          ) : (
            <ul className="service-list">
              {services.map((s) => (
                <li key={s.id}>
                  <strong>{s.name}</strong>
                  {s.description && <p>{s.description}</p>}
                  <p className="meta">
                    Duración aproximada: {minutesLabel(s.slotMinutes)}
                    {!s.bookable && ' · Agenda en configuración'}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>

      <section className="section" id="sedes">
        <div className="section-inner">
          <h2>Sedes y contacto</h2>
          <p className="section-lead">Datos de las sedes habilitadas para la atención.</p>
          {sites === null ? null : sites.length === 0 ? (
            <p className="pending-note">La información de sedes y contacto se publicará aquí cuando esté configurada.</p>
          ) : (
            <div className="site-list">
              {sites.map((s) => (
                <article className="site-item" key={s.id}>
                  <h3>{s.name}</h3>
                  <dl>
                    {s.address && <><dt>Dirección</dt><dd>{s.address}{s.city ? `, ${s.city}` : ''}</dd></>}
                    {s.phone && <><dt>Teléfono</dt><dd><a href={`tel:${s.phone}`}>{s.phone}</a></dd></>}
                    {s.email && <><dt>Correo</dt><dd><a href={`mailto:${s.email}`}>{s.email}</a></dd></>}
                    {s.hours.length > 0 && (
                      <><dt>Horario</dt><dd>{hoursText(s.hours).map((line) => <div key={line}>{line}</div>)}</dd></>
                    )}
                  </dl>
                </article>
              ))}
            </div>
          )}
        </div>
      </section>

      <section className="section section-alt" id="preguntas">
        <div className="section-inner faq">
          <div className="faq-head">
            <h2>Preguntas frecuentes</h2>
            <p className="section-lead">
              {config?.patientChangeMinHours
                ? `Los cambios y cancelaciones en línea se permiten hasta ${config.patientChangeMinHours} horas antes de la cita.`
                : 'Lo esencial sobre el proceso de solicitud.'}
            </p>
            <p className="faq-more">¿Otra duda? <Link to="/#sedes">Vea los datos de contacto de la sede</Link>.</p>
          </div>
          <div className="faq-list">
            {FAQ.map(([q, a], i) => (
              <details key={q} open={i === 0 ? true : undefined}>
                <summary>{q}</summary>
                <p>{a}</p>
              </details>
            ))}
          </div>
        </div>
      </section>

      <section className="section cta-band">
        <div className="section-inner">
          <h2>¿Listo para solicitar su cita?</h2>
          <Link to="/agendar" className="btn btn-success btn-lg">Solicitar una cita</Link>
        </div>
      </section>
    </>
  );
}
