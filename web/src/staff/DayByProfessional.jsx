import { useEffect, useMemo, useState } from 'react';
import { api, errorText } from '../api.js';
import { isoDate, STATUS, TZ } from '../format.js';
import { Alert, Spinner } from '../ui.jsx';

// Vista de un día con una columna por odontólogo (el calendario normal apila las citas simultáneas en columnas angostas).
const FIRST = 6 * 60;           // 06:00
const LAST = 20 * 60;           // 20:00
const PX_PER_MIN = 0.9;
const CLOSED = ['CANCELADA', 'RECHAZADA'];
const UNRESOLVED_STATES = ['PENDIENTE', 'EN_GESTION', 'INFO_SOLICITADA'];

const clock = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false });
const minutesOf = (iso) => { const [h, m] = clock.format(new Date(iso)).split(':').map(Number); return h * 60 + m; };
const hhmm = (min) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
const addDay = (date, n) => { const d = new Date(`${date}T12:00:00-05:00`); d.setUTCDate(d.getUTCDate() + n); return isoDate(d); };

/** Reparte las citas que se cruzan dentro de una misma columna en carriles, para que ninguna tape a otra. */
function lanes(items) {
  const ends = [];
  const placed = [...items].sort((a, b) => a.start - b.start).map((it) => {
    let lane = ends.findIndex((end) => end <= it.start);
    if (lane < 0) lane = ends.length;
    ends[lane] = it.end;
    return { ...it, lane };
  });
  return { placed, count: Math.max(ends.length, 1) };
}

export default function DayByProfessional({ filters, onRequest, onExternal, reloadKey }) {
  const [date, setDate] = useState(isoDate());
  const [items, setItems] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let live = true;
    setItems(null);
    const range = { from: `${date}T00:00:00-05:00`, to: `${addDay(date, 1)}T00:00:00-05:00` };
    const onlyRequests = filters.specialtyId || filters.channel || filters.status;
    Promise.all([
      api('/staff/calendar', { params: { ...range, ...filters } }),
      onlyRequests ? [] : api('/staff/saludsystem/busy', { params: { ...range, siteId: filters.siteId, professionalId: filters.professionalId } }),
    ]).then(([requests, external]) => {
      if (!live) return;
      setError('');
      const toItem = (r, kind) => ({
        kind, r, professional: r.professionalName, start: minutesOf(r.startAt),
        end: Math.max(minutesOf(r.endAt), minutesOf(r.startAt) + 15),
      });
      setItems([...requests.map((r) => toItem(r, 'request')), ...external.map((r) => toItem(r, 'external'))]);
    }).catch((e) => { if (live) setError(errorText(e)); });
    return () => { live = false; };
  }, [date, filters, reloadKey]);

  const columns = useMemo(() => {
    const by = new Map();
    for (const it of items ?? []) by.set(it.professional, [...(by.get(it.professional) ?? []), it]);
    return [...by.entries()].sort(([a], [b]) => a.localeCompare(b, 'es')).map(([name, list]) => ({ name, ...lanes(list) }));
  }, [items]);

  const hours = [];
  for (let m = FIRST; m < LAST; m += 60) hours.push(m);
  const height = (LAST - FIRST) * PX_PER_MIN;
  const label = new Date(`${date}T12:00:00-05:00`).toLocaleDateString('es-CO', { timeZone: TZ, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });

  return (
    <div className="day-cols">
      <div className="day-cols-bar">
        <button type="button" className="btn btn-ghost" onClick={() => setDate(addDay(date, -1))}>‹ Anterior</button>
        <button type="button" className="btn btn-ghost" onClick={() => setDate(isoDate())}>Hoy</button>
        <button type="button" className="btn btn-ghost" onClick={() => setDate(addDay(date, 1))}>Siguiente ›</button>
        <input type="date" value={date} aria-label="Fecha" onChange={(e) => e.target.value && setDate(e.target.value)} />
        <strong className="day-cols-title">{label}</strong>
      </div>
      <Alert>{error}</Alert>
      {items === null && !error && <Spinner />}
      {items?.length === 0 && <p className="muted">No hay citas este día con los filtros elegidos.</p>}
      {columns.length > 0 && (
        <div className="day-cols-scroll">
          <div className="day-cols-grid" style={{ gridTemplateColumns: `3.2rem repeat(${columns.length}, minmax(11rem, 1fr))` }}>
            <div className="day-cols-corner" />
            {columns.map((c) => <div key={c.name} className="day-cols-head" title={c.name}>{c.name}<span>{c.placed.length} citas</span></div>)}
            <div className="day-cols-hours" style={{ height }}>
              {hours.map((m) => <span key={m} style={{ top: (m - FIRST) * PX_PER_MIN }}>{hhmm(m)}</span>)}
            </div>
            {columns.map((c) => (
              <div key={c.name} className="day-cols-col" style={{ height }}>
                {hours.map((m) => <i key={m} style={{ top: (m - FIRST) * PX_PER_MIN }} />)}
                {c.placed.map((it) => {
                  const { r } = it;
                  const external = it.kind === 'external';
                  const color = external ? '#5b6470' : STATUS[r.status]?.color;
                  const title = external ? (r.patient?.name ?? 'Cita en SaludSystem12') : r.patientName;
                  const sub = external ? (r.patient?.payer ?? '') : r.specialtyName;
                  const cls = ['day-ev', !external && CLOSED.includes(r.status) ? 'closed' : '', !external && UNRESOLVED_STATES.includes(r.status) ? 'unconfirmed' : ''].filter(Boolean).join(' ');
                  const clickable = !external || r.patient;
                  return (
                    <button key={`${it.kind}-${r.id}`} type="button" className={cls} disabled={!clickable}
                      style={{
                        top: (Math.max(it.start, FIRST) - FIRST) * PX_PER_MIN, height: Math.max((it.end - it.start) * PX_PER_MIN - 2, 20),
                        left: `${(it.lane / c.count) * 100}%`, width: `${100 / c.count}%`, background: color,
                      }}
                      title={`${hhmm(it.start)} · ${title}${sub ? `\n${sub}` : ''}${external ? `\nSaludSystem12 · Nº ${r.ref}` : `\n${r.code}`}`}
                      onClick={() => (external ? onExternal({ ...r, startAt: new Date(r.startAt) }) : onRequest({ id: Number(r.id), code: r.code }))}>
                      <b>{hhmm(it.start)}</b> {title}
                      {sub && <small>{sub}</small>}
                    </button>
                  );
                })}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
