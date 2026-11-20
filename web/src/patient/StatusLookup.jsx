import { useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { api, errorText } from '../api.js';
import { fmtClock, fmtDateTime, fmtPlainDate, LONG_DATE } from '../format.js';
import { Alert, Field, StatusBadge, usePageTitle } from '../ui.jsx';
import WhatsAppContact from './WhatsAppContact.jsx';

// Qué significa cada estado para el paciente. Solo CONFIRMADA (y registrada) equivale a tener cita.
export const EXPLAIN = {
  PENDIENTE: 'Recibimos su solicitud y está pendiente de revisión. Todavía no es una cita confirmada.',
  EN_GESTION: 'El personal de la Clínica está revisando su solicitud. Todavía no es una cita confirmada.',
  INFO_SOLICITADA: 'La Clínica necesita información adicional para continuar con su solicitud.',
  CONFIRMADA: 'Su cita está confirmada para la fecha y la hora indicadas.',
  REGISTRADA_EN_SALUDSYSTEM12: 'Su cita está confirmada para la fecha y la hora indicadas.',
  REPROGRAMADA: 'Su solicitud cambió de fecha u hora. La Clínica debe confirmarla nuevamente.',
  ATENDIDA: 'Esta cita ya fue atendida.',
  NO_ASISTIO: 'La Clínica registró que no asistió a esta cita. Si necesita una nueva, puede solicitarla.',
  RECHAZADA: 'No fue posible atender esta solicitud. Si lo necesita, puede enviar una nueva.',
  CANCELADA: 'Esta solicitud fue cancelada. Si lo necesita, puede enviar una nueva.',
};

export const DATE_LABEL = (status) => (
  ['CONFIRMADA', 'REGISTRADA_EN_SALUDSYSTEM12', 'ATENDIDA'].includes(status) ? ['Fecha', 'Hora'] : ['Fecha solicitada', 'Horario solicitado']
);

// Avance de una solicitud en el flujo normal. Los estados que cierran la solicitud sin cita (rechazada, cancelada, no asistió)
// no muestran avance: lo dice la etiqueta y la explicación.
const TRACK = ['Recibida', 'En revisión', 'Confirmada', 'Atendida'];
const TRACK_STAGE = {
  PENDIENTE: 0, EN_GESTION: 1, INFO_SOLICITADA: 1, REPROGRAMADA: 1, CONFIRMADA: 2, REGISTRADA_EN_SALUDSYSTEM12: 2, ATENDIDA: 3,
};

export function StatusTrack({ status }) {
  const stage = TRACK_STAGE[status];
  if (stage === undefined) return null;
  return (
    <ol className="track" aria-label="Avance de la solicitud">
      {TRACK.map((label, i) => (
        <li key={label} className={i === stage ? 'current' : i < stage ? 'done' : ''} aria-current={i === stage ? 'step' : undefined}>
          {label}{i < stage && <span className="sr-only"> (listo)</span>}
        </li>
      ))}
    </ol>
  );
}

export default function StatusLookup() {
  usePageTitle('Consultar mi solicitud');
  const location = useLocation();
  const [code, setCode] = useState(location.state?.code || '');
  const [documentNumber, setDocumentNumber] = useState('');
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  async function submit(e) {
    e.preventDefault();
    setError('');
    setResult(null);
    setLoading(true);
    try {
      setResult(await api('/public/requests/lookup', { method: 'POST', body: { code: code.trim(), documentNumber: documentNumber.trim() } }));
    } catch (err) {
      setError(errorText(err));
    } finally {
      setLoading(false);
    }
  }

  const [dateLabel, timeLabel] = DATE_LABEL(result?.status);

  return (
    <div className="flow-page">
      <section>
        <h1>Consultar mi solicitud</h1>
        <p className="step-lead">Escriba el código que recibió al enviar la solicitud y el número de documento del paciente.</p>
        <form onSubmit={submit} className="lookup-form">
          <Field label="Código de solicitud" htmlFor="code" hint="Ejemplo: SOL-000123">
            <input id="code" value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} placeholder="SOL-000000" autoComplete="off" aria-describedby="code-hint" />
          </Field>
          <Field label="Número de documento del paciente" htmlFor="doc">
            <input id="doc" value={documentNumber} onChange={(e) => setDocumentNumber(e.target.value)} inputMode="numeric" autoComplete="off" />
          </Field>
          <button className="btn btn-lg" disabled={loading || !code || !documentNumber}>{loading ? 'Consultando…' : 'Consultar'}</button>
        </form>
        <Alert>{error}</Alert>
        {result && (
          <div className="lookup-result" aria-live="polite">
            <div className="lookup-head">
              <div>
                <p className="lookup-label">Solicitud</p>
                <strong className="mono lookup-code">{result.code}</strong>
              </div>
              <StatusBadge status={result.status} />
            </div>
            <StatusTrack status={result.status} />
            <p className="lookup-explain">{EXPLAIN[result.status]}</p>
            {result.infoRequest && (
              <Alert kind="warning"><strong>Mensaje de la Clínica:</strong> {result.infoRequest}</Alert>
            )}
            <dl className="summary">
              <dt>Paciente</dt><dd>{result.patientName}</dd>
              <dt>Servicio</dt><dd>{result.service}</dd>
              <dt>Sede</dt><dd>{result.site}</dd>
              <dt>Profesional</dt><dd>{result.professional}</dd>
              <dt>{dateLabel}</dt><dd>{fmtPlainDate(result.date, LONG_DATE)}</dd>
              <dt>{timeLabel}</dt><dd>{fmtClock(result.time)}</dd>
              <dt>Solicitud recibida</dt><dd>{fmtDateTime(result.receivedAt)}</dd>
            </dl>
            <p className="manage-hint">
              ¿Quiere cambiar la fecha u hora, o cancelar? Use <Link to="/gestionar">Gestionar mi solicitud</Link> con el enlace privado
              que recibió al enviarla.
            </p>
            <WhatsAppContact contact={result.whatsappContact} />
          </div>
        )}
      </section>
    </div>
  );
}
