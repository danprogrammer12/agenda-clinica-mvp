import { useCallback, useEffect, useState } from 'react';
import { api, errorText } from '../api.js';
import { fmtClock, fmtPlainDate } from '../format.js';
import { Alert, Spinner } from '../ui.jsx';

/**
 * Días con horas libres, desde el primero disponible: el paciente no tiene que buscar día por día.
 * `value` es { date, time } o null; al elegir se entrega el turno con su fecha.
 */
export default function NextSlots({ serviceId, siteId, professionalId, value, onSelect, reload = 0 }) {
  const [days, setDays] = useState(null);
  const [nextFrom, setNextFrom] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const fetchPage = useCallback((from) => api('/catalog/next-availability', {
    params: { specialtyId: serviceId, siteId, professionalId, from },
  }), [serviceId, siteId, professionalId]);

  useEffect(() => {
    let current = true; // una respuesta de la selección anterior no debe pisar la nueva
    setDays(null);
    setError('');
    fetchPage()
      .then((r) => { if (current) { setDays(r.days); setNextFrom(r.nextFrom); } })
      .catch((e) => { if (current) { setDays([]); setNextFrom(null); setError(errorText(e)); } });
    return () => { current = false; };
  }, [fetchPage, reload]);

  async function more() {
    setBusy(true);
    try {
      const r = await fetchPage(nextFrom);
      setDays((d) => [...d, ...r.days]);
      setNextFrom(r.nextFrom);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  if (!days) return <Spinner label="Buscando horarios…" />;
  return (
    <div aria-live="polite">
      <Alert>{error}</Alert>
      {!days.length && !error && <Alert kind="info">No hay horarios disponibles{nextFrom ? ' en las próximas semanas' : ''}. {nextFrom ? 'Busque más adelante.' : 'Pruebe otra sede.'}</Alert>}
      <div role="radiogroup" aria-label="Horario">
        {days.map((d) => {
          // Cada hora una sola vez cuando no se eligió profesional.
          const slots = professionalId ? d.slots : [...new Map(d.slots.map((s) => [s.time, s])).values()];
          const title = fmtPlainDate(d.date, { weekday: 'long', day: 'numeric', month: 'long' });
          return (
            <section key={d.date} className="next-day">
              <h3>{title}</h3>
              <div className="slot-grid">
                {slots.map((s) => {
                  const selected = value?.date === d.date && value?.time === s.time;
                  return (
                    <button key={s.time} type="button" role="radio" aria-checked={selected} aria-label={`${title}, ${fmtClock(s.time)}`}
                      className={`slot ${selected ? 'selected' : ''}`} onClick={() => onSelect({ ...s, date: d.date })}>
                      {fmtClock(s.time)}
                    </button>
                  );
                })}
              </div>
            </section>
          );
        })}
      </div>
      {nextFrom && <p className="center"><button type="button" className="btn btn-ghost" disabled={busy} onClick={more}>{busy ? 'Buscando…' : 'Ver más fechas'}</button></p>}
    </div>
  );
}
