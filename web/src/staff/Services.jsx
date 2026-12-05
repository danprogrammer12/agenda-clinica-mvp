import { useEffect, useState } from 'react';
import { api, errorText } from '../api.js';
import { minutesLabel } from '../format.js';
import { Alert, Field, Modal, Spinner } from '../ui.jsx';
import { refreshCatalog } from './useCatalog.js';

const EMPTY = { name: '', description: '', slotMinutes: 30, intervalMinutes: '', requiresReason: false, active: true };

/** Catálogo de servicios odontológicos. El portal solo muestra los habilitados. */
export default function Services() {
  const [items, setItems] = useState(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [editing, setEditing] = useState(null); // null | objeto (sin id = nuevo)

  const load = () => api('/staff/catalog/services').then(setItems).catch((e) => setError(errorText(e)));
  useEffect(() => { load(); }, []);

  async function toggle(s) {
    setError('');
    try {
      await api(`/staff/catalog/services/${s.id}`, { method: 'PATCH', body: { active: !s.active } });
      setNotice(`${s.name}: ${s.active ? 'deshabilitado' : 'habilitado'}.`);
      refreshCatalog();
      load();
    } catch (e) {
      setError(errorText(e));
    }
  }

  return (
    <div>
      <div className="page-head">
        <div>
          <h1>Servicios</h1>
          <p className="muted">Catálogo que ven los pacientes al solicitar una cita. Los profesionales se asocian desde «Profesionales».</p>
        </div>
        <button type="button" className="btn" onClick={() => setEditing(EMPTY)}>Nuevo servicio</button>
      </div>
      <Alert kind="success">{notice}</Alert>
      <Alert>{error}</Alert>
      {!items ? <Spinner /> : items.length === 0 ? (
        <div className="panel empty">
          <p>Aún no hay servicios registrados. Registre el catálogo definitivo de servicios odontológicos de la Clínica.</p>
          <button type="button" className="btn" onClick={() => setEditing(EMPTY)}>Registrar el primer servicio</button>
        </div>
      ) : (
        <div className="table-wrap">
          <table className="table responsive">
            <thead><tr><th>Servicio</th><th>Duración</th><th>Intervalo entre turnos</th><th>Pide motivo</th><th>Profesionales</th><th>Estado</th><th /></tr></thead>
            <tbody>
              {items.map((s) => (
                <tr key={s.id} className={s.active ? '' : 'inactive'}>
                  <td data-label="Servicio"><strong>{s.name}</strong>{s.description && <div className="muted small">{s.description}</div>}</td>
                  <td data-label="Duración">{minutesLabel(s.slotMinutes)}</td>
                  <td data-label="Intervalo">{s.intervalMinutes ? minutesLabel(s.intervalMinutes) : 'Igual a la duración'}</td>
                  <td data-label="Pide motivo">{s.requiresReason ? 'Sí' : 'No'}</td>
                  <td data-label="Profesionales">{s.professionalCount === 0 ? <span className="badge badge-orange">Sin profesionales</span> : s.professionalCount}</td>
                  <td data-label="Estado">{s.active ? <span className="badge badge-green">Habilitado</span> : <span className="badge badge-gray">Deshabilitado</span>}</td>
                  <td data-label="" className="row-actions">
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => setEditing(s)}>Editar</button>
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => toggle(s)}>{s.active ? 'Deshabilitar' : 'Habilitar'}</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {editing && <ServiceModal service={editing} onClose={() => setEditing(null)}
        onSaved={(msg) => { setEditing(null); setNotice(msg); refreshCatalog(); load(); }} />}
    </div>
  );
}

function ServiceModal({ service, onClose, onSaved }) {
  const [form, setForm] = useState({ ...EMPTY, ...service, description: service.description || '', intervalMinutes: service.intervalMinutes || '' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }));

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError('');
    const body = {
      name: form.name.trim(), description: form.description.trim() || null, slotMinutes: Number(form.slotMinutes),
      intervalMinutes: form.intervalMinutes ? Number(form.intervalMinutes) : null, requiresReason: form.requiresReason, active: form.active,
    };
    try {
      if (service.id) await api(`/staff/catalog/services/${service.id}`, { method: 'PATCH', body });
      else await api('/staff/catalog/services', { method: 'POST', body });
      onSaved(`Servicio «${body.name}» guardado.`);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title={service.id ? 'Editar servicio' : 'Nuevo servicio'} onClose={onClose} footer={<>
      <button type="button" className="btn btn-ghost" onClick={onClose}>Volver</button>
      <button className="btn" form="service-form" disabled={busy}>{busy ? 'Guardando…' : 'Guardar'}</button>
    </>}>
      <form id="service-form" onSubmit={submit}>
        <Alert>{error}</Alert>
        <Field label="Nombre" htmlFor="sn" required><input id="sn" maxLength={100} value={form.name} onChange={set('name')} required /></Field>
        <Field label="Descripción para el paciente" htmlFor="sd" hint="Texto corto que se muestra en el portal.">
          <textarea id="sd" rows={3} maxLength={500} value={form.description} onChange={set('description')} />
        </Field>
        <div className="form-grid">
          <Field label="Duración de la cita (minutos)" htmlFor="sm" required>
            <input id="sm" type="number" min={5} max={240} step={5} value={form.slotMinutes} onChange={set('slotMinutes')} required />
          </Field>
          {/* Sin flechas: en un campo numérico vacío la flecha o la rueda escriben 5 y se ofrecerían turnos cada 5 minutos. */}
          <Field label="Intervalo entre turnos (minutos)" htmlFor="si" hint="Vacío = igual a la duración.">
            <input id="si" type="text" inputMode="numeric" pattern="[0-9]*" maxLength={3} value={form.intervalMinutes} onChange={set('intervalMinutes')} />
          </Field>
        </div>
        {form.intervalMinutes && Number(form.intervalMinutes) < Number(form.slotMinutes) && (
          <Alert kind="warning">
            Se ofrecerá un turno cada {form.intervalMinutes} minutos aunque la cita dure {form.slotMinutes}. Si no es lo que busca, deje el intervalo vacío.
          </Alert>
        )}
        <label className="check"><input type="checkbox" checked={form.requiresReason} onChange={set('requiresReason')} />
          <span>Pedir al paciente un motivo corto de la consulta (sin información clínica).</span></label>
        <label className="check"><input type="checkbox" checked={form.active} onChange={set('active')} />
          <span>Habilitado: visible en el portal del paciente.</span></label>
      </form>
    </Modal>
  );
}
