import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, errorText } from '../api.js';
import { CHANNEL_NAME, fmtDate, fmtDateTime, fmtTime, NOTIFICATION_LABEL, NOTIFICATION_STATUS } from '../format.js';
import { Alert, Drawer, Empty, Field, Modal, Pager, Spinner } from '../ui.jsx';
import { useAuth } from './StaffApp.jsx';
import WhatsappContactSettings from './WhatsappContactSettings.jsx';

/**
 * Centro de comunicaciones: historial de mensajes (WhatsApp, SMS y correo), envío manual con plantillas,
 * plantillas y ajustes. El estado de cada mensaje es el que informó el proveedor: «Aceptada» no es «Entregada».
 */
const STATUS_TONE = { ENTREGADO: 'green', ENVIADO: 'blue', PENDIENTE: 'orange', PROCESANDO: 'orange', REINTENTO: 'orange', FALLIDO: 'red', OMITIDO: 'gray', SIN_CANAL: 'gray' };
const KIND_LABEL = { AUTOMATICA: 'Automática', RECORDATORIO: 'Recordatorio', MANUAL: 'Manual' };
const STATUS_GROUPS = [
  ['', 'Todos los estados'],
  ['PENDIENTE,PROCESANDO,REINTENTO', 'Pendientes y en reintento'],
  ['ENVIADO,ENTREGADO', 'Enviadas y entregadas'],
  ['FALLIDO', 'Fallidas'],
  ['OMITIDO,SIN_CANAL', 'No enviadas (omitidas o sin canal)'],
];
const TABS = [['historial', 'Historial'], ['plantillas', 'Plantillas'], ['ajustes', 'Ajustes']];

const StatusBadge = ({ status }) => <span className={`badge badge-${STATUS_TONE[status] ?? 'gray'}`}>{NOTIFICATION_STATUS[status] ?? status}</span>;

