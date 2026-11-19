import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, errorText } from '../api.js';
import { fmtDateTime } from '../format.js';
import { Alert, Empty, Field, Modal, Spinner } from '../ui.jsx';
import { useAuth } from './StaffApp.jsx';

// Usuarios, perfiles, permisos y asignaciones (RBAC). Ocultar acciones aquí es solo comodidad: el servidor valida SIEMPRE el
// permiso, la institución y el alcance en cada petición.

const PASSWORD_HINT = 'Mínimo 10 caracteres, con mayúsculas, minúsculas y números.';
const validPassword = (p) => p.length >= 10 && /[a-z]/.test(p) && /[A-Z]/.test(p) && /\d/.test(p);

const MODULES = {
  users: 'Usuarios', roles: 'Perfiles y permisos', appointments: 'Solicitudes y citas', patients: 'Pacientes', consents: 'Autorizaciones',
  schedules: 'Agendas y disponibilidad', availability: 'Disponibilidad (heredado)', calendar: 'Calendario (heredado)', professionals: 'Profesionales',
  catalog: 'Catálogo: sedes y servicios', communications: 'Comunicaciones', conversations: 'Conversaciones', audit: 'Auditoría',
  settings: 'Configuración institucional', reports: 'Indicadores (heredado)',
};
const moduleLabel = (m) => MODULES[m] ?? m;

const TABS = [
  ['usuarios', 'Usuarios', 'users:read'],
  ['perfiles', 'Perfiles', 'roles:read'],
  ['permisos', 'Permisos', 'roles:read'],
  ['asignaciones', 'Asignaciones', 'users:read'],
];

const scopeSummary = (scopes) => {
  if (scopes.some((s) => s.type === 'INSTITUCION')) return 'Toda la institución';
  const parts = [
    ...scopes.filter((s) => s.type === 'SEDE').map((s) => `Sede: ${s.siteName}`),
    ...scopes.filter((s) => s.type === 'AGENDA').map((s) => `Agenda: ${s.professionalName}`),
  ];
  return parts.length ? parts : 'Sin alcance asignado';
};

function ScopeList({ scopes }) {
  const s = scopeSummary(scopes);
  return Array.isArray(s) ? <>{s.map((t) => <div key={t} className="small">{t}</div>)}</> : <span className={scopes.length ? '' : 'muted'}>{s}</span>;
}

