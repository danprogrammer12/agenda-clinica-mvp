import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Alert, Field, usePageTitle } from '../ui.jsx';

/**
 * Puerta de entrada a «Gestionar mi solicitud». Cambiar o cancelar exige el ENLACE PRIVADO de la solicitud (más el documento en la
 * pantalla siguiente): el código SOL-… por sí solo no abre la gestión, porque es consecutivo y no autentica. Aquí solo se reconoce el
 * enlace pegado y se abre; el servidor lo valida después, con el documento. No se envía nada al servidor desde esta pantalla.
 */
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

/** Acepta el enlace completo (…/cita/<ficha>) o solo la ficha; devuelve la ficha o null. */
export function extractToken(input) {
  const raw = String(input ?? '').trim();
  if (TOKEN_RE.test(raw)) return raw;
  try {
    const url = new URL(raw, window.location.origin);
    if (!['http:', 'https:'].includes(url.protocol)) return null;
    return /^\/cita\/([A-Za-z0-9_-]{43})\/?$/.exec(url.pathname)?.[1] ?? null;
  } catch {
    return null;
  }
}

export default function ManageEntry() {
  usePageTitle('Gestionar mi solicitud');
  const navigate = useNavigate();
  const [value, setValue] = useState('');
  const [error, setError] = useState('');

  function submit(e) {
    e.preventDefault();
    const token = extractToken(value);
    if (!token) {
      setError('No reconocemos ese enlace. Pegue el enlace completo que recibió al enviar su solicitud (termina en /cita/ y una clave larga).');
      return;
    }
    navigate(`/cita/${token}`);
  }

  return (
    <div className="flow-page">
      <section>
        <h1>Gestionar mi solicitud</h1>
        <p className="step-lead">
          Para cambiar la fecha u hora, o cancelar su solicitud, abra el enlace privado que recibió al enviarla. En el paso siguiente le
          pediremos el número de documento del paciente.
        </p>
        <form onSubmit={submit} noValidate>
          <Field label="Enlace privado de su solicitud" htmlFor="private-link" error={error || undefined}
            hint="Es el enlace que se muestra una sola vez al enviar la solicitud. Puede pegarlo completo.">
            <input id="private-link" value={value} onChange={(e) => { setValue(e.target.value); setError(''); }}
              autoComplete="off" spellCheck={false} placeholder="https://…/cita/…" aria-describedby={error ? 'private-link-err' : 'private-link-hint'}
              aria-invalid={Boolean(error)} />
          </Field>
          <button className="btn btn-lg" disabled={!value.trim()}>Continuar</button>
        </form>

        <aside className="manage-help" aria-labelledby="manage-help-title">
          <h2 id="manage-help-title">¿No tiene el enlace?</h2>
          <p>
            Por seguridad, el enlace no se puede recuperar con el código de la solicitud. Puede consultar en qué estado va su solicitud con
            su código y su documento, o comunicarse con la Clínica para que le ayuden.
          </p>
          <div className="row-actions">
            <Link className="btn btn-ghost" to="/consultar">Consultar mi solicitud</Link>
            <Link className="btn btn-ghost" to="/#sedes">Datos de contacto de la sede</Link>
          </div>
        </aside>
      </section>
    </div>
  );
}
