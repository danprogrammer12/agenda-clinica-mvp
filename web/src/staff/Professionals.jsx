import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, errorText } from '../api.js';
import { WEEKDAYS } from '../format.js';
import { Alert, Field, Modal, Spinner } from '../ui.jsx';
import { useAuth } from './StaffApp.jsx';
import { refreshCatalog } from './useCatalog.js';

/** Profesionales: datos, servicios que prestan, sedes donde atienden y horario semanal. */
export default function Professionals() {
  const { can } = useAuth();
  const [items, setItems] = useState(null);
  const [services, setServices] = useState([]);
  const [sites, setSites] = useState([]);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [editing, setEditing] = useState(null);
  const [scheduleOf, setScheduleOf] = useState(null); // id

  const load = () => Promise.all([
    api('/staff/catalog/professionals'), api('/staff/catalog/services'), api('/staff/catalog/sites'),
  ]).then(([p, sv, st]) => { setItems(p); setServices(sv); setSites(st); }).catch((e) => setError(errorText(e)));
  useEffect(() => { load(); }, []);
  const changed = (msg) => { setEditing(null); if (msg) setNotice(msg); refreshCatalog(); return load(); };

  async function toggle(p) {
    setError('');
    try {
      await api(`/staff/catalog/professionals/${p.id}`, { method: 'PATCH', body: { active: !p.active } });
      changed(`${p.fullName}: ${p.active ? 'desactivado' : 'activado'}.`);
    } catch (e) {
      setError(errorText(e));
    }
  }

  const name = (list, id) => list.find((x) => x.id === id)?.name ?? '—';
  const current = items?.find((p) => p.id === scheduleOf);

  return (
    <div>
      <div className="page-head">
        <div>
          <h1>Profesionales</h1>
          <p className="muted">Un profesional aparece en el portal cuando está activo, tiene al menos un servicio y un horario en una sede.</p>
        </div>
        <button type="button" className="btn" onClick={() => setEditing({})}>Nuevo profesional</button>
      </div>
      <Alert kind="success">{notice}</Alert>
      <Alert>{error}</Alert>
      {!items ? <Spinner /> : items.length === 0 ? (
        <div className="panel empty">
          <p>Aún no hay profesionales registrados. Registre primero las <Link to="/admisiones/sedes">sedes</Link> y los <Link to="/admisiones/servicios">servicios</Link>.</p>
          <button type="button" className="btn" onClick={() => setEditing({})}>Registrar el primer profesional</button>
        </div>
      ) : (
        <div className="table-wrap">
          <table className="table responsive">
            <thead><tr><th>Profesional</th><th>Servicios</th><th>Sedes</th><th>Horario semanal</th><th>Estado</th><th /></tr></thead>
            <tbody>
              {items.map((p) => (
                <tr key={p.id} className={p.active ? '' : 'inactive'}>
                  <td data-label="Profesional"><strong>{p.fullName}</strong></td>
                  <td data-label="Servicios">
                    {p.serviceIds.length === 0 ? <span className="badge badge-orange">Sin servicios</span>
                      : <div className="chips">{p.serviceIds.map((id) => <span className="chip" key={id}>{name(services, id)}</span>)}</div>}
                  </td>
                  <td data-label="Sedes">
                    {p.siteIds.length === 0 ? <span className="badge badge-orange">Sin sedes</span>
                      : <div className="chips">{p.siteIds.map((id) => <span className="chip" key={id}>{name(sites, id)}</span>)}</div>}
                  </td>
                  <td data-label="Horario">
                    {p.schedules.length === 0 ? <span className="badge badge-orange">Sin horario</span> : `${p.schedules.length} bloque${p.schedules.length === 1 ? '' : 's'}`}
                  </td>
                  <td data-label="Estado">{p.active ? <span className="badge badge-green">Activo</span> : <span className="badge badge-gray">Inactivo</span>}</td>
                  <td data-label="" className="row-actions">
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => setEditing(p)}>Editar</button>
                    {can('schedules:manage') && <button type="button" className="btn btn-ghost btn-sm" onClick={() => setScheduleOf(p.id)}>Horario</button>}
                    <Link className="btn btn-ghost btn-sm" to={`/admisiones/solicitudes?professionalId=${p.id}&sort=start`}>Agenda</Link>
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => toggle(p)}>{p.active ? 'Desactivar' : 'Activar'}</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {editing && <ProfessionalModal professional={editing} services={services} sites={sites} onClose={() => setEditing(null)} onSaved={changed} />}
      {current && <ScheduleModal professional={current} sites={sites} onClose={() => setScheduleOf(null)} onChanged={() => changed()} />}
    </div>
  );
}

function CheckGroup({ legend, options, value, onChange, empty }) {
  const toggle = (id) => onChange(value.includes(id) ? value.filter((x) => x !== id) : [...value, id]);
  return (
    <fieldset style={{ border: 0, padding: 0, margin: '0 0 1rem' }}>
      <legend style={{ fontWeight: 600, fontSize: '.88rem', marginBottom: '.4rem', padding: 0 }}>{legend}</legend>
      {options.length === 0 ? <p className="muted small">{empty}</p> : (
        <div className="check-group">
          {options.map((o) => (
            <label className="check" key={o.id}>
              <input type="checkbox" checked={value.includes(o.id)} onChange={() => toggle(o.id)} />
              <span>{o.name}{!o.active && <span className="muted"> (deshabilitado)</span>}</span>
            </label>
          ))}
        </div>
      )}
    </fieldset>
  );
}

function ProfessionalModal({ professional, services, sites, onClose, onSaved }) {
  const [fullName, setFullName] = useState(professional.fullName || '');
  const [serviceIds, setServiceIds] = useState(professional.serviceIds || []);
  const [siteIds, setSiteIds] = useState(professional.siteIds || []);
  const [active, setActive] = useState(professional.active ?? true);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError('');
    const body = { fullName: fullName.trim(), serviceIds, siteIds, active };
    try {
      if (professional.id) await api(`/staff/catalog/professionals/${professional.id}`, { method: 'PATCH', body });
      else await api('/staff/catalog/professionals', { method: 'POST', body });
      onSaved(`Profesional «${body.fullName}» guardado.`);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title={professional.id ? 'Editar profesional' : 'Nuevo profesional'} onClose={onClose} wide footer={<>
      <button type="button" className="btn btn-ghost" onClick={onClose}>Volver</button>
      <button className="btn" form="professional-form" disabled={busy}>{busy ? 'Guardando…' : 'Guardar'}</button>
    </>}>
      <form id="professional-form" onSubmit={submit}>
        <Alert>{error}</Alert>
        <Field label="Nombre completo" htmlFor="pn" required hint="Como debe verlo el paciente, por ejemplo con el tratamiento profesional.">
          <input id="pn" maxLength={120} value={fullName} onChange={(e) => setFullName(e.target.value)} required />
        </Field>
        <CheckGroup legend="Servicios que presta" options={services} value={serviceIds} onChange={setServiceIds} empty="No hay servicios registrados." />
        <CheckGroup legend="Sedes donde atiende" options={sites} value={siteIds} onChange={setSiteIds} empty="No hay sedes registradas." />
        <label className="check"><input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} /><span>Activo: puede recibir solicitudes.</span></label>
      </form>
    </Modal>
  );
}

/** Horario semanal del profesional. El servidor impide solapamientos y horarios fuera de la sede. */
function ScheduleModal({ professional, sites, onClose, onChanged }) {
  const ownSites = sites.filter((s) => professional.siteIds.includes(s.id));
  const [form, setForm] = useState({ siteId: ownSites[0]?.id ?? '', weekday: 1, start: '08:00', end: '12:00' });
  const [days, setDays] = useState([1]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const siteName = (id) => sites.find((s) => s.id === id)?.name ?? '—';

  async function add(e) {
    e.preventDefault();
    setBusy(true);
    setError('');
    const failed = [];
    for (const weekday of [...days].sort()) {
      try {
        await api(`/staff/catalog/professionals/${professional.id}/schedules`, {
          method: 'POST', body: { siteId: Number(form.siteId), weekday, start: form.start, end: form.end },
        });
      } catch (err) {
        failed.push(`${WEEKDAYS[weekday - 1]}: ${errorText(err)}`);
      }
    }
    if (failed.length) setError(failed.join(' · '));
    await onChanged();
    setBusy(false);
  }

  async function remove(id) {
    setError('');
    try {
      await api(`/staff/catalog/schedules/${id}`, { method: 'DELETE' });
      await onChanged();
    } catch (err) {
      setError(errorText(err));
    }
  }

  return (
    <Modal title={`Horario semanal · ${professional.fullName}`} onClose={onClose} wide footer={
      <button type="button" className="btn btn-ghost" onClick={onClose}>Cerrar</button>
    }>
      <Alert>{error}</Alert>
      <dl className="schedule-grid">
        {WEEKDAYS.map((d, i) => {
          const blocks = professional.schedules.filter((s) => s.weekday === i + 1);
          return (
            <div key={d} style={{ display: 'contents' }}>
              <dt>{d}</dt>
              <dd>
                {blocks.length === 0 ? <span className="muted small">Sin atención</span> : blocks.map((b) => (
                  <span className="block-chip" key={b.id}>
                    {b.start}–{b.end} · {siteName(b.siteId)}
                    <button type="button" onClick={() => remove(b.id)} aria-label={`Quitar ${d} ${b.start}–${b.end}`}>×</button>
                  </span>
                ))}
              </dd>
            </div>
          );
        })}
      </dl>

      <h3>Agregar bloque de atención</h3>
      {ownSites.length === 0 ? <Alert kind="warning">Asocie primero al profesional con una sede (botón «Editar»).</Alert> : (
        <form onSubmit={add}>
          <div className="check-group" role="group" aria-label="Días" style={{ marginBottom: '.75rem' }}>
            {WEEKDAYS.map((d, i) => (
              <label className="check" key={d}>
                <input type="checkbox" checked={days.includes(i + 1)}
                  onChange={() => setDays((x) => (x.includes(i + 1) ? x.filter((n) => n !== i + 1) : [...x, i + 1]))} />
                <span>{d}</span>
              </label>
            ))}
          </div>
          <div className="inline-form">
            <Field label="Sede" htmlFor="ss">
              <select id="ss" value={form.siteId} onChange={set('siteId')}>{ownSites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
            </Field>
            <Field label="Desde" htmlFor="sf"><input id="sf" type="time" value={form.start} onChange={set('start')} required /></Field>
            <Field label="Hasta" htmlFor="su"><input id="su" type="time" value={form.end} onChange={set('end')} required /></Field>
            <button className="btn" disabled={busy || days.length === 0}>{busy ? 'Agregando…' : 'Agregar'}</button>
          </div>
          <p className="muted small" style={{ marginTop: '.6rem' }}>
            Los turnos se generan dentro de cada bloque según la duración del servicio (si el profesional tiene agenda sincronizada de SaludSystem12, se ofrecen los turnos de allá). Un bloque no puede cruzarse con otro del
            mismo profesional ni salirse del horario de la sede.
          </p>
        </form>
      )}
    </Modal>
  );
}
