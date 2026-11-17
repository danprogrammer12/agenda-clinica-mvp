import { useCallback, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, errorText } from '../api.js';
import { fmtDate, fmtDateTime, fmtTime } from '../format.js';
import { Alert, Drawer, Field, Pager, Spinner, StatusBadge } from '../ui.jsx';
import { useAuth } from './StaffApp.jsx';
import VerbalConsentModal from './VerbalConsentModal.jsx';

const EVIDENCE_LABEL = { LLAMADA: 'llamada', PRESENCIAL: 'en persona', VIDEOLLAMADA: 'videollamada', MENSAJE_ESCRITO: 'mensaje escrito' };

/** De dónde viene cada autorización: nunca se presenta una más fuerte de lo que es. */
function consentOrigin(c) {
  if (c.channel === 'PORTAL') {
    return c.phoneVerified ? 'Portal, con teléfono verificado por código' : 'Portal, sin evidencia de verificación (anterior a la verificación por código)';
  }
  if (c.channel === 'VERBAL') {
    return `Verbal (${EVIDENCE_LABEL[c.evidenceType] ?? c.evidenceType}), registrada por ${c.recordedBy ?? 'el personal'}${c.purpose ? ` · finalidad: ${c.purpose}` : ''}`;
  }
  return 'Verbal al crear la cita, registrada por el personal';
}

const CONSENT_LABEL = { TRATAMIENTO_DATOS: 'Tratamiento de datos', CONTACTO_NOTIFICACIONES: 'Contacto y notificaciones' };

