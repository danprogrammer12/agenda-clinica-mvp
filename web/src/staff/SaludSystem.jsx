import { useCallback, useEffect, useState } from 'react';
import { api, errorText } from '../api.js';
import { fmtDate, fmtDateTime, fmtTime } from '../format.js';
import { Alert, Field, Spinner } from '../ui.jsx';
import { useAuth } from './StaffApp.jsx';

const BASE_API = '/staff/saludsystem';

/** Puente con SaludSystem12: lo pendiente, los errores y los códigos que el envío necesita. */
export default function SaludSystem() {
  const { can } = useAuth();
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [newKey, setNewKey] = useState('');

  const load = useCallback(async () => {
    try {
      const [status, payers, services, professionals] = await Promise.all([
        api(`${BASE_API}/status`),
        api(`${BASE_API}/payers`),
        can('catalog:manage') ? api('/staff/catalog/services') : [],
        can('catalog:manage') ? api('/staff/catalog/professionals') : [],
      ]);
      setData({ status, payers, services, professionals });
    } catch (e) {
      setError(errorText(e));
    }
  }, [can]);
  useEffect(() => { load(); }, [load]);

  async function act(path, method, body, ok) {
    setError('');
    setNotice('');
    try {
      await api(`${BASE_API}${path}`, { method, body });
      setNotice(ok);
      await load();
      return true;
    } catch (e) {
      setError(errorText(e));
      return false;
    }
  }

  if (!data) return error ? <Alert>{error}</Alert> : <Spinner />;
  const { status, payers, services, professionals } = data;

  return (
    <div>
      <div className="page-head">
        <div>
          <h1>SaludSystem12</h1>
          <p className="muted">
            Envío automático: <strong>{status.sync.enabled ? 'activado' : 'apagado'}</strong>.
            {' '}Última lectura de turnos ocupados: {status.busySlots.lastSync ? fmtDateTime(status.busySlots.lastSync) : 'nunca'}.
          </p>
        </div>
        {can('settings:manage') && (
          <button type="button" className="btn btn-ghost"
            onClick={() => act('/settings', 'PUT', { sync: { enabled: !status.sync.enabled } }, status.sync.enabled ? 'Envío apagado.' : 'Envío activado.')}>
            {status.sync.enabled ? 'Apagar envío' : 'Activar envío'}
          </button>
        )}
      </div>
      <Alert kind="success">{notice}</Alert>
      <Alert>{error}</Alert>

      {can('settings:manage') && (
        <section className="panel">
          <h2>Conector de la clínica</h2>
          <p className="muted small">
            {status.connector.hasKey ? `Llave activa. Última conexión: ${status.connector.lastSeen ? fmtDateTime(status.connector.lastSeen) : 'nunca'}.` : 'Sin llave.'}
          </p>
          {newKey && <Alert kind="warning">Copie esta llave en el conector ahora; no se vuelve a mostrar: <span className="mono">{newKey}</span></Alert>}
          <button type="button" className="btn btn-ghost btn-sm" onClick={async () => {
            try { setNewKey((await api(`${BASE_API}/connector/key`, { method: 'POST' })).key); await load(); } catch (e) { setError(errorText(e)); }
          }}>{status.connector.hasKey ? 'Generar otra llave (anula la actual)' : 'Generar llave'}</button>
          {status.connector.hasKey && <button type="button" className="btn btn-ghost btn-sm" onClick={async () => {
            if (await act('/connector/key', 'DELETE', undefined, 'Llave anulada.')) setNewKey('');
          }}>Anular llave</button>}
        </section>
      )}

      <div className="panel-grid saludsystem">
      <section className="panel">
        <h2>Cambios para hacer a mano en SaludSystem12</h2>
        <p className="muted small">Citas ya registradas allá que se cancelaron o reprogramaron aquí. Anule la cita anterior en SaludSystem12 y márquela como hecha.</p>
        {status.manual.length === 0 ? <p className="muted">Nada pendiente.</p> : (
          <ul>
            {status.manual.map((t) => (
              <li key={t.id} className="row-actions">
                <span><strong>{t.code}</strong> · {t.reason === 'CANCELADA' ? 'cancelada' : 'reprogramada'} ·{' '}
                {t.saludsystemRef ? <>anular Nº <span className="mono">{t.saludsystemRef}</span></> : 'envío sin respuesta: verificar si quedó creada y anularla'}
                {' '}del {fmtDate(t.previousStartAt)} {fmtTime(t.previousStartAt)}</span>
                {can('appointments:update') && <button type="button" className="btn btn-ghost btn-sm" onClick={() => act(`/manual/${t.id}/resolve`, 'POST', undefined, 'Marcada como hecha.')}>Hecho</button>}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="panel">
        <h2>Envíos con error</h2>
        {status.errors.length === 0 ? <p className="muted">Sin errores.</p> : (
          <ul>
            {status.errors.map((a) => (
              <li key={a.id} className="row-actions">
                <span><strong>{a.code}</strong> · {fmtDate(a.startAt)} {fmtTime(a.startAt)} · {a.error}</span>
                {can('appointments:update') && <button type="button" className="btn btn-ghost btn-sm" onClick={() => act(`/appointments/${a.id}/retry`, 'POST', undefined, 'Se reintentará.')}>Reintentar</button>}
              </li>
            ))}
          </ul>
        )}
      </section>

      {can('catalog:manage') && <>
        <section className="panel">
          <h2>EPS y convenios</h2>
          <ul>
            {payers.map((p) => (
              <li key={p.id} className="row-actions">
                <span><strong>{p.name}</strong> · código <span className="mono">{p.saludsystemAdmin}</span>
                {p.requiresAuthorization && ' · exige autorización'}{p.manualReview && ' · registro manual'}{!p.active && ' · inactiva'}</span>
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => act(`/payers/${p.id}`, 'PATCH', { active: !p.active }, 'EPS actualizada.')}>{p.active ? 'Desactivar' : 'Activar'}</button>
              </li>
            ))}
          </ul>
          <NewPayer onSave={(body) => act('/payers', 'POST', body, 'EPS registrada.')} />
        </section>

        <section className="panel">
          <h2>Código de cada profesional</h2>
          <p className="muted small">Código de la agenda en SaludSystem12. Si tiene varias, sepárelas con comas: la primera es donde se registran las citas nuevas.</p>
          {professionals.map((p) => <CodesRow key={p.id} professional={p} onSave={(codes) => act(`/professionals/${p.id}/codes`, 'PUT', { codes }, `Códigos de ${p.fullName} guardados.`)} />)}
        </section>

        <section className="panel">
          <h2>CUPS de cada servicio</h2>
          {services.map((s) => <CupsRow key={s.id} service={s} onSave={(body) => act(`/services/${s.id}`, 'PATCH', body, `CUPS de ${s.name} guardados.`)} />)}
        </section>
      </>}
      </div>
    </div>
  );
}

function NewPayer({ onSave }) {
  const empty = { name: '', saludsystemAdmin: '', requiresAuthorization: false, manualReview: false };
  const [f, setF] = useState(empty);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });
  return (
    <form onSubmit={async (e) => { e.preventDefault(); if (await onSave(f)) setF(empty); }}>
      <h3>Nueva EPS</h3>
      <div className="form-grid">
      <Field label="Nombre de la EPS" htmlFor="eps-name"><input id="eps-name" required minLength={3} value={f.name} onChange={set('name')} /></Field>
      <Field label="Código en SaludSystem12" htmlFor="eps-code"><input id="eps-code" required maxLength={20} value={f.saludsystemAdmin} onChange={set('saludsystemAdmin')} /></Field>
      </div>
      <div className="check-group">
        <label className="check"><input type="checkbox" checked={f.requiresAuthorization} onChange={set('requiresAuthorization')} /> Exige número de autorización</label>
        <label className="check"><input type="checkbox" checked={f.manualReview} onChange={set('manualReview')} /> No enviar automáticamente</label>
      </div>
      <div className="row-actions"><button type="submit" className="btn">Agregar EPS</button></div>
    </form>
  );
}

function CodesRow({ professional, onSave }) {
  const [value, setValue] = useState(null);
  useEffect(() => {
    api(`${BASE_API}/professionals/${professional.id}/codes`)
      .then((rows) => setValue(rows.filter((r) => r.active).map((r) => r.code).join(', '))).catch(() => setValue(''));
  }, [professional.id]);
  const id = `code-${professional.id}`;
  return (
    <form onSubmit={(e) => { e.preventDefault(); onSave((value ?? '').split(',').map((c) => c.trim()).filter(Boolean).map((code, i) => ({ code, isPrimary: i === 0 }))); }}>
      <Field label={professional.fullName} htmlFor={id}><input id={id} value={value ?? ''} disabled={value === null} onChange={(e) => setValue(e.target.value)} /></Field>
      <div className="row-actions"><button type="submit" className="btn btn-ghost btn-sm" disabled={value === null}>Guardar</button></div>
    </form>
  );
}

function CupsRow({ service, onSave }) {
  const [first, setFirst] = useState(service.cupsFirst ?? '');
  const [control, setControl] = useState(service.cupsControl ?? '');
  return (
    <form onSubmit={(e) => { e.preventDefault(); onSave({ cupsFirst: first.trim() || null, cupsControl: control.trim() || null }); }}>
      <div className="form-grid">
      <Field label={`${service.name} · primera vez`} htmlFor={`cf-${service.id}`}><input id={`cf-${service.id}`} value={first} onChange={(e) => setFirst(e.target.value)} /></Field>
      <Field label={`${service.name} · control`} htmlFor={`cc-${service.id}`}><input id={`cc-${service.id}`} value={control} onChange={(e) => setControl(e.target.value)} /></Field>
      </div>
      <div className="row-actions"><button type="submit" className="btn btn-ghost btn-sm">Guardar</button></div>
    </form>
  );
}
