import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api.js';
import { minutesLabel, WEEKDAYS } from '../format.js';
import { usePageTitle, usePublicConfig } from '../ui.jsx';
import { ClinicIllustration, CornerWave, NavIcon, ToolsArt, ToothArt } from './HeaderArt.jsx';
import { ATRIBUCION_MAPA, comoLlegarUrl, SEDE_MAPA } from './sedeMapa.js';
import './home.css';

// Fotografía institucional de la portada. Mientras la clínica no entregue imágenes autorizadas queda en null y no se
// muestra nada. Cuando existan: { src: '/brand/portada.jpg', alt: 'Descripción de lo que muestra la foto' }.
const HERO_PHOTO = null;

// Cada pregunta lleva su icono (el mismo trazo lineal del menú).
const FAQ = [
  ['help', '¿Al enviar el formulario mi cita queda confirmada?',
    'No. Usted envía una solicitud con su fecha y horario de preferencia. El personal de la Clínica la revisa y, si es posible atenderla, la confirma. Solo cuando el estado es «Confirmada» tiene una cita asignada.'],
  ['calendarCheck', '¿Cómo sé si mi cita fue confirmada?',
    'Al enviar la solicitud recibe un código. Con ese código y su número de documento puede consultar el estado en cualquier momento desde «Consultar mi solicitud».'],
  ['pencil', '¿Puedo cambiar o cancelar mi solicitud?',
    'Sí. Al enviar la solicitud recibe un enlace privado para verla, cambiar el horario o cancelarla. Si la cita ya estaba confirmada y usted cambia el horario, el personal debe confirmarla de nuevo.'],
  ['shield', '¿Qué datos me piden y para qué?',
    'Solo los necesarios para identificarlo y contactarlo: documento, nombres, apellidos, teléfono y correo. No se solicita información clínica. Puede leer el detalle en el aviso de privacidad.'],
  ['clock', '¿Qué pasa si no encuentro horarios disponibles?',
    'Los horarios dependen de la agenda configurada por la Clínica. Pruebe con otro día, otro profesional u otra sede, o comuníquese con la sede por los datos de contacto publicados.'],
  ['user', '¿Necesito crear una cuenta?',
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

function SectionTitle({ id, children, lead }) {
  return (
    <header className="hm-head">
      <h2 id={id}>{children}</h2>
      <span className="hm-rule" aria-hidden="true" />
      {lead && <p className="hm-lead">{lead}</p>}
    </header>
  );
}

export default function Home() {
  usePageTitle(null);
  const config = usePublicConfig();
  const [services, setServices] = useState(null);
  const [sites, setSites] = useState(null);

  useEffect(() => {
    api('/catalog/services').then(setServices).catch(() => setServices([]));
    api('/catalog/sites').then(setSites).catch(() => setSites([]));
  }, []);

  return (
    <div className="home">
      <section className="hm-hero">
        <div className="hm-hero-inner">
          <div className="hm-hero-copy">
            <h1>Su salud merece una atención cercana</h1>
            <span className="hm-rule hm-rule-lg" aria-hidden="true" />
            <p className="hm-lede">
              Solicite su cita de forma fácil y siga su estado desde un solo lugar. Una persona del equipo de la Clínica la
              revisa y se la confirma.
            </p>
            <div className="hm-actions">
              <Link to="/agendar" className="btn btn-success btn-lg">
                <NavIcon name="calendarDays" size={22} className="btn-icon" />Solicitar una cita<NavIcon name="arrow" size={20} className="btn-icon" />
              </Link>
              <Link to="/consultar" className="hm-link">Consultar mi solicitud</Link>
            </div>
            <p className="hm-note">Sin crear cuenta: se identifica con su documento. Portal de citas de la Clínica Salud Divina de la Costa.</p>
          </div>

          <div className="hm-building" aria-hidden="true"><ClinicIllustration /></div>

          <div className="hm-hero-side">
            {HERO_PHOTO && (
              <figure className="hm-photo"><img src={HERO_PHOTO.src} alt={HERO_PHOTO.alt} /></figure>
            )}
            <aside className="hm-steps-card" id="proceso" aria-labelledby="proceso-titulo">
              <h2 id="proceso-titulo">¿Cómo funciona su cita?</h2>
              <ol className="hm-steps">
                <li>
                  <span className="hm-step-icon tone-blue"><NavIcon name="calendarCheck" size={26} className="" /></span>
                  <div><strong>Solicitud recibida</strong><p>Registramos su solicitud y le entregamos un código para seguirla.</p></div>
                </li>
                <li>
                  <span className="hm-step-icon tone-orange"><NavIcon name="search" size={26} className="" /></span>
                  <div><strong>En revisión</strong><p>El personal de la Clínica revisa la información y la agenda.</p></div>
                </li>
                <li>
                  <span className="hm-step-icon tone-green"><NavIcon name="circleCheck" size={26} className="" /></span>
                  <div><strong>Una persona confirma</strong><p>Solo cuando la Clínica confirma la fecha y la hora, usted tiene una cita.</p></div>
                </li>
              </ol>
              <p className="hm-steps-note">Hasta entonces, su solicitud no es una cita.</p>
            </aside>
          </div>
        </div>
      </section>

      <section className="hm-section" id="servicios" aria-labelledby="servicios-titulo">
        <div className="hm-inner">
          <SectionTitle id="servicios-titulo" lead="Servicios habilitados actualmente para solicitud en línea.">Servicios</SectionTitle>
          {services === null ? null : services.length === 0 ? (
            <p className="hm-pending">
              El catálogo de servicios se está configurando. Vuelva pronto o comuníquese con la Clínica.
            </p>
          ) : (
            <ul className="hm-cards">
              {services.map((s) => (
                <li className={`hm-card hm-service${s.bookable ? ' is-bookable' : ''}`} key={s.id}>
                  <span className="hm-service-icon"><ToothArt /></span>
                  <div className="hm-service-body">
                    <h3>{s.name}</h3>
                    {s.description && <p>{s.description}</p>}
                    <p className="hm-meta">
                      Duración aproximada: {minutesLabel(s.slotMinutes)}
                      {!s.bookable && ' · Agenda en configuración'}
                    </p>
                  </div>
                  <span className="hm-service-tools"><ToolsArt /></span>
                  {s.bookable && (
                    <Link to="/agendar" className="btn btn-success hm-service-cta" aria-label={`Solicitar cita: ${s.name}`}>
                      <NavIcon name="calendarDays" size={18} className="btn-icon" />Solicitar cita<NavIcon name="arrow" size={18} className="btn-icon" />
                    </Link>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>

      <section className="hm-section" id="sedes" aria-labelledby="sedes-titulo">
        <div className="hm-inner">
          <SectionTitle id="sedes-titulo" lead="Datos de las sedes habilitadas para la atención.">Sedes y contacto</SectionTitle>
          {sites === null ? null : sites.length === 0 ? (
            <p className="hm-pending">La información de sedes y contacto se publicará aquí cuando esté configurada.</p>
          ) : (
            <div className="hm-cards">
              {sites.map((s) => {
                const hasContact = s.address || s.phone || s.email;
                const mapa = SEDE_MAPA[s.id];
                // Sin confirmar la ubicación exacta (sedeMapa.js) el mapa solo se ve en desarrollo: nunca se publica un punto dudoso.
                const showMap = Boolean(mapa) && (mapa.confirmada || import.meta.env.DEV);
                return (
                  <article className={`hm-card hm-site${showMap ? ' has-map' : ''}`} key={s.id}>
                    <div className="hm-site-name">
                      <span className="hm-site-icon"><NavIcon name="mapPlus" size={38} className="" /></span>
                      <h3>{s.name}</h3>
                    </div>
                    <ul className="hm-contact">
                      {s.address && <li><NavIcon name="pin" size={20} className="" /><span>{s.address}{s.city ? `, ${s.city}` : ''}</span></li>}
                      {s.phone && <li><NavIcon name="phone" size={20} className="" /><a href={`tel:${s.phone}`}>{s.phone}</a></li>}
                      {s.email && <li><NavIcon name="mail" size={20} className="" /><a href={`mailto:${s.email}`}>{s.email}</a></li>}
                      {!hasContact && <li className="hm-contact-empty">Los datos de contacto de esta sede se publicarán aquí cuando estén configurados.</li>}
                    </ul>
                    {s.hours.length > 0 && (
                      <div className="hm-hours">
                        <NavIcon name="calendar" size={26} className="" />
                        <div>
                          <strong>Horario de atención</strong>
                          {hoursText(s.hours).map((line) => <span key={line}>{line}</span>)}
                        </div>
                      </div>
                    )}
                    {showMap && (
                      <figure className="hm-site-map">
                        <div className="hm-map-frame">
                          <img src={mapa.imagen} width="1200" height="520" loading="lazy"
                            alt={`Mapa de la ubicación de ${s.name}${s.address ? `: ${s.address}${s.city ? `, ${s.city}` : ''}` : ''}`} />
                          <a className="btn btn-success hm-map-cta" href={comoLlegarUrl(mapa)} target="_blank" rel="noopener noreferrer">
                            <NavIcon name="pin" size={18} className="btn-icon" />Cómo llegar
                            <span className="sr-only"> (se abre en una pestaña nueva, en Google Maps)</span>
                          </a>
                        </div>
                        <figcaption>
                          <a href={ATRIBUCION_MAPA.url} target="_blank" rel="noopener noreferrer">Mapa © colaboradores de OpenStreetMap</a>
                          {!mapa.confirmada && <strong className="hm-map-prov"> · VISTA PREVIA: ubicación provisional, no se publica hasta confirmarla</strong>}
                        </figcaption>
                      </figure>
                    )}
                    <CornerWave />
                  </article>
                );
              })}
            </div>
          )}
        </div>
      </section>

      <section className="hm-section" id="preguntas" aria-labelledby="preguntas-titulo">
        <div className="hm-inner">
          <SectionTitle
            id="preguntas-titulo"
            lead={config?.patientChangeMinHours
              ? `Los cambios y cancelaciones en línea se permiten hasta ${config.patientChangeMinHours} horas antes de la cita.`
              : 'Lo esencial sobre el proceso de solicitud.'}
          >Preguntas frecuentes</SectionTitle>
          <div className="hm-faq">
            {FAQ.map(([icon, q, a], i) => (
              <details key={q} open={i === 0 ? true : undefined}>
                <summary><NavIcon name={icon} size={22} className="" /><span>{q}</span></summary>
                <p>{a}</p>
              </details>
            ))}
          </div>
          <p className="hm-faq-more">¿Otra duda? <Link to="/#sedes">Vea los datos de contacto de la sede</Link>.</p>
        </div>
      </section>
    </div>
  );
}
