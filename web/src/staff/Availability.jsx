import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, errorText } from '../api.js';
import { addDays, EXCEPTION_KIND, fmtDateTime, isoDate } from '../format.js';
import { Alert, Field, Modal, Spinner } from '../ui.jsx';
import { useAuth } from './StaffApp.jsx';

const KIND_HELP = {
  FESTIVO: 'Cierra la agenda de toda la clínica (o de una sede) en esos días.',
  NO_LABORABLE: 'Día en que no se atiende, sin ser festivo.',
  BLOQUEO: 'Cierra un rango de fechas u horas para una sede, un profesional o toda la clínica.',
  AUSENCIA: 'El profesional no atiende en ese rango (vacaciones, incapacidad, permiso).',
  APERTURA_EXTRA: 'Abre agenda fuera del horario semanal para un profesional en una sede.',
};
const BASE = '/admisiones';

/** Reglas de disponibilidad: festivos, días no laborables, bloqueos, ausencias y aperturas extraordinarias. */
export default function Availability() {
  const { can } = useAuth();
  const [range, setRange] = useState({ from: isoDate(), to: addDays(isoDate(), 90) });
  const [items, setItems] = useState(null);
  const [sites, setSites] = useState([]);
  const [professionals, setProfessionals] = useState([]);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState(null);
  const [creating, setCreating] = useState(false);
  const [batch, setBatch] = useState(false);

  const load = useCallback(() => {
    setError('');
    api('/staff/catalog/exceptions', { params: range }).then(setItems).catch((e) => setError(errorText(e)));
  }, [range]);
  useEffect(() => { setItems(null); load(); }, [load]);
  useEffect(() => {
    Promise.all([api('/staff/catalog/sites'), api('/staff/catalog/professionals')])
      .then(([s, p]) => { setSites(s); setProfessionals(p); }).catch(() => {});
  }, []);

  async function remove(e) {
    setError('');
    try {
      await api(`/staff/catalog/exceptions/${e.id}`, { method: 'DELETE' });
      setNotice({ text: `${EXCEPTION_KIND[e.kind]} eliminado. La agenda de ese rango vuelve a regirse por el horario semanal.` });
      load();
    } catch (err) {
      setError(errorText(err));
    }
  }

  const scope = (e) => [e.siteName, e.professionalName].filter(Boolean).join(' · ') || 'Toda la clínica';

  return (
    <div>
      <div className="page-head">
        <div>
          <h1>Disponibilidad</h1>
          <p className="muted">
            El horario semanal de cada profesional se configura en{' '}
            {can('catalog:manage') ? <Link to={`${BASE}/profesionales`}>Profesionales</Link> : 'Profesionales'} y el horario de atención en{' '}
            {can('catalog:manage') ? <Link to={`${BASE}/sedes`}>Sedes</Link> : 'Sedes'}. Aquí se registran las excepciones a ese horario.
          </p>
        </div>
        {can('schedules:manage') && (
          <div className="row-actions">
            <button type="button" className="btn btn-ghost" onClick={() => setBatch(true)}>Registrar varios festivos</button>
            <button type="button" className="btn" onClick={() => setCreating(true)}>Nueva excepción</button>
          </div>
        )}
      </div>

      {notice && (
        <Alert kind={notice.affected ? 'warning' : 'success'}>
          {notice.text}
          {notice.affected > 0 && (
            <> Hay <strong>{notice.affected}</strong> solicitud(es) o cita(s) activa(s) en ese rango: <strong>no se cancelaron</strong>.
              Revíselas en el asistente de gestión del <Link to={BASE}>Inicio</Link> y reprográmelas o cancélelas.</>
          )}
        </Alert>
      )}
      <Alert>{error}</Alert>

      <div className="filters">
        <label className="inline-label">Desde <input type="date" value={range.from} onChange={(e) => e.target.value && setRange((r) => ({ ...r, from: e.target.value }))} /></label>
        <label className="inline-label">hasta <input type="date" value={range.to} min={range.from} onChange={(e) => e.target.value && setRange((r) => ({ ...r, to: e.target.value }))} /></label>
      </div>

      {!items ? (error ? null : <Spinner />) : items.length === 0 ? (
        <p className="empty">No hay festivos, bloqueos, ausencias ni aperturas registrados en ese rango.</p>
      ) : (
        <div className="table-wrap">
          <table className="table responsive">
            <thead><tr><th>Tipo</th><th>Aplica a</th><th>Desde</th><th>Hasta</th><th>Motivo</th><th>Citas afectadas</th><th>Registró</th><th /></tr></thead>
            <tbody>
              {items.map((e) => (
                <tr key={e.id}>
                  <td data-label="Tipo"><span className={`badge ${e.kind === 'APERTURA_EXTRA' ? 'badge-green' : 'badge-orange'}`}>{EXCEPTION_KIND[e.kind]}</span></td>
                  <td data-label="Aplica a">{scope(e)}</td>
                  <td data-label="Desde">{fmtDateTime(e.startAt)}</td>
                  <td data-label="Hasta">{fmtDateTime(e.endAt)}</td>
                  <td data-label="Motivo">{e.reason || '—'}</td>
                  <td data-label="Citas afectadas">{e.affectedAppointments > 0 ? <span className="badge badge-red">{e.affectedAppointments}</span> : '0'}</td>
                  <td data-label="Registró">{e.createdBy || '—'}</td>
                  <td data-label="">{can('schedules:manage') && <button type="button" className="btn btn-danger-ghost btn-sm" onClick={() => remove(e)}>Eliminar</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {batch && (
        <HolidaysModal sites={sites} onClose={() => setBatch(false)}
          onSaved={({ created, skipped, affectedAppointments }) => {
            setBatch(false);
            setNotice({ text: `Días registrados: ${created}. Omitidos por estar ya registrados: ${skipped}. La lista muestra solo el rango filtrado.`, affected: affectedAppointments });
            load();
          }} />
      )}

      {creating && (
        <ExceptionModal sites={sites} professionals={professionals} onClose={() => setCreating(false)}
          onSaved={(kind, affected) => {
            setCreating(false);
            setNotice({ text: `${EXCEPTION_KIND[kind]} registrado.`, affected });
            load();
          }} />
      )}
    </div>
  );
}

/** Una línea por día: «AAAA-MM-DD» o «DD/MM/AAAA», con el nombre opcional a continuación. */
function parseDays(text) {
  const items = [];
  const bad = [];
  for (const line of text.split('\n').map((l) => l.trim()).filter(Boolean)) {
    const m = line.match(/^(?:(\d{4})-(\d{2})-(\d{2})|(\d{1,2})\/(\d{1,2})\/(\d{4}))(?:[\s,;]+(.*))?$/);
    const date = m && (m[1] ? `${m[1]}-${m[2]}-${m[3]}` : `${m[6]}-${m[5].padStart(2, '0')}-${m[4].padStart(2, '0')}`);
    const real = date && new Date(`${date}T00:00:00Z`);
    if (!real || Number.isNaN(real.getTime()) || real.toISOString().slice(0, 10) !== date) bad.push(line);
    else items.push({ date, reason: m[7]?.trim().slice(0, 200) || null });
  }
  return { items, bad };
}

function HolidaysModal({ sites, onClose, onSaved }) {
  const [text, setText] = useState('');
  const [kind, setKind] = useState('FESTIVO');
  const [siteId, setSiteId] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const { items, bad } = parseDays(text);

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      onSaved(await api('/staff/catalog/exceptions/holidays', { method: 'POST', body: { kind, siteId: siteId ? Number(siteId) : null, items } }));
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title="Registrar varios festivos" onClose={onClose} wide footer={<>
      <button type="button" className="btn btn-ghost" onClick={onClose}>Volver</button>
      <button className="btn" form="holidays-form" disabled={busy || !items.length || bad.length > 0}>{busy ? 'Guardando…' : `Registrar días (${items.length})`}</button>
    </>}>
      <form id="holidays-form" onSubmit={submit}>
        <Alert>{error}</Alert>
        <div className="form-grid">
          <Field label="Tipo" htmlFor="hk">
            <select id="hk" value={kind} onChange={(e) => setKind(e.target.value)}>
              <option value="FESTIVO">{EXCEPTION_KIND.FESTIVO}</option>
              <option value="NO_LABORABLE">{EXCEPTION_KIND.NO_LABORABLE}</option>
            </select>
          </Field>
          <Field label="Sede" htmlFor="hs">
            <select id="hs" value={siteId} onChange={(e) => setSiteId(e.target.value)}>
              <option value="">Todas las sedes</option>
              {sites.filter((s) => s.active).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </Field>
        </div>
        <Field label="Fechas" htmlFor="hd" hint="Una por línea: AAAA-MM-DD o DD/MM/AAAA, y opcionalmente el nombre. Escriba las fechas del calendario aprobado por la Clínica: no se precargan.">
          <textarea id="hd" rows={8} value={text} onChange={(e) => setText(e.target.value)} aria-describedby="hd-hint" />
        </Field>
        {bad.length > 0 && <Alert kind="warning">No se entiende: {bad.slice(0, 3).join(' | ')}</Alert>}
        <p className="muted small">Cierran el día completo. No cancelan solicitudes ni citas existentes.</p>
      </form>
    </Modal>
  );
}

function ExceptionModal({ sites, professionals, onClose, onSaved }) {
  const today = isoDate();
  const [form, setForm] = useState({ kind: 'FESTIVO', siteId: '', professionalId: '', dateFrom: today, dateTo: today, allDay: true, timeFrom: '08:00', timeTo: '12:00', reason: '' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }));

  const extra = form.kind === 'APERTURA_EXTRA';
  const needsProfessional = extra || form.kind === 'AUSENCIA';
  const allDay = form.allDay && !extra;
  const professional = professionals.find((p) => String(p.id) === form.professionalId);
  const siteOptions = extra && professional ? sites.filter((s) => professional.siteIds.includes(s.id)) : sites;

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const res = await api('/staff/catalog/exceptions', {
        method: 'POST',
        body: {
          kind: form.kind,
          siteId: form.siteId ? Number(form.siteId) : null,
          professionalId: form.professionalId ? Number(form.professionalId) : null,
          dateFrom: form.dateFrom,
          dateTo: extra ? form.dateFrom : form.dateTo,
          ...(allDay ? {} : { timeFrom: form.timeFrom, timeTo: form.timeTo }),
          reason: form.reason.trim() || null,
        },
      });
      onSaved(form.kind, res.affectedAppointments);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title="Nueva excepción de agenda" onClose={onClose} wide footer={<>
      <button type="button" className="btn btn-ghost" onClick={onClose}>Volver</button>
      <button className="btn" form="exception-form" disabled={busy}>{busy ? 'Guardando…' : 'Registrar'}</button>
    </>}>
      <form id="exception-form" onSubmit={submit}>
        <Alert>{error}</Alert>
        <Field label="Tipo" htmlFor="ek" hint={KIND_HELP[form.kind]}>
          <select id="ek" value={form.kind} onChange={set('kind')} aria-describedby="ek-hint">
            {Object.entries(EXCEPTION_KIND).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
        </Field>
        <div className="form-grid">
          <Field label="Profesional" htmlFor="ep" required={needsProfessional}>
            <select id="ep" value={form.professionalId} onChange={set('professionalId')} required={needsProfessional}>
              <option value="">{needsProfessional ? 'Seleccione…' : 'Todos los profesionales'}</option>
              {professionals.filter((p) => p.active).map((p) => <option key={p.id} value={p.id}>{p.fullName}</option>)}
            </select>
          </Field>
          <Field label="Sede" htmlFor="es" required={extra}>
            <select id="es" value={form.siteId} onChange={set('siteId')} required={extra}>
              <option value="">{extra ? 'Seleccione…' : 'Todas las sedes'}</option>
              {siteOptions.filter((s) => s.active).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </Field>
        </div>
        <div className="form-grid">
          <Field label={extra ? 'Fecha' : 'Desde el día'} htmlFor="ef" required>
            <input id="ef" type="date" min={today} value={form.dateFrom} required
              onChange={(e) => setForm((f) => ({ ...f, dateFrom: e.target.value, dateTo: f.dateTo < e.target.value ? e.target.value : f.dateTo }))} />
          </Field>
          {!extra && (
            <Field label="Hasta el día" htmlFor="et" required>
              <input id="et" type="date" min={form.dateFrom} value={form.dateTo} onChange={set('dateTo')} required />
            </Field>
          )}
        </div>
        {!extra && (
          <label className="check"><input type="checkbox" checked={form.allDay} onChange={set('allDay')} /><span>Días completos</span></label>
        )}
        {!allDay && (
          <div className="form-grid">
            <Field label={extra ? 'Desde' : 'Desde la hora (primer día)'} htmlFor="eh"><input id="eh" type="time" value={form.timeFrom} onChange={set('timeFrom')} required /></Field>
            <Field label={extra ? 'Hasta' : 'Hasta la hora (último día)'} htmlFor="eu"><input id="eu" type="time" value={form.timeTo} onChange={set('timeTo')} required /></Field>
          </div>
        )}
        <Field label="Motivo" htmlFor="er" hint="Opcional. Por ejemplo: «Festivo», «Vacaciones», «Mantenimiento de la sede».">
          <input id="er" maxLength={200} value={form.reason} onChange={set('reason')} aria-describedby="er-hint" />
        </Field>
        {!extra && (
          <p className="muted small">
            Un cierre no cancela solicitudes ni citas existentes: al registrar se le informará cuántas quedan en ese rango para que las gestione.
          </p>
        )}
      </form>
    </Modal>
  );
}