/** Pacientes: búsqueda por documento o nombre, historial de solicitudes y actualización de contacto. */
export default function Patients() {
  const [params, setParams] = useSearchParams();
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [q, setQ] = useState(params.get('q') || '');

  const query = params.get('q') || '';
  const page = Number(params.get('page') || 1);
  const openId = params.get('id');

  const load = useCallback(() => {
    setError('');
    api('/staff/patients', { params: { q: query, page, pageSize: 25 } }).then(setData).catch((e) => setError(errorText(e)));
  }, [query, page]);
  useEffect(() => { setData(null); load(); }, [load]);

  function update(changes) {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(changes)) (v ? next.set(k, v) : next.delete(k));
    setParams(next);
  }

  return (
    <div>
      <div className="page-head">
        <div>
          <h1>Pacientes</h1>
          <p className="muted">Solo datos de identificación y contacto. Cada paciente se identifica por su documento: no puede duplicarse.</p>
        </div>
      </div>

      <form className="filters" onSubmit={(e) => { e.preventDefault(); update({ q, page: '' }); }}>
        <input type="search" placeholder="Buscar por número de documento o nombre" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Buscar paciente" />
        <button className="btn btn-sm" type="submit">Buscar</button>
        {query && <button type="button" className="btn btn-ghost btn-sm" onClick={() => { setQ(''); update({ q: '', page: '' }); }}>Limpiar</button>}
      </form>

      <Alert>{error}</Alert>
      {error ? null : !data ? <Spinner /> : data.items.length === 0 ? (
        <p className="empty">{query ? 'No hay pacientes que coincidan con la búsqueda.' : 'Aún no hay pacientes registrados. Se crean al recibir la primera solicitud.'}</p>
      ) : (
        <>
          <div className="table-wrap">
            <table className="table responsive">
              <thead><tr><th>Documento</th><th>Nombre</th><th>Teléfono</th><th>Correo</th><th>Solicitudes</th><th>Última fecha de cita</th><th /></tr></thead>
              <tbody>
                {data.items.map((p) => (
                  <tr key={p.id} className="clickable" onClick={() => update({ id: String(p.id) })}>
                    <td data-label="Documento" className="mono">{p.documentType} {p.documentNumber}</td>
                    <td data-label="Nombre"><strong>{p.fullName}</strong></td>
                    <td data-label="Teléfono">{p.phone}</td>
                    <td data-label="Correo">{p.email || '—'}</td>
                    <td data-label="Solicitudes">{p.requestCount}</td>
                    <td data-label="Última fecha de cita">{p.lastAppointmentAt ? fmtDate(p.lastAppointmentAt) : '—'}</td>
                    <td data-label=""><button type="button" className="btn btn-ghost btn-sm" onClick={(e) => { e.stopPropagation(); update({ id: String(p.id) }); }}>Ver</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pager page={page} total={data.total} pageSize={data.pageSize} noun="paciente" onPage={(p) => update({ page: String(p) })} />
        </>
      )}

      {openId && (
        <Drawer title="Paciente" onClose={() => update({ id: '' })}>
          <PatientDetail id={openId} onSaved={load} />
        </Drawer>
      )}
    </div>
  );
}

function PatientDetail({ id, onSaved }) {
  const { can } = useAuth();
  const [p, setP] = useState(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState(null);
  const [busy, setBusy] = useState(false);
  const [consentOpen, setConsentOpen] = useState(false);

  const load = useCallback(() => api(`/staff/patients/${id}`).then(setP).catch((e) => setError(errorText(e))), [id]);
  useEffect(() => { setP(null); setEditing(false); load(); }, [load]);

  function startEdit() {
    const [first, ...rest] = p.fullName.split(' ');
    setForm({ firstNames: p.firstNames || first, lastNames: p.lastNames || rest.join(' '), phone: p.phone, email: p.email || '' });
    setNotice('');
    setEditing(true);
  }

  async function save(e) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api(`/staff/patients/${id}`, { method: 'PATCH', body: Object.fromEntries(Object.entries(form).map(([k, v]) => [k, v.trim()])) });
      setEditing(false);
      setNotice('Datos del paciente actualizados.');
      await load();
      onSaved();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  if (!p) return error ? <Alert>{error}</Alert> : <Spinner />;
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const now = Date.now();
  const upcoming = p.appointments.filter((a) => new Date(a.startAt) >= now);
  const past = p.appointments.filter((a) => new Date(a.startAt) < now);

  return (
    <div className="detail-grid single" style={{ marginTop: 0 }}>
      <section className="panel">
        <div className="panel-head">
          <h2>{p.fullName}</h2>
          {can('patients:manage') && !editing && <button type="button" className="btn btn-ghost btn-sm" onClick={startEdit}>Actualizar datos</button>}
        </div>
        <Alert kind="success">{notice}</Alert>
        <Alert>{error}</Alert>
        {!editing ? (
          <dl className="summary">
            <dt>Documento</dt><dd className="mono">{p.documentType} {p.documentNumber}</dd>
            <dt>Teléfono</dt><dd>{p.phone}</dd>
            <dt>Correo</dt><dd>{p.email || '—'}</dd>
            <dt>Registrado</dt><dd>{fmtDateTime(p.createdAt)}</dd>
            <dt>Última actualización</dt><dd>{fmtDateTime(p.updatedAt)}</dd>
          </dl>
        ) : (
          <form onSubmit={save} className="dialog-body">
            <p className="muted small">El documento identifica al paciente y no se edita aquí. El cambio queda en la bitácora a su nombre.</p>
            <div className="form-grid">
              <Field label="Nombres" htmlFor="pf"><input id="pf" maxLength={60} value={form.firstNames} onChange={set('firstNames')} required /></Field>
              <Field label="Apellidos" htmlFor="pl"><input id="pl" maxLength={60} value={form.lastNames} onChange={set('lastNames')} required /></Field>
              <Field label="Teléfono" htmlFor="pp"><input id="pp" type="tel" value={form.phone} onChange={set('phone')} required /></Field>
              <Field label="Correo (opcional)" htmlFor="pe"><input id="pe" type="email" value={form.email} onChange={set('email')} /></Field>
            </div>
            <div className="row-actions">
              <button className="btn" disabled={busy}>{busy ? 'Guardando…' : 'Guardar'}</button>
              <button type="button" className="btn btn-ghost" onClick={() => setEditing(false)}>Cancelar</button>
            </div>
          </form>
        )}
      </section>

      <AppointmentList title="Solicitudes y citas próximas" items={upcoming} empty="No tiene solicitudes ni citas próximas." />
      <AppointmentList title="Citas y solicitudes anteriores" items={past} empty="Sin historial anterior." />

      <section className="panel">
        <div className="panel-head">
          <h2>Autorizaciones registradas</h2>
          {can('consents:manage') && <button type="button" className="btn btn-ghost btn-sm" onClick={() => setConsentOpen(true)}>Registrar autorización verbal</button>}
        </div>
        {p.consents.length === 0 ? <p className="empty">Sin registros.</p> : (
          <ul className="notif-list">
            {p.consents.map((c, i) => (
              <li key={i}>
                <span>{CONSENT_LABEL[c.consentType] || c.consentType}</span>
                <span className={`badge ${c.granted ? 'badge-green' : 'badge-gray'}`}>{c.granted ? 'Otorgada' : 'No otorgada'}</span>
                <span className="muted small">{consentOrigin(c)} · texto {c.textVersion}{c.appointmentCode ? ` · ${c.appointmentCode}` : ''}</span>
                <time>{fmtDateTime(c.createdAt)}</time>
              </li>
            ))}
          </ul>
        )}
      </section>
      {consentOpen && (
        <VerbalConsentModal patientId={p.id} onClose={() => setConsentOpen(false)}
          onSaved={() => { setConsentOpen(false); setNotice('Autorización registrada.'); load(); }} />
      )}
    </div>
  );
}

function AppointmentList({ title, items, empty }) {
  return (
    <section className="panel">
      <h2>{title} <small>({items.length})</small></h2>
      {items.length === 0 ? <p className="empty">{empty}</p> : (
        <ul className="item-list">
          {items.map((a) => (
            <li key={a.id}>
              <span className="item-time">{fmtDate(a.startAt).replace(/\s\d{4}$/, '')}<br />{fmtTime(a.startAt)}</span>
              <div>
                <strong><Link className="mono" to={`/admisiones/solicitudes/${a.id}`}>{a.code}</Link> · {a.specialtyName}</strong>
                <small>{a.professionalName} · {a.siteName}</small>
              </div>
              <StatusBadge status={a.status} short />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