export default function AdminUsers() {
  const { can } = useAuth();
  const visibleTabs = TABS.filter(([, , perm]) => can(perm));
  const [tab, setTab] = useState(visibleTabs[0]?.[0] ?? 'usuarios');
  const [users, setUsers] = useState(null);
  const [profiles, setProfiles] = useState([]);
  const [permissions, setPermissions] = useState([]);
  const [options, setOptions] = useState({ institution: null, sites: [], professionals: [] });
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const loadUsers = useCallback(() => api('/admin/users').then(setUsers).catch((e) => setError(errorText(e))), []);
  const loadProfiles = useCallback(() => api('/admin/roles').then(setProfiles).catch((e) => setError(errorText(e))), []);
  useEffect(() => {
    if (can('users:read')) loadUsers();
    loadProfiles();
    if (can('roles:read')) api('/admin/permissions').then(setPermissions).catch(() => {});
    api('/admin/assignments/options').then(setOptions).catch(() => {});
  }, [can, loadUsers, loadProfiles]);

  const done = (msg) => { setNotice(msg); setError(''); loadUsers(); loadProfiles(); };

  return (
    <div>
      <div className="page-head">
        <div>
          <h1>Usuarios y permisos</h1>
          <p className="muted">Cada persona debe tener su propio usuario: toda acción queda registrada a su nombre. Los permisos se asignan por perfil y el alcance (institución, sedes, agendas) por usuario.</p>
        </div>
      </div>
      <div className="tabs" role="tablist" aria-label="Secciones de usuarios y permisos">
        {visibleTabs.map(([key, label]) => (
          <button key={key} type="button" role="tab" id={`tab-${key}`} aria-selected={tab === key} aria-controls={`panel-${key}`}
            className={`tab ${tab === key ? 'active' : ''}`} onClick={() => { setTab(key); setNotice(''); }}>{label}</button>
        ))}
      </div>
      <Alert kind="success">{notice}</Alert>
      <Alert>{error}</Alert>
      <div role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`}>
        {tab === 'usuarios' && <UsersTab users={users} profiles={profiles} options={options} canManage={can('users:manage')} onDone={done} onError={setError} />}
        {tab === 'perfiles' && <ProfilesTab profiles={profiles} permissions={permissions} canManage={can('roles:manage')} onDone={done} onError={setError} />}
        {tab === 'permisos' && <PermissionsTab permissions={permissions} />}
        {tab === 'asignaciones' && <AssignmentsTab users={users} options={options} canManage={can('users:manage')} onDone={done} />}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ A. Usuarios

function UsersTab({ users, profiles, options, canManage, onDone, onError }) {
  const { user: me } = useAuth();
  const [q, setQ] = useState('');
  const [editing, setEditing] = useState(null); // null | {} (nuevo) | usuario
  const [resetting, setResetting] = useState(null);

  const shown = useMemo(() => (users ?? []).filter((u) => !q.trim()
    || `${u.username} ${u.fullName} ${u.profiles.map((p) => p.name).join(' ')}`.toLowerCase().includes(q.trim().toLowerCase())), [users, q]);

  async function patch(u, body, msg) {
    try {
      await api(`/admin/users/${u.id}`, { method: 'PATCH', body });
      onDone(msg);
      return true;
    } catch (e) {
      onError(errorText(e));
      return false;
    }
  }

  if (!users) return <Spinner />;
  return (
    <>
      <div className="toolbar">
        <input type="search" aria-label="Buscar usuario" placeholder="Buscar por usuario, nombre o perfil" value={q} onChange={(e) => setQ(e.target.value)} />
        {canManage && <button type="button" className="btn" onClick={() => setEditing({})}>Nuevo usuario</button>}
      </div>
      {!shown.length ? <Empty>No hay usuarios que coincidan.</Empty> : (
        <div className="table-wrap">
          <table className="table responsive">
            <thead><tr><th>Usuario</th><th>Nombre</th><th>Perfiles</th><th>Alcance</th><th>Estado</th><th>Dos pasos</th><th>Último ingreso</th>{canManage && <th />}</tr></thead>
            <tbody>
              {shown.map((u) => (
                <tr key={u.id} className={u.active ? '' : 'inactive'}>
                  <td data-label="Usuario" className="mono">{u.username}</td>
                  <td data-label="Nombre">{u.fullName}</td>
                  <td data-label="Perfiles">
                    {u.profiles.map((p) => <span key={p.id} className={`chip ${p.primary ? 'chip-primary' : ''}`} title={p.primary ? 'Perfil principal' : 'Perfil adicional'}>{p.name}</span>)}
                    {u.professionalName && <div className="muted small">Agenda de: {u.professionalName}</div>}
                  </td>
                  <td data-label="Alcance"><ScopeList scopes={u.scopes} /></td>
                  <td data-label="Estado">{u.active ? <span className="badge badge-green">Activo</span> : <span className="badge badge-gray">Inactivo</span>}</td>
                  <td data-label="Dos pasos">{u.mfaEnabled ? <span className="badge badge-green">Activa</span> : <span className="badge badge-gray">No</span>}
                    {u.lockedUntil && <div><span className="badge badge-red">Bloqueada hasta {fmtDateTime(u.lockedUntil)}</span></div>}</td>
                  <td data-label="Último ingreso">{fmtDateTime(u.lastLoginAt)}</td>
                  {canManage && (
                    <td data-label="" className="row-actions">
                      {u.id !== me.id && <button type="button" className="btn btn-ghost btn-sm" onClick={() => setEditing(u)}>Editar perfiles y alcance</button>}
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
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {editing && (
        <UserModal user={editing} profiles={profiles} options={options} onClose={() => setEditing(null)}
          onSaved={(msg) => { setEditing(null); onDone(msg); }} />
      )}
      {resetting && (
        <PasswordModal user={resetting} onClose={() => setResetting(null)}
          onSubmit={async (password) => { if (await patch(resetting, { password }, `Contraseña de ${resetting.username} actualizada.`)) setResetting(null); }} />
      )}
    </>
  );
}

/** Alcance editable: toda la institución, o sedes y agendas concretas. Devuelve la lista que espera la API. */
function scopesFromState({ whole, siteIds, professionalIds }) {
  if (whole) return [{ type: 'INSTITUCION' }];
  return [...siteIds.map((siteId) => ({ type: 'SEDE', siteId })), ...professionalIds.map((professionalId) => ({ type: 'AGENDA', professionalId }))];
}
function stateFromScopes(scopes) {
  return {
    whole: scopes.length === 0 || scopes.some((s) => s.type === 'INSTITUCION'),
    siteIds: scopes.filter((s) => s.type === 'SEDE').map((s) => s.siteId),
    professionalIds: scopes.filter((s) => s.type === 'AGENDA').map((s) => s.professionalId),
  };
}

function ScopeEditor({ value, onChange, options, idPrefix = 'sc' }) {
  const toggle = (key, id) => onChange({ ...value, [key]: value[key].includes(id) ? value[key].filter((x) => x !== id) : [...value[key], id] });
  return (
    <fieldset className="scope-editor">
      <legend>Alcance de acceso</legend>
      <p className="muted small">Institución: <strong>{options.institution?.name ?? '—'}</strong>. El alcance limita las solicitudes, pacientes, conversaciones y comunicaciones que la persona puede ver, aunque el perfil tenga el permiso.</p>
      <label className="check"><input type="radio" name={`${idPrefix}-mode`} checked={value.whole} onChange={() => onChange({ ...value, whole: true })} /> Toda la institución</label>
      <label className="check"><input type="radio" name={`${idPrefix}-mode`} checked={!value.whole} onChange={() => onChange({ ...value, whole: false })} /> Solo sedes y agendas concretas</label>
      {!value.whole && (
        <div className="scope-grid">
          <div>
            <strong className="small">Sedes</strong>
            {options.sites.map((s) => (
              <label key={s.id} className="check"><input type="checkbox" checked={value.siteIds.includes(s.id)} onChange={() => toggle('siteIds', s.id)} /> {s.name}{!s.active && ' (inactiva)'}</label>
            ))}
            {!options.sites.length && <span className="muted small">No hay sedes.</span>}
          </div>
          <div>
            <strong className="small">Agendas (profesionales)</strong>
            {options.professionals.map((p) => (
              <label key={p.id} className="check"><input type="checkbox" checked={value.professionalIds.includes(p.id)} onChange={() => toggle('professionalIds', p.id)} /> {p.name}{!p.active && ' (inactivo)'}</label>
            ))}
            {!options.professionals.length && <span className="muted small">No hay profesionales.</span>}
          </div>
        </div>
      )}
    </fieldset>
  );
}

/** Crea un usuario o edita sus perfiles y su alcance. */
function UserModal({ user, profiles, options, onClose, onSaved }) {
  const isNew = !user.id;
  const assignable = profiles.filter((p) => p.active && p.code !== 'AGENTE');
  const [form, setForm] = useState({ username: '', fullName: user.fullName ?? '', password: '', professionalId: user.professionalId ? String(user.professionalId) : '' });
  const [codes, setCodes] = useState(isNew ? ['ADMISIONISTA'] : user.profiles.map((p) => p.code));
  const [scope, setScope] = useState(() => stateFromScopes(isNew ? [] : user.scopes));
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const needsProfessional = codes[0] === 'PROFESIONAL';
  const toggle = (code) => setCodes((c) => (c.includes(code) ? c.filter((x) => x !== code) : [...c, code]));
  const makePrimary = (code) => setCodes((c) => [code, ...c.filter((x) => x !== code)]);

  async function submit(e) {
    e.preventDefault();
    if (!codes.length) { setError('Seleccione al menos un perfil.'); return; }
    setBusy(true);
    setError('');
    const link = {
      profiles: codes, professionalId: needsProfessional && form.professionalId ? Number(form.professionalId) : null,
      scopes: needsProfessional && scope.whole && isNew ? undefined : scopesFromState(scope),
    };
    if (!link.scopes?.length && !needsProfessional) { setError('Indique el alcance: toda la institución o al menos una sede o agenda.'); setBusy(false); return; }
    try {
      if (isNew) {
        await api('/admin/users', { method: 'POST', body: { username: form.username.trim().toLowerCase(), fullName: form.fullName.trim(), password: form.password, ...link } });
        onSaved(`Usuario ${form.username} creado.`);
      } else {
        await api(`/admin/users/${user.id}`, { method: 'PATCH', body: link });
        onSaved(`Perfiles y alcance de ${user.username} actualizados.`);
      }
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal wide title={isNew ? 'Nuevo usuario' : `Perfiles y alcance de ${user.username}`} onClose={onClose} footer={<>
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
        <fieldset className="scope-editor">
          <legend>Perfiles</legend>
          <p className="muted small">El usuario recibe la suma de los permisos de sus perfiles. El perfil principal define la política de verificación en dos pasos.</p>
          {assignable.map((p) => (
            <div key={p.code} className="profile-pick">
              <label className="check">
                <input type="checkbox" checked={codes.includes(p.code)} onChange={() => toggle(p.code)} /> <strong>{p.name}</strong>
                {p.isProtected && <span className="badge badge-orange">Protegido</span>}
              </label>
              {codes.includes(p.code) && (codes[0] === p.code
                ? <span className="badge badge-blue">Principal</span>
                : <button type="button" className="btn-link small" onClick={() => makePrimary(p.code)}>Hacer principal</button>)}
              {p.description && <div className="muted small">{p.description}</div>}
            </div>
          ))}
        </fieldset>
        {needsProfessional && (
          <Field label="Profesional al que corresponde" htmlFor="npf" hint="Solo verá la agenda de este profesional." required>
            <select id="npf" value={form.professionalId} onChange={set('professionalId')} required>
              <option value="">Seleccione…</option>
              {options.professionals.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </Field>
        )}
        {!needsProfessional && <ScopeEditor value={scope} onChange={setScope} options={options} idPrefix="um" />}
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

// ------------------------------------------------------------------ B. Perfiles

function ProfilesTab({ profiles, permissions, canManage, onDone, onError }) {
  const [editing, setEditing] = useState(null); // null | {} (nuevo) | perfil personalizado

  async function act(fn, msg) {
    try { await fn(); onDone(msg); } catch (e) { onError(errorText(e)); }
  }

  return (
    <>
      <div className="toolbar">
        <span className="muted small">Los perfiles iniciales están protegidos: no se editan ni se eliminan. Un perfil personalizado solo recibe permisos delegables del catálogo.</span>
        {canManage && <button type="button" className="btn" onClick={() => setEditing({})}>Nuevo perfil personalizado</button>}
      </div>
      <div className="profile-grid">
        {profiles.map((p) => (
          <article key={p.id} className={`panel profile-card ${p.active ? '' : 'inactive'}`}>
            <header>
              <h2>{p.name}</h2>
              <div>
                {p.isProtected && <span className="badge badge-orange">Protegido</span>}
                {p.isSystem ? <span className="badge badge-blue">Inicial</span> : <span className="badge badge-green">Personalizado</span>}
                {!p.active && <span className="badge badge-gray">Inactivo</span>}
              </div>
            </header>
            {p.description && <p className="muted small">{p.description}</p>}
            <p className="small"><strong>{p.userCount}</strong> {p.userCount === 1 ? 'usuario' : 'usuarios'}</p>
            <PermissionChips codes={p.permissions} catalog={permissions} />
            {canManage && !p.isSystem && (
              <div className="row-actions">
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => setEditing(p)}>Editar</button>
                <button type="button" className="btn btn-ghost btn-sm" disabled={p.userCount > 0 && p.active} title={p.userCount > 0 ? 'Reasigne a sus usuarios antes de desactivarlo' : undefined}
                  onClick={() => act(() => api(`/admin/roles/${p.id}`, { method: 'PATCH', body: { active: !p.active } }), `Perfil ${p.active ? 'desactivado' : 'activado'}.`)}>{p.active ? 'Desactivar' : 'Activar'}</button>
                <button type="button" className="btn btn-danger-ghost btn-sm" disabled={p.userCount > 0} title={p.userCount > 0 ? 'Tiene usuarios asignados' : undefined}
                  onClick={() => window.confirm(`¿Eliminar el perfil «${p.name}»? No se puede deshacer.`) && act(() => api(`/admin/roles/${p.id}`, { method: 'DELETE' }), 'Perfil eliminado.')}>Eliminar</button>
              </div>
            )}
          </article>
        ))}
      </div>
      {editing && <ProfileModal profile={editing} permissions={permissions} onClose={() => setEditing(null)} onSaved={(msg) => { setEditing(null); onDone(msg); }} />}
    </>
  );
}

function PermissionChips({ codes, catalog }) {
  if (!codes.length) return <p className="muted small">Sin permisos.</p>;
  const byCode = new Map(catalog.map((c) => [c.code, c]));
  const groups = new Map();
  for (const code of codes) {
    const m = byCode.get(code)?.module ?? code.split(':')[0];
    groups.set(m, [...(groups.get(m) ?? []), code]);
  }
  return (
    <div className="perm-groups">
      {[...groups.entries()].map(([m, list]) => (
        <div key={m}>
          <span className="small muted">{moduleLabel(m)}</span>
          <div>{list.map((c) => <span key={c} className={`chip mono ${byCode.get(c)?.privileged ? 'chip-warn' : ''}`}>{c}</span>)}</div>
        </div>
      ))}
    </div>
  );
}

function ProfileModal({ profile, permissions, onClose, onSaved }) {
  const isNew = !profile.id;
  const [name, setName] = useState(profile.name ?? '');
  const [description, setDescription] = useState(profile.description ?? '');
  const [selected, setSelected] = useState(new Set(profile.permissions ?? []));
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const groups = useMemo(() => {
    const map = new Map();
    for (const p of permissions) map.set(p.module, [...(map.get(p.module) ?? []), p]);
    return [...map.entries()];
  }, [permissions]);
  const toggle = (code) => setSelected((s) => { const n = new Set(s); if (n.has(code)) n.delete(code); else n.add(code); return n; });

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError('');
    const body = { name: name.trim(), description: description.trim() || null, permissions: [...selected] };
    try {
      if (isNew) await api('/admin/roles', { method: 'POST', body });
      else await api(`/admin/roles/${profile.id}`, { method: 'PATCH', body });
      onSaved(isNew ? `Perfil «${body.name}» creado.` : `Perfil «${body.name}» actualizado.`);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal wide title={isNew ? 'Nuevo perfil personalizado' : `Editar ${profile.name}`} onClose={onClose} footer={<>
      <button type="button" className="btn btn-ghost" onClick={onClose}>Volver</button>
      <button className="btn" form="profile-form" disabled={busy || name.trim().length < 3}>{busy ? 'Guardando…' : 'Guardar'}</button>
    </>}>
      <form id="profile-form" onSubmit={submit}>
        <Alert>{error}</Alert>
        <Field label="Nombre del perfil" htmlFor="pn" required><input id="pn" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} required /></Field>
        <Field label="Descripción" htmlFor="pd"><input id="pd" value={description} onChange={(e) => setDescription(e.target.value)} maxLength={300} /></Field>
        <p className="muted small">Elija permisos del catálogo. Los permisos protegidos (administración de usuarios, perfiles y configuración) y los heredados no se pueden delegar.</p>
        {groups.map(([m, list]) => (
          <fieldset key={m} className="scope-editor">
            <legend>{moduleLabel(m)}</legend>
            {list.map((p) => (
              <label key={p.code} className={`check ${p.delegable ? '' : 'disabled'}`} title={p.delegable ? undefined : 'No delegable en perfiles personalizados'}>
                <input type="checkbox" disabled={!p.delegable} checked={selected.has(p.code)} onChange={() => toggle(p.code)} />
                <span><span className="mono small">{p.code}</span> — {p.description}{p.privileged && <span className="badge badge-orange">Protegido</span>}{p.legacy && <span className="badge badge-gray">Heredado</span>}</span>
              </label>
            ))}
          </fieldset>
        ))}
      </form>
    </Modal>
  );
}

// ------------------------------------------------------------------ C. Permisos (catálogo, solo lectura)

function PermissionsTab({ permissions }) {
  if (!permissions.length) return <Spinner />;
  const groups = new Map();
  for (const p of permissions) groups.set(p.module, [...(groups.get(p.module) ?? []), p]);
  return (
    <>
      <p className="muted small">Catálogo de permisos del sistema. No se crean ni se editan desde la interfaz: cada permiso lo define el desarrollo del sistema. Un permiso «protegido» es de administración de seguridad y solo lo tienen los perfiles protegidos.</p>
      {[...groups.entries()].map(([m, list]) => (
        <section key={m} className="panel" style={{ marginBottom: '1rem' }}>
          <h2>{moduleLabel(m)}</h2>
          <div className="table-wrap">
            <table className="table responsive">
              <thead><tr><th>Permiso</th><th>Descripción</th><th>Tipo</th><th>También concede</th></tr></thead>
              <tbody>
                {list.map((p) => (
                  <tr key={p.code}>
                    <td data-label="Permiso" className="mono">{p.code}</td>
                    <td data-label="Descripción">{p.description}</td>
                    <td data-label="Tipo">
                      {p.privileged && <span className="badge badge-orange">Protegido</span>}
                      {p.legacy && <span className="badge badge-gray">Heredado</span>}
                      {p.delegable && <span className="badge badge-green">Delegable</span>}
                    </td>
                    <td data-label="También concede">{p.implies.length ? p.implies.map((c) => <span key={c} className="chip mono">{c}</span>) : <span className="muted">—</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ))}
    </>
  );
}

// ------------------------------------------------------------------ D. Asignaciones (institución, sedes y agendas)

function AssignmentsTab({ users, options, canManage, onDone }) {
  const { user: me } = useAuth();
  const [editing, setEditing] = useState(null);
  if (!users) return <Spinner />;
  return (
    <>
      <p className="muted small">Institución: <strong>{options.institution?.name ?? '—'}</strong>. {options.sites.length} sedes · {options.professionals.length} agendas disponibles para asignar.</p>
      <div className="table-wrap">
        <table className="table responsive">
          <thead><tr><th>Usuario</th><th>Institución</th><th>Sedes</th><th>Agendas</th>{canManage && <th />}</tr></thead>
          <tbody>
            {users.map((u) => {
              const whole = u.scopes.some((s) => s.type === 'INSTITUCION');
              const sites = u.scopes.filter((s) => s.type === 'SEDE');
              const agendas = u.scopes.filter((s) => s.type === 'AGENDA');
              return (
                <tr key={u.id} className={u.active ? '' : 'inactive'}>
                  <td data-label="Usuario"><span className="mono">{u.username}</span><div className="muted small">{u.fullName}</div></td>
                  <td data-label="Institución">{whole ? <span className="badge badge-green">Toda la institución</span> : <span className="muted">Limitado</span>}</td>
                  <td data-label="Sedes">{whole ? <span className="muted">Todas</span> : sites.length ? sites.map((s) => <span key={s.siteId} className="chip">{s.siteName}</span>) : <span className="muted">—</span>}</td>
                  <td data-label="Agendas">{whole ? <span className="muted">Todas</span> : agendas.length ? agendas.map((s) => <span key={s.professionalId} className="chip">{s.professionalName}</span>) : <span className="muted">—</span>}</td>
                  {canManage && <td data-label="" className="row-actions">{u.id !== me.id && <button type="button" className="btn btn-ghost btn-sm" onClick={() => setEditing(u)}>Cambiar alcance</button>}</td>}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {editing && <ScopeModal user={editing} options={options} onClose={() => setEditing(null)} onSaved={(msg) => { setEditing(null); onDone(msg); }} />}
    </>
  );
}

function ScopeModal({ user, options, onClose, onSaved }) {
  const [scope, setScope] = useState(() => stateFromScopes(user.scopes));
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function save() {
    const scopes = scopesFromState(scope);
    if (!scopes.length) { setError('Indique toda la institución o al menos una sede o agenda.'); return; }
    setBusy(true);
    setError('');
    try {
      await api(`/admin/users/${user.id}`, { method: 'PATCH', body: { scopes } });
      onSaved(`Alcance de ${user.username} actualizado.`);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal wide title={`Alcance de ${user.username}`} onClose={onClose} footer={<>
      <button type="button" className="btn btn-ghost" onClick={onClose}>Volver</button>
      <button type="button" className="btn" disabled={busy} onClick={save}>{busy ? 'Guardando…' : 'Guardar'}</button>
    </>}>
      <Alert>{error}</Alert>
      <ScopeEditor value={scope} onChange={setScope} options={options} idPrefix="sm" />
    </Modal>
  );
}
