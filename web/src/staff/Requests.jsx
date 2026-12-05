import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { api, errorText } from '../api.js';
import { fmtDate, fmtDateTime, fmtTime, isoDate, STATUS, UNRESOLVED } from '../format.js';
import { Alert, Pager, Spinner, StatusBadge } from '../ui.jsx';
import { useAuth } from './StaffApp.jsx';
import { professionalsFor, useCatalog } from './useCatalog.js';

const FILTER_KEYS = ['q', 'status', 'specialtyId', 'siteId', 'channel', 'professionalId', 'dateFrom', 'dateTo', 'sort'];
const UNRESOLVED_VALUE = UNRESOLVED.join(',');

export default function Requests() {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const { can } = useAuth();
  const { services, sites, professionals } = useCatalog();
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [q, setQ] = useState(params.get('q') || '');

  const filters = Object.fromEntries(FILTER_KEYS.map((k) => [k, params.get(k) || '']));
  const page = Number(params.get('page') || 1);

  useEffect(() => {
    setData(null);
    setError('');
    api('/staff/appointments', { params: { ...filters, page, pageSize: 25 } })
      .then(setData)
      .catch((e) => setError(errorText(e)));
  }, [params.toString()]); // eslint-disable-line react-hooks/exhaustive-deps

  const [exporting, setExporting] = useState(false);
  const [exportNotice, setExportNotice] = useState(null);

  // Exporta lo que muestran los filtros actuales (todas las páginas). `fetch` directo: la respuesta no es JSON.
  async function exportCsv() {
    setExporting(true);
    setExportNotice(null);
    try {
      const res = await fetch(`/api/staff/appointments/export?${new URLSearchParams(Object.entries(filters).filter(([, v]) => v))}`, { credentials: 'same-origin' });
      if (res.status === 401) window.dispatchEvent(new Event('session-expired'));
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'No se pudo exportar');
      const url = URL.createObjectURL(await res.blob());
      const link = Object.assign(document.createElement('a'), { href: url, download: `citas-${isoDate()}.csv` });
      document.body.append(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      if (res.headers.get('x-export-truncated') === 'true') {
        setExportNotice({ kind: 'warning', text: 'El archivo quedó incompleto: supera el máximo de filas. Acote las fechas y exporte de nuevo.' });
      }
    } catch (e) {
      setExportNotice({ kind: 'error', text: errorText(e) });
    } finally {
      setExporting(false);
    }
  }

  function update(changes) {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(changes)) (v ? next.set(k, v) : next.delete(k));
    if (!('page' in changes)) next.delete('page');
    setParams(next);
  }

  const profOptions = professionalsFor(professionals, filters.specialtyId, filters.siteId);
  const knownStatus = !filters.status || STATUS[filters.status] || filters.status === UNRESOLVED_VALUE;

  return (
    <div>
      <div className="page-head">
        <h1>Solicitudes y citas</h1>
        <div className="row-actions">
          {can('reports:read') && <button type="button" className="btn btn-ghost" onClick={exportCsv} disabled={exporting}>{exporting ? 'Exportando…' : 'Exportar CSV'}</button>}
          {can('appointments:create') && <Link className="btn" to="/admisiones/solicitudes/nueva">Nueva cita</Link>}
        </div>
      </div>

      <form className="filters" onSubmit={(e) => { e.preventDefault(); update({ q }); }}>
        <input type="search" placeholder="Buscar por paciente, documento o código" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Buscar" />
        <select value={filters.status} onChange={(e) => update({ status: e.target.value })} aria-label="Estado">
          <option value="">Todos los estados</option>
          <option value={UNRESOLVED_VALUE}>Por gestionar (todas)</option>
          {Object.entries(STATUS).map(([k, s]) => <option key={k} value={k}>{s.label}</option>)}
          {!knownStatus && <option value={filters.status}>Selección combinada</option>}
        </select>
        <select value={filters.specialtyId} onChange={(e) => update({ specialtyId: e.target.value, professionalId: '' })} aria-label="Servicio">
          <option value="">Todos los servicios</option>
          {services.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
        <select value={filters.siteId} onChange={(e) => update({ siteId: e.target.value, professionalId: '' })} aria-label="Sede">
          <option value="">Todas las sedes</option>
          {sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
        <select value={filters.channel} onChange={(e) => update({ channel: e.target.value })} aria-label="Canal de origen">
          <option value="">Todos los canales</option>
          <option value="PORTAL">Portal web</option>
          <option value="WHATSAPP">WhatsApp</option>
          <option value="ADMISIONES">Registradas por el personal</option>
        </select>
        <select value={filters.professionalId} onChange={(e) => update({ professionalId: e.target.value })} aria-label="Profesional">
          <option value="">Todos los profesionales</option>
          {profOptions.map((p) => <option key={p.id} value={p.id}>{p.fullName}</option>)}
        </select>
        <label className="inline-label">Fecha desde <input type="date" value={filters.dateFrom} onChange={(e) => update({ dateFrom: e.target.value })} /></label>
        <label className="inline-label">hasta <input type="date" value={filters.dateTo} onChange={(e) => update({ dateTo: e.target.value })} /></label>
        <select value={filters.sort || 'created'} onChange={(e) => update({ sort: e.target.value })} aria-label="Orden">
          <option value="created">Recibidas más recientes</option>
          <option value="start">Por fecha de la cita</option>
        </select>
        <button className="btn btn-sm" type="submit">Buscar</button>
        {FILTER_KEYS.some((k) => params.get(k)) && (
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => { setQ(''); setParams({}); }}>Limpiar filtros</button>
        )}
      </form>

      <Alert>{error}</Alert>
      {exportNotice && <Alert kind={exportNotice.kind}>{exportNotice.text}</Alert>}
      {error ? null : !data ? <Spinner /> : data.items.length === 0 ? <p className="empty">No hay solicitudes con esos filtros.</p> : (
        <>
          <div className="table-wrap">
            <table className="table responsive">
              <thead>
                <tr>
                  <th>Código</th><th>Estado</th><th>Paciente</th><th>Servicio y sede</th><th>Fecha y hora</th><th>Recibida y responsable</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((a) => (
                  <tr key={a.id} onClick={() => navigate(`/admisiones/solicitudes/${a.id}`)} className="clickable">
                    <td data-label="Código" className="mono">
                      <Link to={`/admisiones/solicitudes/${a.id}`} onClick={(e) => e.stopPropagation()}>{a.code}</Link>
                    </td>
                    <td data-label="Estado"><StatusBadge status={a.status} short /></td>
                    <td data-label="Paciente">
                      <strong>{a.patientName}</strong>
                      <div className="muted small">{a.documentType} {a.documentNumber}</div>
                    </td>
                    <td data-label="Servicio y sede">
                      {a.specialtyName}
                      <div className="muted small">{a.professionalName} · {a.siteName}</div>
                    </td>
                    <td data-label="Fecha y hora">
                      {fmtDate(a.startAt)}
                      <div className="muted small">{fmtTime(a.startAt)}</div>
                    </td>
                    <td data-label="Recibida">
                      {fmtDateTime(a.createdAt)}
                      <div className="muted small">Responsable: {a.assignedUsername || 'sin asignar'}</div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pager page={page} total={data.total} pageSize={data.pageSize} noun="solicitud" plural="solicitudes" onPage={(p) => update({ page: String(p) })} />
        </>
      )}
    </div>
  );
}
