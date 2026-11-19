import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, errorText } from '../api.js';
import { fmtDateTime } from '../format.js';
import { Alert, Drawer, Empty, Pager, Spinner, StatusBadge as RequestStatusBadge } from '../ui.jsx';
import { useAuth } from './StaffApp.jsx';

/**
 * Bandeja de WhatsApp con atención humana. El asistente automático responde con un menú controlado; cuando el paciente pide
 * un asesor (o el asistente no lo entiende dos veces) la conversación queda «En espera» y una persona la toma, responde con
 * texto libre mientras la ventana de 24 h esté abierta, la devuelve al asistente o la cierra. Todo queda en la bitácora.
 */
const STATUS = {
  BOT: ['Asistente automático', 'blue'],
  ESPERA_ASESOR: ['En espera de asesor', 'orange'],
  ASESOR: ['Con un asesor', 'green'],
  CERRADA: ['Cerrada', 'gray'],
};
const FILTERS = [
  ['', 'Abiertas'],
  ['ESPERA_ASESOR', 'En espera de asesor'],
  ['ASESOR', 'Con un asesor'],
  ['BOT', 'Asistente automático'],
  ['CERRADA', 'Cerradas'],
];
const DELIVERY = { PENDIENTE: 'En cola', PROCESANDO: 'Enviando', REINTENTO: 'Reintentando', ENVIADO: 'Enviado', ENTREGADO: 'Entregado', FALLIDO: 'No se pudo enviar', OMITIDO: 'No enviado', SIN_CANAL: 'Sin canal' };
const SENDER = { PACIENTE: 'Paciente', BOT: 'Asistente', ASESOR: 'Asesor', SISTEMA: 'Sistema' };

const StatusBadge = ({ status }) => {
  const [label, tone] = STATUS[status] ?? [status, 'gray'];
  return <span className={`badge badge-${tone}`}>{label}</span>;
};

