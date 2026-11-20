import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, errorText } from '../api.js';
import { fmtDate, fmtDateTime, fmtPlainDate, fmtTime, LONG_DATE, STATUS } from '../format.js';
import { Alert, BarList, Spinner, StatusBadge } from '../ui.jsx';
import { useAuth } from './StaffApp.jsx';
import { NavIcon } from '../patient/HeaderArt.jsx';
import { HeroWave } from './PanelArt.jsx';

const BASE = '/admisiones';
const SETUP_LINK = {
  sedes: `${BASE}/sedes`, servicios: `${BASE}/servicios`, profesionales: `${BASE}/profesionales`,
  'horarios de atención': `${BASE}/profesionales`,
};

/** Estado vacío ilustrado (solo presentación). */
function EmptyState({ icon, children }) {
  return (
    <div className="empty-state">
      <span className="empty-ico"><NavIcon name={icon} size={30} className="" /></span>
      <p>{children}</p>
    </div>
  );
}

/** Título de tarjeta con icono. */
function PanelTitle({ icon, children }) {
  return <h2><span className="panel-ico"><NavIcon name={icon} size={18} className="" /></span>{children}</h2>;
}

// Días que lleva esperando una solicitud (solo para destacar las más antiguas; no cambia el orden ni los datos).
const waitingDays = (createdAt) => Math.floor((Date.now() - new Date(createdAt).getTime()) / 86400000);