export default function Communications() {
  const { can } = useAuth();
  const [tab, setTab] = useState('historial');
  return (
    <div>
      <div className="page-head">
        <div>
          <h1>Centro de comunicaciones</h1>
          <p className="muted">Mensajes a pacientes por WhatsApp, SMS y correo: historial, envío con plantillas y ajustes.</p>
        </div>
      </div>
      <div className="tabs" role="tablist" aria-label="Secciones del centro de comunicaciones">
        {TABS.map(([key, label]) => (
          <button key={key} type="button" role="tab" id={`tab-${key}`} aria-selected={tab === key} aria-controls={`panel-${key}`}
            className={`tab ${tab === key ? 'active' : ''}`} onClick={() => setTab(key)}>{label}</button>
        ))}
      </div>
      <div role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`}>
        {tab === 'historial' && <History canSend={can('communications:send')} />}
        {tab === 'plantillas' && <Templates canManage={can('communications:manage')} />}
        {tab === 'ajustes' && <Settings canManage={can('communications:manage')} />}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- historial

const FILTER_KEYS = ['q', 'channel', 'status', 'kind', 'dateFrom', 'dateTo', 'appointmentId'];

function History({ canSend }) {
  const [params, setParams] = useSearchParams();
  const filters = Object.fromEntries(FILTER_KEYS.map((k) => [k, params.get(k) || '']));
  const [page, setPage] = useState(1);
  const [q, setQ] = useState(filters.q);
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [openId, setOpenId] = useState(null);
  const [sending, setSending] = useState(Boolean(params.get('nuevo')));

  const queryKey = JSON.stringify(filters);
  const load = useCallback(() => {
    api('/staff/communications', { params: { ...filters, page, pageSize: 25 } }).then(setData).catch((e) => setError(errorText(e)));
  }, [queryKey, page]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { setData(null); setError(''); load(); }, [load]);

  const update = (changes) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(changes)) (v ? next.set(k, v) : next.delete(k));
    next.delete('nuevo');
    setPage(1);
    setParams(next, { replace: true });
  };

  return (
    <div>
      <div className="row-actions" style={{ justifyContent: 'space-between', marginBottom: '.75rem' }}>
        <SevenDays counts={data?.last7days} onPick={(status) => update({ status })} />
        {canSend && <button type="button" className="btn" onClick={() => setSending(true)}>Nuevo mensaje</button>}
      </div>
      <Alert kind="success">{notice}</Alert>
      <Alert>{error}</Alert>

      <form className="filters" onSubmit={(e) => { e.preventDefault(); update({ q }); }}>
        <input type="search" placeholder="Código (SOL-…), nombre o documento" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Buscar" />
        <select value={filters.channel} onChange={(e) => update({ channel: e.target.value })} aria-label="Canal">
          <option value="">Todos los canales</option>
          {Object.entries(CHANNEL_NAME).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        <select value={filters.status} onChange={(e) => update({ status: e.target.value })} aria-label="Estado">
          {STATUS_GROUPS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
        <select value={filters.kind} onChange={(e) => update({ kind: e.target.value })} aria-label="Origen">
          <option value="">Automáticos y manuales</option>
          {Object.entries(KIND_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        <label className="inline-field">Desde <input type="date" value={filters.dateFrom} onChange={(e) => update({ dateFrom: e.target.value })} /></label>
        <label className="inline-field">Hasta <input type="date" value={filters.dateTo} onChange={(e) => update({ dateTo: e.target.value })} /></label>
        <button className="btn btn-sm">Buscar</button>
        {FILTER_KEYS.some((k) => filters[k]) && (
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => { setQ(''); setParams({}, { replace: true }); }}>Limpiar filtros</button>
        )}
      </form>
      {filters.appointmentId && <Alert kind="info">Mostrando solo los mensajes de una solicitud. <button type="button" className="btn-link" onClick={() => update({ appointmentId: '' })}>Ver todos</button></Alert>}

      {!data ? <Spinner /> : data.items.length === 0 ? (
        <Empty>No hay mensajes con esos filtros.</Empty>
      ) : (
        <>
          <div className="table-wrap">
            <table className="table responsive">
              <thead><tr><th>Fecha</th><th>Canal</th><th>Mensaje</th><th>Destinatario</th><th>Solicitud</th><th>Estado</th></tr></thead>
              <tbody>
                {data.items.map((c) => (
                  <tr key={c.id} className="clickable" tabIndex={0} onClick={() => setOpenId(c.id)} onKeyDown={(e) => e.key === 'Enter' && setOpenId(c.id)}>
                    <td data-label="Fecha">{fmtDateTime(c.createdAt)}</td>
                    <td data-label="Canal">{CHANNEL_NAME[c.channel]}</td>
                    <td data-label="Mensaje">
                      {NOTIFICATION_LABEL[c.eventType] || c.eventType}
                      <div className="muted small">{KIND_LABEL[c.kind]}{c.createdBy ? ` · ${c.createdBy}` : ''}</div>
                    </td>
                    <td data-label="Destinatario" className="mono">{c.recipient}</td>
                    <td data-label="Solicitud" className="mono">{c.appointmentCode ?? '—'}</td>
                    <td data-label="Estado">
                      <StatusBadge status={c.status} />
                      {c.error && <div className="muted small">{c.error}{c.attempts > 1 ? ` (intento ${c.attempts} de ${c.maxAttempts})` : ''}</div>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pager page={page} total={data.total} pageSize={data.pageSize} onPage={setPage} noun="mensaje" />
        </>
      )}

      {openId && <MessageDrawer id={openId} canSend={canSend} onClose={() => setOpenId(null)} onChanged={() => { load(); }} />}
      {sending && (
        <SendModal preselect={params.get('nuevo')} onClose={() => setSending(false)}
          onSent={(msg) => { setSending(false); setNotice(msg); load(); }} />
      )}
    </div>
  );
}

function SevenDays({ counts, onPick }) {
  if (!counts) return <span />;
  const order = ['PENDIENTE', 'REINTENTO', 'ENVIADO', 'ENTREGADO', 'FALLIDO', 'OMITIDO', 'SIN_CANAL'].filter((s) => counts[s]);
  if (!order.length) return <span className="muted small">Sin mensajes en los últimos 7 días.</span>;
  return (
    <div className="chips" aria-label="Mensajes de los últimos 7 días por estado">
      <span className="muted small">Últimos 7 días:</span>
      {order.map((s) => (
        <button key={s} type="button" className={`chip badge badge-${STATUS_TONE[s]}`} onClick={() => onPick(s)}>{counts[s]} · {NOTIFICATION_STATUS[s]}</button>
      ))}
    </div>
  );
}

function MessageDrawer({ id, canSend, onClose, onChanged }) {
  const [c, setC] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => api(`/staff/communications/${id}`).then(setC).catch((e) => setError(errorText(e))), [id]);
  useEffect(() => { load(); }, [load]);

  async function retry() {
    setBusy(true);
    setError('');
    try {
      await api(`/staff/communications/${id}/retry`, { method: 'POST' });
      await load();
      onChanged();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Drawer title="Detalle del mensaje" onClose={onClose}>
      <Alert>{error}</Alert>
      {!c ? <Spinner /> : (
        <div className="dialog-body">
          <p><StatusBadge status={c.status} /> {c.error && <span className="muted small">{c.error}</span>}</p>
          <dl className="summary compact">
            <dt>Canal</dt><dd>{CHANNEL_NAME[c.channel]}</dd>
            <dt>Destinatario</dt><dd className="mono">{c.recipient}</dd>
            <dt>Origen</dt><dd>{KIND_LABEL[c.kind]}{c.createdBy ? ` · ${c.createdBy}` : ''}</dd>
            <dt>Mensaje</dt><dd>{NOTIFICATION_LABEL[c.eventType] || c.eventType}{c.templateVersion ? ` (plantilla v${c.templateVersion})` : ''}</dd>
            {c.appointmentId && <><dt>Solicitud</dt><dd><Link to={`/admisiones/solicitudes/${c.appointmentId}`} className="mono">{c.appointmentCode}</Link></dd></>}
            <dt>Creado</dt><dd>{fmtDateTime(c.createdAt)}</dd>
            <dt>Aceptado por el proveedor</dt><dd>{c.sentAt ? fmtDateTime(c.sentAt) : '—'}</dd>
            <dt>Entregado</dt><dd>{c.deliveredAt ? fmtDateTime(c.deliveredAt) : '—'}{c.readAt ? ` · leído ${fmtDateTime(c.readAt)}` : ''}</dd>
            <dt>Intentos</dt><dd>{c.attempts} de {c.maxAttempts}{c.nextAttemptAt && ['REINTENTO', 'PENDIENTE'].includes(c.status) ? ` · próximo: ${fmtDateTime(c.nextAttemptAt)}` : ''}</dd>
            {c.provider && <><dt>Proveedor</dt><dd>{c.provider}{c.providerMessageId ? <span className="mono small"> · {c.providerMessageId}</span> : ''}</dd></>}
          </dl>
          {c.subject && <p><strong>Asunto:</strong> {c.subject}</p>}
          <h3>Texto</h3>
          <pre className="message-text">{c.body}</pre>
          {c.providerResponse && (
            <details>
              <summary>Respuesta del proveedor</summary>
              <pre className="message-text small">{JSON.stringify(c.providerResponse, null, 2)}</pre>
            </details>
          )}
          <h3>Eventos del proveedor</h3>
          {c.events.length === 0 ? <p className="muted small">Todavía no hay eventos de entrega.</p> : (
            <ul className="notif-list">
              {c.events.map((e) => (
                <li key={e.id}><span>{{ ENVIADO: 'Enviado', ENTREGADO: 'Entregado', LEIDO: 'Leído', FALLIDO: 'Falló', QUEJA: 'Marcado como no deseado' }[e.eventType] ?? e.eventType}</span>
                  {e.error && <span className="muted small">{e.error}</span>}<time>{fmtDateTime(e.occurredAt ?? e.receivedAt)}</time></li>
              ))}
            </ul>
          )}
          {canSend && ['FALLIDO', 'SIN_CANAL'].includes(c.status) && (
            <div className="row-actions">
              <button type="button" className="btn" onClick={retry} disabled={busy}>{busy ? 'Reintentando…' : 'Reintentar'}</button>
              <span className="muted small">Se vuelve a comprobar la autorización de contacto antes de enviar.</span>
            </div>
          )}
        </div>
      )}
    </Drawer>
  );
}

function SendModal({ preselect, onClose, onSent }) {
  const [key] = useState(() => (globalThis.crypto?.randomUUID?.() ?? `m-${Date.now()}-${Math.random().toString(36).slice(2)}`));
  const [search, setSearch] = useState('');
  const [results, setResults] = useState(null);
  const [appt, setAppt] = useState(null);
  const [channel, setChannel] = useState('WHATSAPP');
  const [templates, setTemplates] = useState([]);
  const [templateCode, setTemplateCode] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => { api('/staff/communications/templates').then((r) => setTemplates(r.items)).catch((e) => setError(errorText(e))); }, []);
  useEffect(() => {
    if (preselect) api(`/staff/appointments/${preselect}`).then((a) => setAppt({ id: a.id, code: a.code, patientName: a.patientName, startAt: a.startAt })).catch(() => {});
  }, [preselect]);

  const options = useMemo(() => templates.filter((t) => t.channel === channel && t.active), [templates, channel]);
  useEffect(() => { setTemplateCode(options[0]?.code ?? ''); }, [options]);
  const chosen = options.find((t) => t.code === templateCode);

  async function find(e) {
    e.preventDefault();
    setError('');
    try {
      setResults((await api('/staff/appointments', { params: { q: search, pageSize: 8, sort: 'created' } })).items);
    } catch (err) {
      setError(errorText(err));
    }
  }

  async function submit() {
    setBusy(true);
    setError('');
    try {
      await api('/staff/communications', { method: 'POST', body: { appointmentId: appt.id, channel, templateCode }, headers: { 'Idempotency-Key': key } });
      onSent(`Mensaje en cola para ${appt.code}. Se enviará en unos segundos; el estado real aparecerá en el historial.`);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title="Nuevo mensaje" onClose={onClose}
      footer={(
        <>
          <button type="button" className="btn btn-ghost" onClick={onClose}>Cancelar</button>
          <button type="button" className="btn" onClick={submit} disabled={busy || !appt || !templateCode}>{busy ? 'Enviando…' : 'Enviar'}</button>
        </>
      )}>
      <Alert kind="info">
        Solo se envía a pacientes que autorizaron el contacto y por canales con credenciales. El mensaje usa una plantilla aprobada y no incluye datos clínicos.
      </Alert>
      <Alert>{error}</Alert>
      {!appt ? (
        <>
          <form className="filters" onSubmit={find}>
            <input type="search" placeholder="Código de la solicitud, nombre o documento" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Buscar solicitud" autoFocus />
            <button className="btn btn-sm" disabled={search.trim().length < 3}>Buscar</button>
          </form>
          {results && (results.length === 0 ? <p className="muted">Sin resultados.</p> : (
            <ul className="pick-list">
              {results.map((r) => (
                <li key={r.id}>
                  <button type="button" className="btn btn-ghost btn-block" onClick={() => setAppt({ id: r.id, code: r.code, patientName: r.patientName, startAt: r.startAt })}>
                    <strong className="mono">{r.code}</strong> · {r.patientName} · {fmtDate(r.startAt)} {fmtTime(r.startAt)}
                  </button>
                </li>
              ))}
            </ul>
          ))}
        </>
      ) : (
        <>
          <p>
            Solicitud <strong className="mono">{appt.code}</strong> · {appt.patientName} · {fmtDate(appt.startAt)} {fmtTime(appt.startAt)}{' '}
            <button type="button" className="btn-link" onClick={() => { setAppt(null); setResults(null); }}>Cambiar</button>
          </p>
          <Field label="Canal" htmlFor="sm-ch">
            <select id="sm-ch" value={channel} onChange={(e) => setChannel(e.target.value)}>
              {Object.entries(CHANNEL_NAME).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </Field>
          <Field label="Plantilla" htmlFor="sm-tp">
            <select id="sm-tp" value={templateCode} onChange={(e) => setTemplateCode(e.target.value)}>
              {options.map((t) => <option key={t.code} value={t.code}>{NOTIFICATION_LABEL[t.code] || t.code}</option>)}
            </select>
          </Field>
          {chosen && <pre className="message-text small" role="note" aria-label="Texto de la plantilla">{chosen.subject ? `Asunto: ${chosen.subject}\n\n` : ''}{chosen.body}</pre>}
          {channel === 'WHATSAPP' && chosen && !chosen.providerApproved && (
            <Alert kind="warning">Esta plantilla de WhatsApp todavía no está aprobada por Meta: el mensaje quedará como fallido hasta que se registre la aprobación.</Alert>
          )}
        </>
      )}
    </Modal>
  );
}

// ---------------------------------------------------------------- plantillas

function Templates({ canManage }) {
  const [data, setData] = useState(null);
  const [editing, setEditing] = useState(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const load = useCallback(() => api('/staff/communications/templates').then(setData).catch((e) => setError(errorText(e))), []);
  useEffect(() => { load(); }, [load]);

  return (
    <div>
      <p className="muted">
        Cada evento tiene un texto por canal. Los de WhatsApp solo se envían cuando Meta aprobó la plantilla y aquí se registra su nombre.
        Si cambia el texto de una plantilla de WhatsApp, la aprobación se pierde y hay que solicitarla de nuevo.
      </p>
      <Alert kind="success">{notice}</Alert>
      <Alert>{error}</Alert>
      {!data ? <Spinner /> : (
        <div className="table-wrap">
          <table className="table responsive">
            <thead><tr><th>Mensaje</th><th>Canal</th><th>Texto</th><th>Versión</th><th>Estado</th>{canManage && <th />}</tr></thead>
            <tbody>
              {data.items.map((t) => (
                <tr key={t.id} className={t.active ? '' : 'inactive'}>
                  <td data-label="Mensaje">{NOTIFICATION_LABEL[t.code] || t.code}</td>
                  <td data-label="Canal">{CHANNEL_NAME[t.channel]}</td>
                  <td data-label="Texto" className="template-text">{t.subject && <strong>{t.subject}<br /></strong>}{t.body}</td>
                  <td data-label="Versión">v{t.version}</td>
                  <td data-label="Estado">
                    {t.active ? <span className="badge badge-green">Activa</span> : <span className="badge badge-gray">Desactivada</span>}
                    {t.channel === 'WHATSAPP' && (
                      <div className="small">{t.providerApproved ? <span className="badge badge-teal">Aprobada por Meta: {t.providerTemplateName}</span> : <span className="badge badge-orange">Sin aprobar</span>}</div>
                    )}
                  </td>
                  {canManage && <td data-label=""><button type="button" className="btn btn-ghost btn-sm" onClick={() => setEditing(t)}>Editar</button></td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {editing && <TemplateModal t={editing} allowed={data.allowedVariables} onClose={() => setEditing(null)}
        onSaved={() => { setEditing(null); setNotice('Plantilla guardada.'); load(); }} />}
    </div>
  );
}

function TemplateModal({ t, allowed, onClose, onSaved }) {
  const [form, setForm] = useState({ subject: t.subject ?? '', body: t.body, active: t.active, providerTemplateName: t.providerTemplateName ?? '', providerApproved: t.providerApproved });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }));
  const textChanged = form.body.trim() !== t.body || (form.subject || '') !== (t.subject ?? '');
  const wa = t.channel === 'WHATSAPP';

  async function save() {
    setBusy(true);
    setError('');
    const body = { active: form.active };
    if (form.body.trim() !== t.body) body.body = form.body.trim();
    if (t.channel === 'EMAIL' && form.subject !== (t.subject ?? '')) body.subject = form.subject;
    if (wa) {
      if (form.providerTemplateName !== (t.providerTemplateName ?? '')) body.providerTemplateName = form.providerTemplateName || null;
      if (!textChanged && form.providerApproved !== t.providerApproved) body.providerApproved = form.providerApproved;
    }
    try {
      await api(`/staff/communications/templates/${t.id}`, { method: 'PATCH', body });
      onSaved();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title={`${NOTIFICATION_LABEL[t.code] || t.code} · ${CHANNEL_NAME[t.channel]}`} onClose={onClose}
      footer={(<><button type="button" className="btn btn-ghost" onClick={onClose}>Cancelar</button><button type="button" className="btn" onClick={save} disabled={busy}>{busy ? 'Guardando…' : 'Guardar'}</button></>)}>
      <Alert>{error}</Alert>
      {t.channel === 'EMAIL' && <Field label="Asunto" htmlFor="tp-s" required><input id="tp-s" maxLength={200} value={form.subject} onChange={set('subject')} /></Field>}
      <Field label="Texto" htmlFor="tp-b" required hint={`Variables permitidas: ${allowed.map((v) => `{{${v}}}`).join(' ')}. Sin datos clínicos ni nombres.`}>
        <textarea id="tp-b" rows={5} maxLength={1000} value={form.body} onChange={set('body')} aria-describedby="tp-b-hint" />
      </Field>
      <label className="check"><input type="checkbox" checked={form.active} onChange={set('active')} /> Plantilla activa</label>
      {wa && (
        <>
          <Field label="Nombre de la plantilla aprobada por Meta" htmlFor="tp-n" hint="Tal como aparece en el administrador de WhatsApp (minúsculas, números y guion bajo).">
            <input id="tp-n" value={form.providerTemplateName} onChange={set('providerTemplateName')} aria-describedby="tp-n-hint" />
          </Field>
          <label className="check">
            <input type="checkbox" checked={form.providerApproved && !textChanged} disabled={textChanged || !form.providerTemplateName} onChange={set('providerApproved')} /> Meta aprobó esta plantilla
          </label>
          {textChanged && <Alert kind="warning">Cambió el texto: la plantilla quedará <strong>sin aprobar</strong> hasta que Meta apruebe el nuevo texto. Guarde y registre la aprobación después.</Alert>}
        </>
      )}
    </Modal>
  );
}

// ---------------------------------------------------------------- ajustes

function Settings({ canManage }) {
  const [data, setData] = useState(null);
  const [form, setForm] = useState(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => api('/staff/communications/settings').then((r) => {
    setData(r);
    setForm({ hours: r.settings.reminder_hours.join(', '), channels: r.settings.auto_channels, start: r.settings.quiet_hours.start, end: r.settings.quiet_hours.end });
  }).catch((e) => setError(errorText(e))), []);
  useEffect(() => { load(); }, [load]);

  async function save(e) {
    e.preventDefault();
    setBusy(true);
    setError('');
    setNotice('');
    const hours = form.hours.split(/[,\s]+/).filter(Boolean).map(Number);
    try {
      await api('/staff/communications/settings', { method: 'PUT', body: { reminder_hours: hours, auto_channels: form.channels, quiet_hours: { start: form.start, end: form.end } } });
      setNotice('Ajustes guardados.');
      await load();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  if (!data || !form) return error ? <Alert>{error}</Alert> : <Spinner />;
  const toggle = (c) => setForm((f) => ({ ...f, channels: f.channels.includes(c) ? f.channels.filter((x) => x !== c) : [...f.channels, c] }));

  return (
    <div className="panel-grid">
      <section className="panel">
        <h2>Canales</h2>
        <ul className="notif-list">
          {Object.entries(data.channels).map(([c, s]) => (
            <li key={c}>
              <span>{CHANNEL_NAME[c]}</span>
              <span className={`badge badge-${s.credentials ? 'blue' : 'gray'}`}>{s.credentials ? 'Credenciales cargadas' : 'Sin credenciales'}</span>
            </li>
          ))}
        </ul>
        <p className="muted small">
          «Credenciales cargadas» no significa que la conexión con el proveedor esté probada: ver <code>docs/INTEGRACIONES.md</code>. Sin credenciales
          los mensajes quedan registrados como «sin canal» y no se envía nada.
        </p>
        <p className="muted small">
          Cola: hasta {data.queue.maxAttempts} intentos, con espera creciente desde {data.queue.retryBaseSeconds} s.{' '}
          {data.queue.workerInProcess ? 'El procesador corre dentro de la API.' : 'El procesador debe estar en ejecución (npm run worker).'}
        </p>
      </section>

      <form className="panel" onSubmit={save}>
        <h2>Notificaciones automáticas</h2>
        <Alert kind="success">{notice}</Alert>
        <Alert>{error}</Alert>
        <fieldset className="plain" disabled={!canManage}>
          <legend>Canales de las notificaciones automáticas</legend>
          {Object.entries(CHANNEL_NAME).map(([c, label]) => (
            <label className="check" key={c}><input type="checkbox" checked={form.channels.includes(c)} onChange={() => toggle(c)} /> {label}</label>
          ))}
        </fieldset>
        <Field label="Recordatorios: horas antes de la cita" htmlFor="st-h" hint="Hasta 4 valores entre 1 y 168, separados por coma. Ejemplo: 24, 2.">
          <input id="st-h" value={form.hours} onChange={(e) => setForm((f) => ({ ...f, hours: e.target.value }))} disabled={!canManage} aria-describedby="st-h-hint" />
        </Field>
        <div className="form-grid">
          <Field label="Sin recordatorios desde" htmlFor="st-s"><input id="st-s" type="time" value={form.start} onChange={(e) => setForm((f) => ({ ...f, start: e.target.value }))} disabled={!canManage} /></Field>
          <Field label="hasta" htmlFor="st-e"><input id="st-e" type="time" value={form.end} onChange={(e) => setForm((f) => ({ ...f, end: e.target.value }))} disabled={!canManage} /></Field>
        </div>
        <p className="muted small">Hora de Colombia. Los recordatorios que caen en este rango se envían al terminar.</p>
        {canManage ? <button className="btn" disabled={busy}>{busy ? 'Guardando…' : 'Guardar ajustes'}</button> : <p className="muted small">Solo quien administra las comunicaciones puede cambiar estos ajustes.</p>}
      </form>

      <WhatsappContactSettings saved={data.settings.whatsapp_contact} canManage={canManage}
        onSaved={(next) => setData((d) => ({ ...d, settings: { ...d.settings, whatsapp_contact: next } }))} />
    </div>
  );
}
