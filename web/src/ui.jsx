import { useEffect, useRef, useState } from 'react';
import { api } from './api.js';
import { STATUS } from './format.js';

export const CLINIC_NAME = 'Clínica Salud Divina de la Costa S.A.S.';

const TITLE_SUFFIX = 'SALUTIS · Clínica Salud Divina de la Costa';
const TITLE_DEFAULT = 'SALUTIS · Citas · Clínica Salud Divina de la Costa';

/** Título de la pestaña: «<Página> · SALUTIS · Clínica Salud Divina de la Costa». Sin argumento, el título general del portal. */
export function usePageTitle(title) {
  useEffect(() => { document.title = title ? `${title} · ${TITLE_SUFFIX}` : TITLE_DEFAULT; }, [title]);
}

/**
 * Logotipo institucional. Se muestra EXCLUSIVAMENTE el archivo oficial entregado por la Clínica,
 * sin redibujarlo ni alterarlo: debe copiarse en web/public/brand/ (ver web/public/brand/LEEME.md).
 * Mientras el archivo no exista se muestra solo el nombre de la institución en texto.
 */
const LOGO_FILES = ['/brand/logo.svg', '/brand/logo.png'];

export function Logo({ height = 44, light = false, subtitle, file }) {
  const [index, setIndex] = useState(0);
  // `file`: variante del mismo logotipo (p. ej. con fondo transparente); si falla, se usa el oficial.
  const files = file ? [file, ...LOGO_FILES] : LOGO_FILES;
  const src = files[index];
  return (
    <span className={`logo ${light ? 'logo-light' : ''}`}>
      {src && (
        <img src={src} alt={CLINIC_NAME} style={{ height }} onError={() => setIndex((i) => i + 1)} />
      )}
      {(!src || subtitle) && (
        <span className="logo-text">
          {!src && <strong>Clínica Salud Divina de la Costa</strong>}
          {subtitle && <small>{subtitle}</small>}
        </span>
      )}
    </span>
  );
}

export function StatusBadge({ status, short = false }) {
  const s = STATUS[status] || { label: status, short: status, tone: 'gray' };
  return <span className={`badge badge-${s.tone}`} data-status={status}>{short ? s.short : s.label}</span>;
}

export function Alert({ kind = 'error', children }) {
  if (!children) return null;
  return <div className={`alert alert-${kind}`} role={kind === 'error' ? 'alert' : 'status'}>{children}</div>;
}

export function Spinner({ label = 'Cargando…' }) {
  return <div className="spinner" role="status"><span className="spinner-dot" />{label}</div>;
}

/** Configuración pública del portal (se consulta una sola vez). */
let configPromise = null;
export function usePublicConfig() {
  const [config, setConfig] = useState(null);
  useEffect(() => {
    configPromise ||= api('/public/config').catch(() => ({}));
    let alive = true;
    configPromise.then((c) => alive && setConfig(c));
    return () => { alive = false; };
  }, []);
  return config;
}

/** Aviso visible únicamente en ambientes de demostración con datos ficticios. */
export function DemoBanner() {
  const config = usePublicConfig();
  if (!config?.demoMode) return null;
  return (
    <div className="demo-banner" role="note">
      Ambiente de demostración · Datos ficticios · No ingrese información real de pacientes
    </div>
  );
}

// Pila de diálogos abiertos: Escape cierra solo el de más arriba (p. ej. un modal sobre el panel lateral).
const dialogStack = [];

function useDialog(onClose, ref) {
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const token = {};
    dialogStack.push(token);
    const previous = document.activeElement;
    const onKey = (e) => {
      if (e.key === 'Escape' && dialogStack.at(-1) === token) closeRef.current();
    };
    document.addEventListener('keydown', onKey);
    const root = ref.current;
    (root?.querySelector('[data-autofocus], .dialog-body input, .dialog-body select, .dialog-body textarea')
      || root?.querySelector('button'))?.focus();
    return () => {
      document.removeEventListener('keydown', onKey);
      dialogStack.splice(dialogStack.indexOf(token), 1);
      previous?.focus?.();
    };
  }, [ref]);
}

export function Modal({ title, onClose, children, footer, wide = false }) {
  const ref = useRef(null);
  useDialog(onClose, ref);
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal ${wide ? 'modal-wide' : ''}`} role="dialog" aria-modal="true" aria-label={title} ref={ref}>
        <div className="modal-head">
          <h2>{title}</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Cerrar">×</button>
        </div>
        <div className="modal-body dialog-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>
  );
}

/** Panel lateral: detalle sin salir de la vista (calendario, pacientes). */
export function Drawer({ title, onClose, children }) {
  const ref = useRef(null);
  useDialog(onClose, ref);
  return (
    <div className="drawer-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <aside className="drawer" role="dialog" aria-modal="true" aria-label={title} ref={ref}>
        <div className="drawer-head">
          <h2>{title}</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Cerrar panel" data-autofocus>×</button>
        </div>
        <div className="drawer-body">{children}</div>
      </aside>
    </div>
  );
}

export function Field({ label, hint, error, children, htmlFor, required = false }) {
  return (
    <div className={`field ${error ? 'has-error' : ''}`}>
      <label htmlFor={htmlFor}>{label}{required && <span className="req" aria-hidden="true"> *</span>}</label>
      {children}
      {hint && !error && <small className="hint" id={`${htmlFor}-hint`}>{hint}</small>}
      {error && <small className="field-error" id={`${htmlFor}-err`} role="alert">{error}</small>}
    </div>
  );
}

/** Estado vacío con una indicación de qué hacer a continuación. */
export function Empty({ children, action }) {
  return <div className="empty"><p>{children}</p>{action}</div>;
}

export function Pager({ page, total, pageSize, onPage, noun = 'registro', plural }) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  return (
    <div className="pager">
      <span className="muted">{total} {total === 1 ? noun : (plural ?? noun + 's')}</span>
      <button type="button" className="btn btn-ghost btn-sm" disabled={page <= 1} onClick={() => onPage(page - 1)}>Anterior</button>
      <span>Página {page} de {pages}</span>
      <button type="button" className="btn btn-ghost btn-sm" disabled={page >= pages} onClick={() => onPage(page + 1)}>Siguiente</button>
    </div>
  );
}

/** Barra horizontal simple para distribuciones (una sola serie, valores reales). */
export function BarList({ items, total, empty }) {
  if (!items.length) return <p className="muted small">{empty}</p>;
  const max = Math.max(...items.map((i) => i.total));
  return (
    <ul className="bar-list">
      {items.map((i) => (
        <li key={i.id}>
          <span className="bar-label" title={i.name}>{i.name}</span>
          <span className="bar-track"><span className="bar-fill" style={{ width: `${(i.total / max) * 100}%` }} /></span>
          <span className="bar-value">{i.total}{total ? <small> · {Math.round((i.total / total) * 100)}%</small> : null}</span>
        </li>
      ))}
    </ul>
  );
}