export default function Dashboard() {
  const { user, can } = useAuth();
  const navigate = useNavigate();
  const [data, setData] = useState(null);
  const [summary, setSummary] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    api('/staff/dashboard').then(setData).catch((e) => setError(errorText(e)));
    if (can('reports:read')) api('/staff/assistant/summary').then(setSummary).catch(() => {});
  }, [can]);

  if (error) return <Alert>{error}</Alert>;
  if (!data) return <Spinner />;

  const c = data.counts;
  const n = (...keys) => keys.reduce((sum, k) => sum + (c[k] || 0), 0);
  const list = (status) => `${BASE}/solicitudes?status=${status}`;
  const stats = [
    { icon: 'inbox', tone: 'blue', label: 'Pendientes de revisión', value: n('PENDIENTE'), to: list('PENDIENTE'), attention: n('PENDIENTE') > 0 },
    { icon: 'search', tone: 'violet', label: 'En revisión', value: n('EN_GESTION', 'INFO_SOLICITADA'), to: list('EN_GESTION,INFO_SOLICITADA') },
    { icon: 'calendarCheck', tone: 'green', label: 'Citas confirmadas', value: n('CONFIRMADA', 'REGISTRADA_EN_SALUDSYSTEM12'), to: list('CONFIRMADA,REGISTRADA_EN_SALUDSYSTEM12') },
    { icon: 'refresh', tone: 'orange', label: 'Reprogramadas por reconfirmar', value: n('REPROGRAMADA'), to: list('REPROGRAMADA'), attention: n('REPROGRAMADA') > 0 },
    { icon: 'xCircle', tone: 'red', label: 'Canceladas', value: n('CANCELADA'), to: list('CANCELADA') },
    { icon: 'calendarDays', tone: 'blue', label: 'Citas de hoy', value: data.todayAppointments.length, to: `${BASE}/calendario?view=timeGridDay` },
    { icon: 'mail', tone: 'slate', label: 'Solicitudes recibidas hoy', value: data.received.today, to: `${BASE}/solicitudes` },
  ];
  const distTotal = data.byService.reduce((sum, s) => sum + s.total, 0);
  const row = (a) => ({ className: 'clickable', onClick: () => navigate(`${BASE}/solicitudes/${a.id}`), tabIndex: 0, onKeyDown: (e) => e.key === 'Enter' && navigate(`${BASE}/solicitudes/${a.id}`) });

  return (
    <div className="dashboard">
      <header className="dash-hero">
        <img className="hero-photo" src="/brand/login-fachada.jpg" alt="" width="566" height="941" />
        <HeroWave />
        <div className="hero-brand">
          <img src="/brand/logo-sin-fondo.png" width="700" height="562" alt="Clínica Salud Divina de la Costa" />
        </div>
        <div className="hero-title">
          <h1>Inicio</h1>
          <p className="muted">{user.full_name} · {fmtPlainDate(data.today, LONG_DATE)}</p>
        </div>
        <div className="row-actions hero-actions">
          {can('appointments:create') && <Link className="btn" to={`${BASE}/solicitudes/nueva`}><NavIcon name="plusCircle" size={19} className="nav-ico" />Nueva cita</Link>}
          <Link className="btn btn-ghost" to={`${BASE}/calendario`}><NavIcon name="calendar" size={19} className="nav-ico" />Ver calendario</Link>
        </div>
      </header>

      {summary?.setupPending.length > 0 && (
        <Alert kind="warning">
          <strong>Configuración pendiente:</strong> faltan {summary.setupPending.map((item, i) => (
            <span key={item}>{i > 0 && ', '}{can('catalog:manage') ? <Link to={SETUP_LINK[item]}>{item}</Link> : item}</span>
          ))}. Mientras no se registren, el portal no puede ofrecer horarios a los pacientes.
        </Alert>
      )}

      <div className="stats">
        {stats.map((s) => (
          <Link key={s.label} to={s.to} className={`stat ${s.attention ? 'attention' : ''}`} data-tone={s.tone}>
            <span className="stat-ico"><NavIcon name={s.icon} size={22} className="" /></span>
            <strong>{s.value}</strong>
            <span className="stat-label">{s.label}</span>
          </Link>
        ))}
      </div>

      <div className="dash-grid">
        <section className="panel">
          <div className="panel-head">
            <PanelTitle icon="inbox">Solicitudes pendientes de revisión <small>(más antiguas primero)</small></PanelTitle>
            <Link to={list('PENDIENTE')}>Ver todas<NavIcon name="arrow" size={15} className="nav-ico" /></Link>
          </div>
          {data.pending.length === 0 ? <EmptyState icon="inbox">No hay solicitudes pendientes de revisión.</EmptyState> : (
            <ul className="item-list">
              {data.pending.map((a) => (
                <li key={a.id} {...row(a)} data-aged={waitingDays(a.createdAt) >= 2 ? 'true' : undefined}>
                  <div>
                    <strong>{a.patientName}</strong>
                    <small>{a.code} · {a.specialtyName} · recibida {fmtDateTime(a.createdAt)}</small>
                    {waitingDays(a.createdAt) >= 2 && <span className="aged-chip">Espera {waitingDays(a.createdAt)} días</span>}
                  </div>
                  <span className="item-when">{fmtDate(a.startAt)}<br />{fmtTime(a.startAt)}</span>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="panel">
          <div className="panel-head">
            <PanelTitle icon="calendarDays">Agenda de hoy <small>({data.todayAppointments.length})</small></PanelTitle>
            <Link to={`${BASE}/calendario?view=timeGridDay`}>Abrir el día<NavIcon name="arrow" size={15} className="nav-ico" /></Link>
          </div>
          {data.todayAppointments.length === 0 ? <EmptyState icon="calendarDays">No hay solicitudes ni citas para hoy.</EmptyState> : (
            <ul className="item-list">
              {data.todayAppointments.map((a) => (
                <li key={a.id} {...row(a)} data-status={a.status}>
                  <span className="item-time">{fmtTime(a.startAt)}</span>
                  <div>
                    <strong>{a.patientName}</strong>
                    <small>{a.specialtyName} · {a.professionalName} · {a.siteName}</small>
                  </div>
                  <StatusBadge status={a.status} short />
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="panel">
          <div className="panel-head"><PanelTitle icon="calendarCheck">Próximas citas <small>(7 días)</small></PanelTitle></div>
          {data.upcoming.length === 0 ? <EmptyState icon="calendarDays">No hay citas confirmadas en los próximos 7 días.</EmptyState> : (
            <ul className="item-list">
              {data.upcoming.map((a) => (
                <li key={a.id} {...row(a)}>
                  <span className="item-time">{fmtDate(a.startAt).replace(/\s\d{4}$/, '')}<br />{fmtTime(a.startAt)}</span>
                  <div>
                    <strong>{a.patientName}</strong>
                    <small>{a.specialtyName} · {a.professionalName}</small>
                  </div>
                  <StatusBadge status={a.status} short />
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="panel">
          <div className="panel-head"><PanelTitle icon="tooth">Cupos libres hoy</PanelTitle></div>
          {data.availabilityToday.length === 0 ? <EmptyState icon="layers">No hay servicios habilitados.</EmptyState> : (
            <ul className="avail-list">
              {data.availabilityToday.map((s) => (
                <li key={s.specialtyId}>
                  <span>{s.specialtyName}</span>
                  <span className={`avail-count ${s.freeSlots === 0 ? 'none' : ''}`}>
                    {s.freeSlots === 0 ? 'Sin cupos' : `${s.freeSlots} cupo${s.freeSlots === 1 ? '' : 's'}`}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="panel">
          <div className="panel-head"><PanelTitle icon="layers">Solicitudes por servicio <small>(últimos {data.distributionDays} días)</small></PanelTitle></div>
          <BarList items={data.byService} total={distTotal} empty="Sin solicitudes en el periodo." />
        </section>

        <section className="panel">
          <div className="panel-head"><PanelTitle icon="user">Solicitudes por profesional <small>(últimos {data.distributionDays} días)</small></PanelTitle></div>
          <BarList items={data.byProfessional} total={distTotal} empty="Sin solicitudes en el periodo." />
        </section>

        {summary && <AssistantPanel summary={summary} />}
      </div>
    </div>
  );
}

/** Asistente de gestión: señala y sugiere. No ejecuta ninguna acción. */
function AssistantPanel({ summary }) {
  return (
    <section className="panel span-2 assistant">
      <div className="panel-head">
        <PanelTitle icon="sparkles">Asistente de gestión <small>(solo señala y sugiere: no modifica solicitudes)</small></PanelTitle>
        <span className="muted small">Actualizado {fmtDateTime(summary.generatedAt)}</span>
      </div>
      {summary.findings.length === 0 ? <EmptyState icon="circleCheck">Sin hallazgos: no hay solicitudes que requieran atención.</EmptyState> : (
        <ul className="findings">
          {summary.findings.map((f) => (
            <li className="finding" key={f.key}>
              <details>
                <summary><span className={`sev sev-${f.severity}`}>{f.severity}</span>{f.title}</summary>
                <p>Acción sugerida: {f.suggestion}</p>
                <ul>
                  {f.items.map((i) => (
                    <li key={`${i.id}-${i.detail ?? ''}`}>
                      <Link className="mono" to={`${BASE}/solicitudes/${i.id}`}>{i.code}</Link>
                      <span>{i.patientName}</span>
                      <span className="muted">{i.specialtyName} · {fmtDate(i.startAt)} {fmtTime(i.startAt)}</span>
                      <span className="badge badge-gray">{STATUS[i.status]?.short}</span>
                      {i.detail && <span className="muted">{i.detail}</span>}
                    </li>
                  ))}
                </ul>
              </details>
            </li>
          ))}
        </ul>
      )}
      {!summary.notificationChannel.configured && (
        <p className="muted small" style={{ marginTop: '.75rem' }}>
          Notificaciones: no hay un canal configurado (WhatsApp pendiente). Los eventos se registran pero no se envían mensajes.
        </p>
      )}
    </section>
  );
}