export default function Conversations() {
  const { can } = useAuth();
  const [status, setStatus] = useState('');
  const [mine, setMine] = useState(false);
  const [q, setQ] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [openId, setOpenId] = useState(null);

  const load = useCallback(() => {
    api('/staff/conversations', { params: { status, mine: mine ? 'true' : '', q: search, page, pageSize: 25 } })
      .then((d) => { setData(d); setError(''); })
      .catch((e) => setError(errorText(e)));
  }, [status, mine, search, page]);
  useEffect(() => { setData(null); load(); }, [load]);
  // La bandeja se refresca sola cada 30 s para ver mensajes nuevos sin recargar la página.
  useEffect(() => { const t = setInterval(load, 30_000); return () => clearInterval(t); }, [load]);

  const waiting = data?.open?.ESPERA_ASESOR ?? 0;

  return (
    <div>
      <div className="page-head">
        <div>
          <h1>Conversaciones de WhatsApp</h1>
          <p className="muted">Mensajes de pacientes que escriben a la Clínica. {waiting > 0 ? `${waiting} en espera de un asesor.` : 'Ninguna conversación en espera de un asesor.'}</p>
        </div>
      </div>
      <Alert>{error}</Alert>

      <form className="filters" onSubmit={(e) => { e.preventDefault(); setPage(1); setSearch(q); }}>
        <input type="search" placeholder="Nombre, documento o teléfono" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Buscar" />
        <select value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }} aria-label="Estado">
          {FILTERS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
        <label className="inline-field">
          <input type="checkbox" checked={mine} onChange={(e) => { setMine(e.target.checked); setPage(1); }} /> Solo las mías
        </label>
        <button className="btn btn-sm">Buscar</button>
      </form>

      {!data ? <Spinner /> : data.items.length === 0 ? (
        <Empty>No hay conversaciones con esos filtros.</Empty>
      ) : (
        <>
          <div className="table-wrap">
            <table className="table responsive">
              <thead><tr><th>Contacto</th><th>Último mensaje</th><th>Estado</th><th>Atiende</th><th>Recibido</th></tr></thead>
              <tbody>
                {data.items.map((c) => (
                  <tr key={c.id} className="clickable" tabIndex={0} onClick={() => setOpenId(c.id)} onKeyDown={(e) => e.key === 'Enter' && setOpenId(c.id)}>
                    <td data-label="Contacto">
                      <strong>{c.patientName ?? 'Sin paciente asociado'}</strong>
                      <div className="muted small mono">{c.contact}</div>
                    </td>
                    <td data-label="Último mensaje">
                      {c.unread > 0 && <span className="badge badge-navy" aria-label={`${c.unread} sin leer`}>{c.unread} nuevo{c.unread === 1 ? '' : 's'}</span>}{' '}
                      <span className="chat-preview">{c.preview ?? '—'}</span>
                    </td>
                    <td data-label="Estado">
                      <StatusBadge status={c.status} />
                      {c.status !== 'CERRADA' && !c.windowOpen && <div className="muted small">Ventana de 24 h vencida</div>}
                    </td>
                    <td data-label="Atiende">{c.assignedTo ?? '—'}</td>
                    <td data-label="Recibido">{fmtDateTime(c.lastMessageAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pager page={page} total={data.total} pageSize={data.pageSize} onPage={setPage} noun="conversación" plural="conversaciones" />
        </>
      )}

      {openId && <Thread id={openId} canReply={can('conversations:reply')} onClose={() => { setOpenId(null); load(); }} onChanged={load} />}
    </div>
  );
}

function Thread({ id, canReply, onClose, onChanged }) {
  const { user } = useAuth();
  const [c, setC] = useState(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const endRef = useRef(null);

  const load = useCallback(() => api(`/staff/conversations/${id}`).then(setC).catch((e) => setError(errorText(e))), [id]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { endRef.current?.scrollIntoView?.({ block: 'end' }); }, [c?.messages?.length]);

  const act = async (path, body, okMessage) => {
    setBusy(true); setError(''); setNotice('');
    try {
      await api(`/staff/conversations/${id}/${path}`, { method: 'POST', body });
      if (okMessage) setNotice(okMessage);
      if (path === 'reply') setText('');
      await load();
      onChanged();
    } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  };

  const mineNow = c?.status === 'ASESOR' && c.assignedToId === user?.id;
  const takenByOther = c?.status === 'ASESOR' && !mineNow;

  return (
    <Drawer title={c ? (c.patientName ?? 'Conversación de WhatsApp') : 'Conversación'} onClose={onClose}>
      <Alert>{error}</Alert>
      <Alert kind="success">{notice}</Alert>
      {!c ? <Spinner /> : (
        <>
          <dl className="summary compact">
            <dt>Estado</dt><dd><StatusBadge status={c.status} /></dd>
            <dt>Atiende</dt><dd>{c.assignedTo ?? '—'}</dd>
            <dt>Teléfono</dt><dd className="mono">{c.contact}</dd>
            <dt>Paciente</dt><dd>{c.patientName ? `${c.patientName} · ${c.documentType ?? ''} ${c.documentNumber ?? ''}` : 'Sin asociar (el teléfono no identifica a un único paciente)'}</dd>
          </dl>
          <p className="muted small">
            {c.windowOpen
              ? `Puede responder con texto libre hasta ${fmtDateTime(c.windowExpiresAt)} (24 h desde el último mensaje del paciente).`
              : 'Pasaron más de 24 horas desde el último mensaje del paciente: solo se pueden enviar plantillas desde el centro de comunicaciones.'}
          </p>

          {c.requests?.length > 0 && (
            <section className="mentioned-requests" aria-labelledby="mentioned-title">
              <h3 id="mentioned-title">Solicitudes mencionadas por el paciente</h3>
              <ul>
                {c.requests.map((r) => (
                  <li key={r.id}><Link to={`/admisiones/solicitudes/${r.id}`} className="mono">{r.code}</Link> <RequestStatusBadge status={r.status} short /></li>
                ))}
              </ul>
              <p className="muted small">
                Referencia de solo lectura: el paciente escribió este código, pero eso no verifica su identidad. Confirme sus datos antes de dar
                información, y registre cualquier reprogramación o cancelación con las acciones de la solicitud.
              </p>
            </section>
          )}

          <ol className="chat" aria-label="Historial de mensajes">
            {c.messages.map((m) => (
              <li key={m.id} className={`chat-msg chat-${m.direction === 'ENTRANTE' ? 'in' : 'out'} chat-${m.sender.toLowerCase()}`}>
                <div className="chat-meta">
                  {SENDER[m.sender] ?? m.sender}{m.user ? ` · ${m.user}` : ''} · {fmtDateTime(m.createdAt)}
                </div>
                <div className="chat-body">{m.body}</div>
                {m.direction !== 'ENTRANTE' && m.deliveryStatus && (
                  <div className="chat-meta">{m.readAt ? `Leído · ${fmtDateTime(m.readAt)}` : (DELIVERY[m.deliveryStatus] ?? m.deliveryStatus)}{m.deliveryError ? ` · ${m.deliveryError}` : ''}</div>
                )}
              </li>
            ))}
            <li ref={endRef} aria-hidden="true" />
          </ol>

          {canReply && c.status !== 'CERRADA' && (
            <div className="chat-actions">
              {takenByOther && <Alert kind="info">Otra persona ({c.assignedTo}) está atendiendo esta conversación.</Alert>}
              {!mineNow && !takenByOther && (
                <button type="button" className="btn" disabled={busy} onClick={() => act('take', undefined, 'Conversación tomada: el asistente automático deja de responder.')}>Tomar conversación</button>
              )}
              {mineNow && (
                <form onSubmit={(e) => { e.preventDefault(); act('reply', { text }, 'Mensaje en cola para enviar.'); }}>
                  <label htmlFor="chat-text" className="sr-only">Su respuesta al paciente</label>
                  <textarea id="chat-text" rows={3} maxLength={1000} value={text} onChange={(e) => setText(e.target.value)}
                    disabled={busy || !c.windowOpen} placeholder={c.windowOpen ? 'Escriba su respuesta…' : 'Ventana de 24 h vencida'} />
                  <div className="row-actions">
                    <button className="btn" disabled={busy || !c.windowOpen || !text.trim()}>Enviar respuesta</button>
                    <span className="muted small">{text.length}/1000</span>
                  </div>
                </form>
              )}
              {!takenByOther && (
                <div className="row-actions">
                  {c.status !== 'BOT' && <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => act('release', undefined, 'Conversación devuelta al asistente automático.')}>Devolver al asistente</button>}
                  <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => act('close', undefined, 'Conversación cerrada.')}>Cerrar conversación</button>
                </div>
              )}
            </div>
          )}
        </>
      )}
    </Drawer>
  );
}
