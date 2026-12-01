import { useEffect, useState } from 'react';
import { api, errorText } from '../api.js';
import { WEEKDAYS } from '../format.js';
import { Alert, Field, Modal, Spinner } from '../ui.jsx';
import { useAuth } from './StaffApp.jsx';
import { refreshCatalog } from './useCatalog.js';

const EMPTY = { name: '', address: '', city: '', phone: '', email: '', active: true };

/** Sedes: datos de contacto (se publican en el portal) y horario de atención. */
export default function Sites() {
  const { can } = useAuth();
  const [items, setItems] = useState(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [editing, setEditing] = useState(null);
  const [hoursOf, setHoursOf] = useState(null);

  const load = () => api('/staff/catalog/sites').then(setItems).catch((e) => setError(errorText(e)));
  useEffect(() => { load(); }, []);
  const saved = (msg) => { setEditing(null); setHoursOf(null); setNotice(msg); refreshCatalog(); load(); };

  async function toggle(s) {
    setError('');
    try {
      await api(`/staff/catalog/sites/${s.id}`, { method: 'PATCH', body: { active: !s.active } });
      saved(`${s.name}: ${s.active ? 'deshabilitada' : 'habilitada'}.`);
    } catch (e) {
      setError(errorText(e));
    }
  }

  return (
    <div>
      <div className="page-head">
        <div>
          <h1>Sedes</h1>
          <p className="muted">La dirección, el teléfono, el correo y el horario de las sedes habilitadas se publican en el portal.</p>
        </div>
        <button type="button" className="btn" onClick={() => setEditing(EMPTY)}>Nueva sede</button>
      </div>
      <Alert kind="success">{notice}</Alert>
      <Alert>{error}</Alert>
      {!items ? <Spinner /> : items.length === 0 ? (
        <div className="panel empty">
          <p>Aún no hay sedes registradas. Sin una sede no se pueden configurar horarios ni recibir solicitudes.</p>
          <button type="button" className="btn" onClick={() => setEditing(EMPTY)}>Registrar la primera sede</button>
        </div>
      ) : (
        <div className="table-wrap">
          <table className="table responsive">
            <thead><tr><th>Sede</th><th>Contacto</th><th>Horario de atención</th><th>Profesionales</th><th>Estado</th><th /></tr></thead>
            <tbody>
              {items.map((s) => (
                <tr key={s.id} className={s.active ? '' : 'inactive'}>
                  <td data-label="Sede"><strong>{s.name}</strong><div className="muted small">{[s.address, s.city].filter(Boolean).join(', ') || 'Sin dirección'}</div></td>
                  <td data-label="Contacto">{s.phone || '—'}<div className="muted small">{s.email || ''}</div></td>
                  <td data-label="Horario">
                    {s.hours.length === 0 ? <span className="badge badge-orange">Sin configurar</span> : (
                      <div className="small">{s.hours.map((h) => <div key={h.id}>{WEEKDAYS[h.weekday - 1]} {h.open}–{h.close}</div>)}</div>
                    )}
                  </td>
                  <td data-label="Profesionales">{s.professionalCount}</td>
                  <td data-label="Estado">{s.active ? <span className="badge badge-green">Habilitada</span> : <span className="badge badge-gray">Deshabilitada</span>}</td>
                  <td data-label="" className="row-actions">
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => setEditing(s)}>Editar</button>
                    {can('schedules:manage') && <button type="button" className="btn btn-ghost btn-sm" onClick={() => setHoursOf(s)}>Horario</button>}
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => toggle(s)}>{s.active ? 'Deshabilitar' : 'Habilitar'}</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {editing && <SiteModal site={editing} onClose={() => setEditing(null)} onSaved={saved} />}
      {hoursOf && <HoursModal site={hoursOf} onClose={() => setHoursOf(null)} onSaved={saved} />}
    </div>
  );
}

function SiteModal({ site, onClose, onSaved }) {
  const [form, setForm] = useState(Object.fromEntries(Object.keys(EMPTY).map((k) => [k, site[k] ?? EMPTY[k]])));
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }));

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError('');
    const clean = (v) => v.trim() || null;
    const body = { name: form.name.trim(), address: clean(form.address), city: clean(form.city), phone: clean(form.phone), email: clean(form.email), active: form.active };
    try {
      if (site.id) await api(`/staff/catalog/sites/${site.id}`, { method: 'PATCH', body });
      else await api('/staff/catalog/sites', { method: 'POST', body });
      onSaved(`Sede «${body.name}» guardada.`);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title={site.id ? 'Editar sede' : 'Nueva sede'} onClose={onClose} footer={<>
      <button type="button" className="btn btn-ghost" onClick={onClose}>Volver</button>
      <button className="btn" form="site-form" disabled={busy}>{busy ? 'Guardando…' : 'Guardar'}</button>
    </>}>
      <form id="site-form" onSubmit={submit}>
        <Alert>{error}</Alert>
        <Field label="Nombre de la sede" htmlFor="tn" required><input id="tn" maxLength={120} value={form.name} onChange={set('name')} required /></Field>
        <div className="form-grid">
          <Field label="Dirección" htmlFor="ta"><input id="ta" maxLength={200} value={form.address} onChange={set('address')} /></Field>
          <Field label="Ciudad" htmlFor="tc"><input id="tc" maxLength={80} value={form.city} onChange={set('city')} /></Field>
          <Field label="Teléfono" htmlFor="tp"><input id="tp" maxLength={30} value={form.phone} onChange={set('phone')} /></Field>
          <Field label="Correo" htmlFor="te"><input id="te" type="email" maxLength={120} value={form.email} onChange={set('email')} /></Field>
        </div>
        <label className="check"><input type="checkbox" checked={form.active} onChange={set('active')} /><span>Habilitada: visible en el portal del paciente.</span></label>
      </form>
    </Modal>
  );
}

/** Horario de atención de la sede. Los horarios de los profesionales deben quedar dentro de él. */
function HoursModal({ site, onClose, onSaved }) {
  const [rows, setRows] = useState(site.hours.map(({ weekday, open, close }) => ({ weekday, open, close })));
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const change = (i, k, v) => setRows((r) => r.map((row, j) => (j === i ? { ...row, [k]: v } : row)));

  async function save() {
    setBusy(true);
    setError('');
    try {
      const { schedulesOutside: n } = await api(`/staff/catalog/sites/${site.id}/hours`, { method: 'PUT', body: { hours: rows.map((r) => ({ ...r, weekday: Number(r.weekday) })) } });
      const warning = n ? ` Atención: ${n === 1 ? '1 horario de profesional queda' : `${n} horarios de profesionales quedan`} por fuera; allí no se ofrecerán turnos. Revíselos en Profesionales.` : '';
      onSaved(`Horario de «${site.name}» guardado.${warning}`);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title={`Horario de atención · ${site.name}`} onClose={onClose} wide footer={<>
      <button type="button" className="btn btn-ghost" onClick={onClose}>Volver</button>
      <button type="button" className="btn" onClick={save} disabled={busy}>{busy ? 'Guardando…' : 'Guardar horario'}</button>
    </>}>
      <Alert>{error}</Alert>
      <p className="muted small">
        Un día sin bloques se considera cerrado. Puede agregar dos bloques el mismo día (mañana y tarde).
        Si no configura ningún bloque, la sede no restringe los horarios de sus profesionales.
      </p>
      {rows.map((r, i) => (
        <div className="inline-form" key={i} style={{ marginBottom: '.5rem' }}>
          <Field label="Día" htmlFor={`hd${i}`}>
            <select id={`hd${i}`} value={r.weekday} onChange={(e) => change(i, 'weekday', e.target.value)}>
              {WEEKDAYS.map((d, n) => <option key={d} value={n + 1}>{d}</option>)}
            </select>
          </Field>
          <Field label="Abre" htmlFor={`ho${i}`}><input id={`ho${i}`} type="time" value={r.open} onChange={(e) => change(i, 'open', e.target.value)} /></Field>
          <Field label="Cierra" htmlFor={`hc${i}`}><input id={`hc${i}`} type="time" value={r.close} onChange={(e) => change(i, 'close', e.target.value)} /></Field>
          <button type="button" className="btn btn-danger-ghost btn-sm" onClick={() => setRows((x) => x.filter((_, j) => j !== i))}>Quitar</button>
        </div>
      ))}
      <button type="button" className="btn btn-ghost btn-sm" onClick={() => setRows((r) => [...r, { weekday: 1, open: '08:00', close: '17:00' }])}>Agregar bloque</button>
    </Modal>
  );
}
