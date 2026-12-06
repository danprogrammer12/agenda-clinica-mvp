import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import FullCalendar from '@fullcalendar/react';
import dayGridPlugin from '@fullcalendar/daygrid';
import timeGridPlugin from '@fullcalendar/timegrid';
import luxonPlugin from '@fullcalendar/luxon3';
import esLocale from '@fullcalendar/core/locales/es';
import { api, errorText } from '../api.js';
import { fmtClock, isoDate, STATUS, TZ, UNRESOLVED } from '../format.js';
import { Alert, Drawer, Spinner } from '../ui.jsx';
import DayByProfessional from './DayByProfessional.jsx';
import RequestDetail from './RequestDetail.jsx';
import { professionalsFor, useCatalog } from './useCatalog.js';

const ALL_STATUSES = Object.keys(STATUS).join(',');
const CLOSED = ['CANCELADA', 'RECHAZADA'];

export default function CalendarPage() {
  const [params, setParams] = useSearchParams();
  const columns = params.get('vista') === 'odontologos';
  const [reloadKey, setReloadKey] = useState(0);
  const setView = (v) => setParams((p) => { const n = new URLSearchParams(p); if (v) n.set('vista', v); else n.delete('vista'); return n; }, { replace: true });
  const { services, sites, professionals } = useCatalog();
  const calRef = useRef(null);
  const [filters, setFilters] = useState({ siteId: '', specialtyId: '', professionalId: '', status: '', channel: '' });
  const filtersRef = useRef(filters);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState(null); // { id, code }
  const [external, setExternal] = useState(null); // cita de SaludSystem12 con datos del paciente

  useEffect(() => {
    filtersRef.current = filters;
    calRef.current?.getApi().refetchEvents();
  }, [filters]);

  const set = (k) => (e) => setFilters((f) => ({
    ...f, [k]: e.target.value, ...(k === 'specialtyId' || k === 'siteId' ? { professionalId: '' } : {}),
  }));
  const profOptions = professionalsFor(professionals, filters.specialtyId, filters.siteId);

  function fetchEvents(info, success, failure) {
    const f = filtersRef.current;
    api('/staff/calendar', { params: { from: info.startStr, to: info.endStr, ...f } })
      .then((rows) => {
        setError('');
        success(rows.map((r) => ({
          id: String(r.id),
          title: `${r.patientName} · ${r.specialtyName}`,
          start: r.startAt,
          end: r.endAt,
          backgroundColor: STATUS[r.status]?.color,
          borderColor: STATUS[r.status]?.color,
          // Las solicitudes sin confirmar llevan trama: se distinguen de las citas sin depender solo del color.
          classNames: [CLOSED.includes(r.status) ? 'ev-closed' : '', UNRESOLVED.includes(r.status) ? 'ev-unconfirmed' : ''].filter(Boolean),
          extendedProps: r,
        })));
      })
      .catch((e) => { setError(errorText(e)); failure(e); });
  }

  // Citas agendadas directamente en SaludSystem12. No tienen servicio, canal ni estado de Salutis: se ocultan al filtrar por ellos.
  function fetchExternal(info, success, failure) {
    const f = filtersRef.current;
    if (f.specialtyId || f.channel || f.status) return success([]);
    api('/staff/saludsystem/busy', { params: { from: info.startStr, to: info.endStr, siteId: f.siteId, professionalId: f.professionalId } })
      .then((rows) => success(rows.map((r) => ({
        id: `ss-${r.id}`, title: r.patient ? `${r.patient.name} · ${r.professionalName}` : `SaludSystem12 · ${r.professionalName}`, start: r.startAt, end: r.endAt,
        backgroundColor: '#5b6470', borderColor: '#5b6470', extendedProps: { ...r, external: true },
      }))))
      .catch((e) => { setError(errorText(e)); failure(e); });
  }

  return (
    <div className="calendar-page">
      <div className="page-head">
        <div>
          <h1>Calendario</h1>
          <p className="muted">Solicitudes y citas. Seleccione una para ver el detalle y gestionarla.</p>
        </div>
      </div>

      <div className="filters">
        <select value={filters.siteId} onChange={set('siteId')} aria-label="Sede">
          <option value="">Todas las sedes</option>
          {sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
        <select value={filters.specialtyId} onChange={set('specialtyId')} aria-label="Servicio">
          <option value="">Todos los servicios</option>
          {services.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
        <select value={filters.professionalId} onChange={set('professionalId')} aria-label="Profesional">
          <option value="">Todos los profesionales</option>
          {profOptions.map((p) => <option key={p.id} value={p.id}>{p.fullName}</option>)}
        </select>
        <select value={filters.channel} onChange={set('channel')} aria-label="Canal de origen">
          <option value="">Todos los canales</option>
          <option value="PORTAL">Portal web</option>
          <option value="WHATSAPP">WhatsApp</option>
          <option value="ADMISIONES">Registradas por el personal</option>
        </select>
        <select value={filters.status} onChange={set('status')} aria-label="Estado">
          <option value="">Activas (sin canceladas ni rechazadas)</option>
          <option value={UNRESOLVED.join(',')}>Por gestionar</option>
          {Object.entries(STATUS).map(([k, s]) => <option key={k} value={k}>{s.label}</option>)}
          <option value={ALL_STATUSES}>Todas</option>
        </select>
      </div>

      <div className="legend" aria-label="Convenciones">
        {Object.entries(STATUS).map(([k, s]) => <span key={k}><i style={{ background: s.color }} />{s.short}</span>)}
        <span><i style={{ background: '#5b6470' }} />SaludSystem12</span>
        <span>· Con trama: sin confirmar</span>
      </div>

      <Alert>{error}</Alert>

      <div className="view-switch" role="group" aria-label="Tipo de vista">
        <button type="button" aria-pressed={!columns} onClick={() => setView(null)}>Calendario</button>
        <button type="button" aria-pressed={columns} onClick={() => setView('odontologos')}>Un día por odontólogo</button>
      </div>

      <div className="calendar-layout">
        <div className="panel calendar-panel">
          {columns ? (
            <DayByProfessional filters={filters} reloadKey={reloadKey} onRequest={setSelected} onExternal={(r) => r.patient && setExternal(r)} />
          ) : <FullCalendar
            ref={calRef}
            plugins={[dayGridPlugin, timeGridPlugin, luxonPlugin]}
            locale={esLocale}
            timeZone={TZ}
            initialView={params.get('view') || (window.matchMedia('(max-width: 640px)').matches ? 'timeGridDay' : 'timeGridWeek')}
            headerToolbar={{ left: 'prev,next today', center: 'title', right: 'timeGridDay,timeGridWeek,dayGridMonth' }}
            buttonText={{ today: 'Hoy', day: 'Día', week: 'Semana', month: 'Mes' }}
            slotMinTime="06:00:00"
            slotMaxTime="20:00:00"
            slotDuration="00:30:00"
            allDaySlot={false}
            nowIndicator
            weekends
            navLinks
            height="auto"
            dayMaxEvents={4}
            slotEventOverlap={false}
            displayEventEnd={false}
            eventMinHeight={38}
            eventContent={(arg) => (
              <div className="ev-body">
                <span className="ev-time">{arg.timeText}</span>
                <span className="ev-title">{arg.event.title}</span>
              </div>
            )}
            eventTimeFormat={{ hour: '2-digit', minute: '2-digit', hour12: false }}
            slotLabelFormat={{ hour: '2-digit', minute: '2-digit', hour12: false }}
            eventSources={[fetchEvents, fetchExternal]}
            eventClick={(info) => {
              const p = info.event.extendedProps;
              if (p.external) return p.patient && setExternal({ ...p, startAt: info.event.start });
              setSelected({ id: Number(info.event.id), code: p.code });
            }}
            eventDidMount={(info) => {
              const p = info.event.extendedProps;
              if (p.external) {
                info.el.title = `Programada en SaludSystem12 · Nº ${p.ref}
${p.patient ? `${p.patient.name}
${p.patient.docType} ${p.patient.document}
` : ''}${p.professionalName}`;
                return;
              }
              info.el.title = `${p.code} · ${STATUS[p.status]?.label}\n${p.patientName}\n${p.specialtyName} · ${p.professionalName}\n${p.siteName}`;
            }}
          />}
        </div>
        <AvailabilityPanel services={services} sites={sites} professionals={professionals} />
      </div>

      {external && (
        <Drawer title="Cita en SaludSystem12" onClose={() => setExternal(null)}>
          <dl className="summary">
            <dt>Paciente</dt><dd>{external.patient.name}</dd>
            <dt>Documento</dt><dd>{[external.patient.docType, external.patient.document].filter(Boolean).join(' ')}</dd>
            <dt>Teléfono</dt><dd>{external.patient.phone || 'Sin teléfono'}</dd>
            <dt>Convenio</dt><dd>{external.patient.payer || 'Sin convenio'}{external.patient.visit ? ` · ${external.patient.visit}` : ''}</dd>
            <dt>Profesional</dt><dd>{external.professionalName}</dd>
            <dt>Fecha y hora</dt><dd>{new Date(external.startAt).toLocaleString('es-CO', { timeZone: TZ, dateStyle: 'full', timeStyle: 'short' })}</dd>
            <dt>Nº en SaludSystem12</dt><dd>{external.ref}</dd>
          </dl>
          <p className="muted small">Datos de solo lectura copiados de SaludSystem12; para cambiar la cita, hágalo allá.</p>
        </Drawer>
      )}

      {selected && (
        <Drawer title={`Solicitud ${selected.code}`} onClose={() => setSelected(null)}>
          <p className="small"><Link to={`/admisiones/solicitudes/${selected.id}`}>Abrir en página completa</Link></p>
          <RequestDetail id={selected.id} embedded onChanged={() => { calRef.current?.getApi().refetchEvents(); setReloadKey((k) => k + 1); }} />
        </Drawer>
      )}
    </div>
  );
}

/** Consulta rápida de cupos libres para responder a un paciente (por teléfono o mensaje). */
function AvailabilityPanel({ services, sites, professionals }) {
  const [specialtyId, setSpecialtyId] = useState('');
  const [siteId, setSiteId] = useState('');
  const [professionalId, setProfessionalId] = useState('');
  const [date, setDate] = useState(isoDate());
  const [slots, setSlots] = useState(undefined);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!specialtyId) return setSlots(undefined);
    setSlots(null);
    setError('');
    api('/catalog/availability', { params: { specialtyId, siteId, professionalId, date } })
      .then(setSlots)
      .catch((e) => { setSlots([]); setError(errorText(e)); });
  }, [specialtyId, siteId, professionalId, date]);

  const byProfessional = (slots || []).reduce((acc, s) => {
    (acc[`${s.professionalName} · ${s.siteName}`] ||= []).push(s.time);
    return acc;
  }, {});

  return (
    <aside className="panel availability-panel">
      <h2>Cupos libres</h2>
      <select value={specialtyId} onChange={(e) => { setSpecialtyId(e.target.value); setProfessionalId(''); }} aria-label="Servicio">
        <option value="">Elija un servicio</option>
        {services.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
      </select>
      <select value={siteId} onChange={(e) => { setSiteId(e.target.value); setProfessionalId(''); }} aria-label="Sede">
        <option value="">Todas las sedes</option>
        {sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
      </select>
      <select value={professionalId} onChange={(e) => setProfessionalId(e.target.value)} disabled={!specialtyId} aria-label="Profesional">
        <option value="">Todos los profesionales</option>
        {professionalsFor(professionals, specialtyId, siteId).map((p) => <option key={p.id} value={p.id}>{p.fullName}</option>)}
      </select>
      <input type="date" value={date} min={isoDate()} onChange={(e) => e.target.value && setDate(e.target.value)} aria-label="Fecha" />
      <Alert>{error}</Alert>
      {slots === undefined ? <p className="muted small">Elija un servicio para ver los cupos libres.</p>
        : slots === null ? <Spinner />
          : slots.length === 0 ? <p className="empty">Sin cupos libres ese día.</p>
            : Object.entries(byProfessional).map(([name, times]) => (
              <div key={name} className="avail-block">
                <strong>{name}</strong> <small className="muted">({times.length})</small>
                <div className="slot-chips">{times.map((t) => <span key={t}>{fmtClock(t)}</span>)}</div>
              </div>
            ))}
    </aside>
  );
}
