import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { NavLink, Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { api } from '../api.js';
import { DemoBanner, Spinner, usePageTitle } from '../ui.jsx';
import { NavIcon } from '../patient/HeaderArt.jsx';
import './panel.css';
import Login from './Login.jsx';
import Dashboard from './Dashboard.jsx';
import Requests from './Requests.jsx';
import RequestDetail from './RequestDetail.jsx';
import NewAppointment from './NewAppointment.jsx';
import CalendarPage from './CalendarPage.jsx';
import Patients from './Patients.jsx';
import Services from './Services.jsx';
import Sites from './Sites.jsx';
import Professionals from './Professionals.jsx';
import Availability from './Availability.jsx';
import AdminUsers from './AdminUsers.jsx';
import AuditLog from './AuditLog.jsx';
import AccountSecurity from './AccountSecurity.jsx';
import Communications from './Communications.jsx';
import Conversations from './Conversations.jsx';
import SaludSystem from './SaludSystem.jsx';

const AuthContext = createContext(null);
export const useAuth = () => useContext(AuthContext);

const BASE = '/admisiones';

// Icono de cada entrada del menú (solo presentación; el destino y el permiso siguen en NAV).
const NAV_ICON = {
  '': 'home', '/calendario': 'calendar', '/solicitudes': 'clipboard', '/pacientes': 'users', '/comunicaciones': 'mail', '/conversaciones': 'chat',
  '/profesionales': 'stethoscope', '/servicios': 'layers', '/sedes': 'pin', '/disponibilidad': 'clock', '/saludsystem': 'layers', '/usuarios': 'key', '/auditoria': 'shield',
};
const initials = (name) => (name || '').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('');

// Menú: cada entrada exige un permiso (el mismo que valida la API en cada ruta).
const NAV = [
  ['Operación', [
    ['', 'Inicio', 'appointments:read', true],
    ['/calendario', 'Calendario', 'appointments:read'],
    ['/solicitudes', 'Solicitudes y citas', 'appointments:read'],
    ['/pacientes', 'Pacientes', 'patients:read'],
    ['/comunicaciones', 'Comunicaciones', 'communications:read'],
    ['/conversaciones', 'Conversaciones', 'conversations:read'],
    ['/saludsystem', 'SaludSystem12', 'appointments:read'],
  ]],
  ['Configuración', [
    ['/profesionales', 'Profesionales', 'professionals:manage'],
    ['/servicios', 'Servicios', 'catalog:manage'],
    ['/sedes', 'Sedes', 'catalog:manage'],
    ['/disponibilidad', 'Disponibilidad', 'schedules:read'],
  ]],
  ['Administración', [
    ['/usuarios', 'Usuarios y permisos', 'users:read'],
    ['/auditoria', 'Auditoría', 'audit:read'],
  ]],
];

export default function StaffApp() {
  const [user, setUser] = useState(undefined); // undefined = verificando, null = sin sesión
  usePageTitle(user ? 'Panel administrativo' : 'Acceso del personal');

  useEffect(() => {
    api('/auth/me').then((r) => setUser(r.user)).catch(() => setUser(null));
    const onExpired = () => setUser(null);
    const onMfaRequired = () => api('/auth/me').then((r) => setUser(r.user)).catch(() => setUser(null));
    window.addEventListener('session-expired', onExpired);
    window.addEventListener('mfa-setup-required', onMfaRequired);
    return () => {
      window.removeEventListener('session-expired', onExpired);
      window.removeEventListener('mfa-setup-required', onMfaRequired);
    };
  }, []);

  const can = useCallback((perm) => Boolean(user?.permissions?.includes(perm)), [user]);

  if (user === undefined) return <Spinner />;
  if (!user) return <Login onLogin={setUser} />;

  // La política exige verificación en dos pasos y aún no está activa: solo se puede configurar.
  if (user.mfaSetupRequired) {
    return (
      <AuthContext.Provider value={{ user, setUser, can }}>
        <div className="login-page">
          <DemoBanner />
          <AccountSecurity forced />
          <p className="small center">
            <button type="button" className="btn-link" onClick={() => api('/auth/logout', { method: 'POST' }).finally(() => setUser(null))}>Cerrar sesión</button>
          </p>
        </div>
      </AuthContext.Provider>
    );
  }

  const guard = (perm, element) => (can(perm) ? element : <Navigate to={BASE} replace />);

  return (
    <AuthContext.Provider value={{ user, setUser, can }}>
      <StaffLayout>
        <Routes>
          <Route index element={<Dashboard />} />
          <Route path="calendario" element={guard('appointments:read', <CalendarPage />)} />
          <Route path="solicitudes" element={<Requests />} />
          <Route path="solicitudes/nueva" element={guard('appointments:create', <NewAppointment />)} />
          <Route path="solicitudes/:id" element={<RequestDetail />} />
          <Route path="pacientes" element={guard('patients:read', <Patients />)} />
          <Route path="profesionales" element={guard('professionals:manage', <Professionals />)} />
          <Route path="servicios" element={guard('catalog:manage', <Services />)} />
          <Route path="sedes" element={guard('catalog:manage', <Sites />)} />
          <Route path="disponibilidad" element={guard('schedules:read', <Availability />)} />
          <Route path="usuarios" element={guard('users:read', <AdminUsers />)} />
          <Route path="auditoria" element={guard('audit:read', <AuditLog />)} />
          <Route path="comunicaciones" element={guard('communications:read', <Communications />)} />
          <Route path="conversaciones" element={guard('conversations:read', <Conversations />)} />
          <Route path="saludsystem" element={guard('appointments:read', <SaludSystem />)} />
          <Route path="cuenta" element={<AccountSecurity />} />
          <Route path="*" element={<Navigate to={BASE} replace />} />
        </Routes>
      </StaffLayout>
    </AuthContext.Provider>
  );
}

function StaffLayout({ children }) {
  const { user, setUser, can } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [menuOpen, setMenuOpen] = useState(false);
  const [pending, setPending] = useState(null);

  // Contador de solicitudes pendientes de revisión en el menú (se actualiza al navegar).
  useEffect(() => {
    setMenuOpen(false);
    api('/staff/appointments', { params: { status: 'PENDIENTE', pageSize: 5 } }).then((r) => setPending(r.total)).catch(() => {});
  }, [location.pathname]);

  async function logout() {
    await api('/auth/logout', { method: 'POST' }).catch(() => {});
    setUser(null);
    navigate(BASE);
  }

  return (
    <div className="staff-shell">
      <DemoBanner />
      <div className="topbar">
        <button type="button" className="icon-btn" onClick={() => setMenuOpen((o) => !o)} aria-label="Menú" aria-expanded={menuOpen}>☰</button>
        <img className="sidebar-mark" src="/brand/salutis-icono.png" width="272" height="229" alt="" />
        <span className="wordmark">Salutis<i>.</i></span>
      </div>
      <aside className={`sidebar ${menuOpen ? 'open' : ''}`}>
        <div className="sidebar-brand">
          <div className="sidebar-lockup">
            <img className="sidebar-mark" src="/brand/salutis-icono.png" width="272" height="229" alt="" />
            <span className="sidebar-name"><span className="wordmark">Salutis<i>.</i></span><em>Portal de citas</em></span>
          </div>
          <small>Clínica Salud Divina de la Costa</small>
        </div>
        <nav aria-label="Panel administrativo">
          {NAV.map(([group, links]) => {
            const visible = links.filter(([, , perm]) => can(perm));
            if (!visible.length) return null;
            return (
              <div key={group}>
                <div className="nav-group">{group}</div>
                {visible.map(([path, label, , end]) => (
                  <NavLink key={path} to={`${BASE}${path}`} end={end}>
                    <NavIcon name={NAV_ICON[path]} size={19} className="nav-ico" />
                    <span className="nav-label">{label}</span>
                    {path === '/solicitudes' && pending > 0 && <span className="nav-count" title="Pendientes de revisión">{pending}</span>}
                  </NavLink>
                ))}
              </div>
            );
          })}
        </nav>
        <div className="sidebar-user">
          <div className="sidebar-person">
            <span className="sidebar-avatar" aria-hidden="true">{initials(user.full_name)}</span>
            <div>
              <strong>{user.full_name}</strong>
              <small>{user.username} · {user.role_name}</small>
            </div>
          </div>
          <NavLink to={`${BASE}/cuenta`} className="small">Mi cuenta y seguridad</NavLink>
          <button type="button" className="btn btn-sm" onClick={logout}><NavIcon name="logOut" size={17} className="nav-ico" />Cerrar sesión</button>
        </div>
      </aside>
      <main className="staff-main">{children}</main>
    </div>
  );
}
