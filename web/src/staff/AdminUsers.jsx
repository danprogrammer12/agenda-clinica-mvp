import { useEffect, useState } from 'react';
import { api, errorText } from '../api.js';
import { fmtDateTime } from '../format.js';
import { Alert, Field, Modal, Spinner } from '../ui.jsx';
import { useAuth } from './StaffApp.jsx';

const PASSWORD_HINT = 'Mínimo 10 caracteres, con mayúsculas, minúsculas y números.';
const validPassword = (p) => p.length >= 10 && /[a-z]/.test(p) && /[A-Z]/.test(p) && /\d/.test(p);

export default function AdminUsers() {
  const { user: me } = useAuth();
  const [users, setUsers] = useState(null);
  const [roles, setRoles] = useState([]);
  const [professionals, setProfessionals] = useState([]);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [editing, setEditing] = useState(null); // null | {} (nuevo) | usuario
  const [resetting, setResetting] = useState(null);

  const load = () => api('/admin/users').then(setUsers).catch((e) => setError(errorText(e)));
  useEffect(() => {
    load();
    api('/admin/roles').then(setRoles).catch(() => {});
    api('/catalog/professionals').then(setProfessionals).catch(() => {});
  }, []);

  async function patch(u, body, msg) {
    setError('');
    try {
      await api(`/admin/users/${u.id}`, { method: 'PATCH', body });
      setNotice(msg);
      load();
      return true;
    } catch (e) {
      setError(errorText(e));
      return false;
    }
  }

  return (
    <div>
      <div className="page-head">
        <div>
          <h1>Usuarios y permisos</h1>
          <p className="muted">Cada persona debe tener su propio usuario: toda acción queda registrada a su nombre.</p>
        </div>
        <button type="button" className="btn" onClick={() => setEditing({})}>Nuevo usuario</button>
      </div>
      <Alert kind="success">{notice}</Alert>
      <Alert>{error}</Alert>
      {!users ? <Spinner /> : (
        <div className="table-wrap">
          <table className="table responsive">
            <thead><tr><th>Usuario</th><th>Nombre</th><th>Rol</th><th>Estado</th><th>Dos pasos</th><th>Último ingreso</th><th /></tr></thead>
            <tbody>
              {users.map((u) => (
                <tr key={u.id} className={u.active ? '' : 'inactive'}>
                  <td data-label="Usuario" className="mono">{u.username}</td>
                  <td data-label="Nombre">{u.fullName}</td>
                  <td data-label="Rol">{u.roleName}{u.professionalName && <div className="muted small">Agenda de: {u.professionalName}</div>}</td>
                  <td data-label="Estado">{u.active ? <span className="badge badge-green">Activo</span> : <span className="badge badge-gray">Inactivo</span>}</td>
                  <td data-label="Dos pasos">{u.mfaEnabled ? <span className="badge badge-green">Activa</span> : <span className="badge badge-gray">No</span>}
                    {u.lockedUntil && <div><span className="badge badge-red">Bloqueada hasta {fmtDateTime(u.lockedUntil)}</span></div>}</td>
                  <td data-label="Último ingreso">{fmtDateTime(u.lastLoginAt)}</td>
                  <td data-label="" className="row-actions">
                    {u.id !== me.id && <button type="button" className="btn btn-ghost btn-sm" onClick={() => setEditing(u)}>Cambiar rol</button>}
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => setResetting(u)}>Cambiar contraseña</button>
                    {u.lockedUntil && <button type="button" className="btn btn-ghost btn-sm" onClick={() => patch(u, { unlock: true }, `${u.username} desbloqueado.`)}>Desbloquear</button>}
                    {u.mfaEnabled && u.id !== me.id && (
                      <button type="button" className="btn btn-ghost btn-sm" title="Por ejemplo, si perdió el teléfono. Deberá configurarla de nuevo."
                        onClick={() => window.confirm(`¿Reiniciar la verificación en dos pasos de ${u.username}? Se cerrarán sus sesiones.`) && patch(u, { resetMfa: true }, `Verificación en dos pasos reiniciada para ${u.username}.`)}>
                        Reiniciar dos pasos
                      </button>
                    )}
                    {u.id !== me.id && (
                      <button type="button" className="btn btn-ghost btn-sm" onClick={() => patch(u, { active: !u.active }, `${u.username} ${u.active ? 'desactivado' : 'activado'}.`)}>
                        {u.active ? 'Desactivar' : 'Activar'}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {roles.length > 0 && (
        <section className="panel" style={{ marginTop: '1.25rem' }}>
          <h2>Roles y permisos <small>(matriz inicial sugerida, pendiente de validación institucional)</small></h2>
          <ul className="role-list">
            {roles.map((r) => (
              <li key={r.id}><strong>{r.name}</strong>{r.permissions.map((p) => <span key={p} className="chip mono">{p}</span>)}</li>
            ))}
            <li><strong>Paciente</strong><span className="muted small">Sin cuenta. Solo portal público: enviar una solicitud y consultar la suya con código + documento.</span></li>
          </ul>
          <p className="muted small" style={{ marginTop: '.6rem' }}>El rol Profesional solo ve y atiende la agenda del profesional al que está vinculado.</p>
        </section>
      )}

      {editing && (
        <UserModal user={editing} roles={roles} professionals={professionals} onClose={() => setEditing(null)}
          onSaved={(msg) => { setEditing(null); setNotice(msg); load(); }} />
      )}
      {resetting && (
        <PasswordModal user={resetting} onClose={() => setResetting(null)}
          onSubmit={async (password) => { if (await patch(resetting, { password }, `Contraseña de ${resetting.username} actualizada.`)) setResetting(null); }} />
      )}
    </div>
  );
}

/** Crea un usuario o cambia el rol de uno existente. */
function UserModal({ user, roles, professionals, onClose, onSaved }) {
  const isNew = !user.id;
  const [form, setForm] = useState({
    username: '', fullName: '', password: '', role: user.role || 'ADMISIONISTA', professionalId: user.professionalId ? String(user.professionalId) : '',
  });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const needsProfessional = form.role === 'PROFESIONAL';

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError('');
    const link = { role: form.role, professionalId: needsProfessional && form.professionalId ? Number(form.professionalId) : null };
    try {
      if (isNew) {
        await api('/admin/users', { method: 'POST', body: { username: form.username.trim().toLowerCase(), fullName: form.fullName.trim(), password: form.password, ...link } });
        onSaved(`Usuario ${form.username} creado.`);
      } else {
        await api(`/admin/users/${user.id}`, { method: 'PATCH', body: link });
        onSaved(`Rol de ${user.username} actualizado.`);
      }
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title={isNew ? 'Nuevo usuario' : `Cambiar rol de ${user.username}`} onClose={onClose} footer={<>
      <button type="button" className="btn btn-ghost" onClick={onClose}>Volver</button>
      <button className="btn" form="user-form" disabled={busy || (isNew && !validPassword(form.password))}>{busy ? 'Guardando…' : 'Guardar'}</button>
    </>}>
      <form id="user-form" onSubmit={submit}>
        <Alert>{error}</Alert>
        {isNew && (
          <>
            <Field label="Usuario" htmlFor="nu" hint="Minúsculas, números, punto o guion." required><input id="nu" value={form.username} onChange={set('username')} autoComplete="off" required /></Field>
            <Field label="Nombre completo" htmlFor="nn" required><input id="nn" value={form.fullName} onChange={set('fullName')} autoComplete="off" required /></Field>
          </>
        )}
        <Field label="Rol" htmlFor="nr" required>
          <select id="nr" value={form.role} onChange={set('role')}>{roles.map((r) => <option key={r.code} value={r.code}>{r.name}</option>)}</select>
        </Field>
        {needsProfessional && (
          <Field label="Profesional al que corresponde" htmlFor="npf" hint="Solo verá la agenda de este profesional." required>
            <select id="npf" value={form.professionalId} onChange={set('professionalId')} required>
              <option value="">Seleccione…</option>
              {professionals.map((p) => <option key={p.id} value={p.id}>{p.fullName}</option>)}
            </select>
          </Field>
        )}
        {isNew && (
          <Field label="Contraseña inicial" htmlFor="np" hint={PASSWORD_HINT} required>
            <input id="np" type="password" autoComplete="new-password" value={form.password} onChange={set('password')} required />
          </Field>
        )}
      </form>
    </Modal>
  );
}

function PasswordModal({ user, onClose, onSubmit }) {
  const [password, setPassword] = useState('');
  return (
    <Modal title={`Cambiar contraseña de ${user.username}`} onClose={onClose} footer={<>
      <button type="button" className="btn btn-ghost" onClick={onClose}>Volver</button>
      <button type="button" className="btn" disabled={!validPassword(password)} onClick={() => onSubmit(password)}>Guardar</button>
    </>}>
      <Field label="Nueva contraseña" htmlFor="pw" hint={PASSWORD_HINT}>
        <input id="pw" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
      </Field>
    </Modal>
  );
}
