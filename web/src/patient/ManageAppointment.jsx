import { useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, errorText } from '../api.js';
import { addDays, fmtClock, fmtPlainDate, isoDate, LONG_DATE } from '../format.js';
import { Alert, Field, Spinner, StatusBadge, usePageTitle } from '../ui.jsx';
import { DATE_LABEL, EXPLAIN, StatusTrack } from './StatusLookup.jsx';
import WhatsAppContact from './WhatsAppContact.jsx';

const DAYS_SHOWN = 21;

/** Enlace privado /cita/<token>: el paciente ve, reprograma o cancela su cita. */
export default function ManageAppointment() {
  usePageTitle('Gestionar mi solicitud');
  const { token } = useParams();
  const [documentNumber, setDocumentNumber] = useState('');
  const [appt, setAppt] = useState(null);
  const [mode, setMode] = useState(null); // null | 'reschedule' | 'cancel'
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);

  const auth = { token, documentNumber: documentNumber.trim() };

  async function call(path, body, okMsg) {
    setBusy(true);
    setError('');
    try {
      setAppt(await api(`/public/manage/${path}`, { method: 'POST', body: { ...auth, ...body } }));
      setMode(null);
      setNotice(okMsg);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  if (!appt) {
    return (
      <div className="flow-page">
      <section>
        <h1>Gestionar mi solicitud</h1>
        <p className="step-lead">Por seguridad, escriba el número de documento del paciente.</p>
        <form onSubmit={(e) => { e.preventDefault(); call('view', {}, ''); }}>
          <Field label="Número de documento" htmlFor="doc">
            <input id="doc" value={documentNumber} onChange={(e) => setDocumentNumber(e.target.value)} inputMode="numeric" autoComplete="off" />
          </Field>
          <button className="btn btn-lg" disabled={busy || !documentNumber.trim()}>{busy ? 'Verificando…' : 'Continuar'}</button>
        </form>
        <Alert>{error}</Alert>
      </section>
      </div>
    );
  }

  const [dateLabel, timeLabel] = DATE_LABEL(appt.status);

  return (
    <div className="flow-page">
    <section className="manage">
      <div className="lookup-head">
        <h1>Mi solicitud <span className="mono">{appt.code}</span></h1>
        <StatusBadge status={appt.status} />
      </div>
      <Alert kind="success">{notice}</Alert>
      <Alert>{error}</Alert>
      <StatusTrack status={appt.status} />
      <p className="lookup-explain">{EXPLAIN[appt.status]}</p>
      <dl className="summary">
        <dt>Paciente</dt><dd>{appt.patientName}</dd>
        <dt>Servicio</dt><dd>{appt.specialty}</dd>
        <dt>Sede</dt><dd>{appt.site}</dd>
        <dt>Profesional</dt><dd>{appt.professional}</dd>
        <dt>{dateLabel}</dt><dd>{fmtPlainDate(appt.date, LONG_DATE)}</dd>
        <dt>{timeLabel}</dt><dd>{fmtClock(appt.time)}</dd>
      </dl>

      {appt.tooLate && (
        <Alert kind="info">
          Faltan menos de {appt.minHours} horas para la cita. Si necesita cambiarla, comuníquese con la sede.
        </Alert>
      )}

      {!mode && (appt.canReschedule || appt.canCancel) && (
        <div className="row-actions">
          {appt.canReschedule && <button className="btn" onClick={() => { setMode('reschedule'); setNotice(''); }}>Cambiar fecha u hora</button>}
          {appt.canCancel && <button className="btn btn-danger-ghost" onClick={() => { setMode('cancel'); setNotice(''); }}>Cancelar solicitud</button>}
        </div>
      )}

      {mode === 'reschedule' && (
        <Reschedule appt={appt} busy={busy} onBack={() => setMode(null)}
          onSubmit={(body) => call('reschedule', body, 'El horario cambió. La Clínica debe revisar y confirmar el nuevo horario.')} />
      )}

      {mode === 'cancel' && (
        <CancelForm busy={busy} onBack={() => setMode(null)}
          onSubmit={(reason) => call('cancel', { reason }, 'Su solicitud fue cancelada.')} />
      )}

      {['CANCELADA', 'RECHAZADA'].includes(appt.status) && (
        <div className="row-actions"><Link className="btn" to="/agendar">Solicitar una nueva cita</Link></div>
      )}

      {!mode && <WhatsAppContact contact={appt.whatsappContact} />}
    </section>
    </div>
  );
}

function Reschedule({ appt, busy, onBack, onSubmit }) {
  const [professionals, setProfessionals] = useState([]);
  const [sites, setSites] = useState([]);
  const [siteId, setSiteId] = useState(String(appt.siteId));
  const [professionalId, setProfessionalId] = useState(String(appt.professionalId));
  const [date, setDate] = useState(null);
  const [slots, setSlots] = useState(null);
  const [time, setTime] = useState('');
  const days = useMemo(() => Array.from({ length: DAYS_SHOWN }, (_, i) => addDays(isoDate(), i)), []);

  // Solo las sedes que prestan el mismo servicio.
  useEffect(() => {
    api('/catalog/sites', { params: { specialtyId: appt.specialtyId } }).then(setSites).catch(() => {});
  }, [appt.specialtyId]);

  useEffect(() => {
    api('/catalog/professionals', { params: { specialtyId: appt.specialtyId, siteId } }).then(setProfessionals).catch(() => {});
  }, [appt.specialtyId, siteId]);

  // El profesional actual puede no atender en la otra sede: se vuelve a «Sin preferencia».
  function changeSite(value) {
    setSiteId(value);
    setProfessionalId(value === String(appt.siteId) ? String(appt.professionalId) : '');
    setProfessionals([]);
    setSlots(null);
    setTime('');
  }

  useEffect(() => {
    if (!date) return;
    setSlots(null);
    setTime('');
    api('/catalog/availability', { params: { specialtyId: appt.specialtyId, siteId, professionalId, date } })
      .then(setSlots)
      .catch(() => setSlots([]));
  }, [date, professionalId, appt.specialtyId, siteId]);

  // Con "cualquier profesional" se muestra cada hora una sola vez.
  const visible = useMemo(() => {
    if (!slots || professionalId) return slots;
    return [...new Map(slots.map((s) => [s.time, s])).values()];
  }, [slots, professionalId]);

  return (
    <div className="manage-panel">
      <h2>Elija el nuevo horario</h2>
      {sites.length > 1 && (
        <Field label="Sede" htmlFor="ms">
          <select id="ms" value={siteId} onChange={(e) => changeSite(e.target.value)}>
            {sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </Field>
      )}
      <Field label="Profesional" htmlFor="mp">
        <select id="mp" value={professionalId} onChange={(e) => setProfessionalId(e.target.value)}>
          <option value="">Sin preferencia</option>
          {professionals.map((p) => <option key={p.id} value={p.id}>{p.fullName}</option>)}
        </select>
      </Field>
      <div className="day-strip" role="listbox" aria-label="Días">
        {days.map((d) => (
          <button key={d} type="button" role="option" aria-selected={d === date}
            className={`day ${d === date ? 'selected' : ''}`} onClick={() => setDate(d)}>
            <small>{fmtPlainDate(d, { weekday: 'short' })}</small>
            <strong>{fmtPlainDate(d, { day: 'numeric' })}</strong>
            <small>{fmtPlainDate(d, { month: 'short' })}</small>
          </button>
        ))}
      </div>
      {!date && <p className="muted center">Seleccione un día para ver los horarios.</p>}
      {date && !visible && <Spinner label="Buscando horarios…" />}
      {visible?.length === 0 && <Alert kind="info">No hay horarios disponibles ese día. Pruebe otro día.</Alert>}
      {visible?.length > 0 && (
        <div className="slot-grid">
          {visible.map((s) => (
            <button key={`${s.time}-${s.professionalId}`} type="button" className={`slot ${time === s.time ? 'selected' : ''}`}
              onClick={() => setTime(s.time)}>{fmtClock(s.time)}</button>
          ))}
        </div>
      )}
      <div className="wizard-nav">
        <button className="btn btn-ghost" onClick={onBack} disabled={busy}>Volver</button>
        <button className="btn" disabled={busy || !time}
          onClick={() => onSubmit({ professionalId: professionalId ? Number(professionalId) : null, siteId: Number(siteId), date, time })}>
          {busy ? 'Guardando…' : 'Confirmar cambio'}
        </button>
      </div>
    </div>
  );
}

function CancelForm({ busy, onBack, onSubmit }) {
  const [reason, setReason] = useState('');
  return (
    <div className="manage-panel">
      <h2>Cancelar la solicitud</h2>
      <Field label="Motivo" htmlFor="cr" hint="Por ejemplo: «ya no puedo asistir». No incluya información clínica.">
        <textarea id="cr" rows={3} maxLength={150} value={reason} onChange={(e) => setReason(e.target.value)} />
      </Field>
      <div className="wizard-nav">
        <button className="btn btn-ghost" onClick={onBack} disabled={busy}>Volver</button>
        <button className="btn btn-danger" disabled={busy || reason.trim().length < 3} onClick={() => onSubmit(reason.trim())}>
          {busy ? 'Cancelando…' : 'Cancelar solicitud'}
        </button>
      </div>
    </div>
  );
}
