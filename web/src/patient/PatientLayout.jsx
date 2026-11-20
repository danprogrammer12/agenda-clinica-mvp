import { useEffect } from 'react';
import { Link, Outlet, useLocation } from 'react-router-dom';
import { CLINIC_NAME, DemoBanner, Logo } from '../ui.jsx';
import { HeaderWaves, NavIcon } from './HeaderArt.jsx';

export default function PatientLayout() {
  const { pathname, hash } = useLocation();

  // Al cambiar de página se vuelve arriba; si hay ancla (#servicios) se va a esa sección.
  useEffect(() => {
    const target = hash && document.getElementById(hash.slice(1));
    if (target) target.scrollIntoView();
    else window.scrollTo(0, 0);
  }, [pathname, hash]);

  return (
    <div className="patient-shell">
      <a className="skip-link" href="#contenido">Saltar al contenido</a>
      <DemoBanner />
      <header className="site-header">
        <HeaderWaves />
        <div className="site-header-inner">
          <div className="brand-lockup">
            <Logo height={68} />
            <Link to="/" className="brand-link" aria-label="Salutis — inicio">
              <span className="wordmark">Salutis<i>.</i></span>
              <span className="brand-descriptor">Portal de citas</span>
            </Link>
          </div>
          <nav className="site-nav" aria-label="Principal">
            <Link to="/#proceso"><NavIcon name="home" />Cómo funciona</Link>
            <Link to="/#servicios"><NavIcon name="stethoscope" />Servicios</Link>
            <Link to="/#sedes"><NavIcon name="pin" />Sedes</Link>
            <Link to="/#preguntas"><NavIcon name="help" />Preguntas frecuentes</Link>
            <Link to="/consultar"><NavIcon name="calendar" />Consultar mi solicitud</Link>
            <Link to="/gestionar"><NavIcon name="clipboard" />Gestionar mi solicitud</Link>
            <Link to="/agendar" className="btn btn-success"><NavIcon name="calendarDays" />Solicitar cita</Link>
          </nav>
        </div>
      </header>

      <main className="patient-main" id="contenido">
        <Outlet />
      </main>

      <footer className="site-footer">
        <div className="site-footer-inner">
          <div>
            <span className="wordmark">Salutis<i>.</i></span>
            <p className="footer-about">Plataforma de experiencia y gestión del paciente.</p>
            <div className="footer-institution">
              <Logo light height={36} />
              <span>Institución que presta el servicio</span>
            </div>
            <p>
              Este portal es exclusivamente para solicitar y consultar citas de consulta externa odontológica.
              No ingrese información clínica.
            </p>
          </div>
          <div>
            <h2>Pacientes</h2>
            <ul>
              <li><Link to="/agendar">Solicitar una cita</Link></li>
              <li><Link to="/consultar">Consultar mi solicitud</Link></li>
              <li><Link to="/gestionar">Gestionar mi solicitud</Link></li>
              <li><Link to="/#sedes">Sedes y contacto</Link></li>
              <li><Link to="/#preguntas">Preguntas frecuentes</Link></li>
            </ul>
          </div>
          <div>
            <h2>Información legal</h2>
            <ul>
              <li><Link to="/privacidad">Aviso de privacidad y tratamiento de datos</Link></li>
              <li><Link to="/terminos">Términos y condiciones</Link></li>
              <li><Link to="/admisiones">Acceso para personal autorizado</Link></li>
            </ul>
          </div>
        </div>
        <div className="site-footer-legal">
          © {new Date().getFullYear()} {CLINIC_NAME} · Proyecto institucional del Área de Sistemas.
        </div>
      </footer>
    </div>
  );
}
