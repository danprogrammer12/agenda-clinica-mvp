import { Link } from 'react-router-dom';
import { usePageTitle } from '../ui.jsx';
import { NavIcon } from './HeaderArt.jsx';
import './notfound.css';

// Página «no encontrada» del portal público. Mantiene el encabezado y el pie, y ofrece los caminos habituales.
export default function NotFound() {
  usePageTitle('Página no encontrada');
  return (
    <section className="nf" aria-labelledby="nf-titulo">
      <div className="nf-inner">
        <span className="nf-mark" aria-hidden="true"><NavIcon name="search" size={34} className="" /></span>
        <h1 id="nf-titulo">No encontramos esa página</h1>
        <span className="nf-rule" aria-hidden="true" />
        <p className="nf-lead">
          La dirección que abrió no existe o ya cambió. Puede volver al inicio o solicitar su cita desde aquí.
        </p>
        <div className="nf-actions">
          <Link to="/" className="btn btn-success btn-lg">
            <NavIcon name="home" size={22} className="btn-icon" />Volver al inicio
          </Link>
          <Link to="/agendar" className="btn btn-outline btn-lg">
            <NavIcon name="calendarDays" size={22} className="btn-icon" />Solicitar una cita
          </Link>
        </div>
        <p className="nf-also">
          También puede <Link to="/consultar">consultar su solicitud</Link> o <Link to="/gestionar">gestionarla con su enlace privado</Link>.
        </p>
        <p className="nf-code">Error 404</p>
      </div>
    </section>
  );
}
