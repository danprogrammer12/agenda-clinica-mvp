import { useCallback, useEffect, useState } from 'react';
import { Link, useLocation, useParams } from 'react-router-dom';
import { api, errorText } from '../api.js';
import {
  ACTION_LABEL, addDays, fmtClock, fmtDate, fmtDateTime, fmtPlainDate, fmtTime, isoDate, NOTIFICATION_LABEL,
  NOTIFICATION_STATUS, STATUS, CHANNEL_NAME,
} from '../format.js';
import { Alert, Field, Modal, Spinner, StatusBadge } from '../ui.jsx';
import { useAuth } from './StaffApp.jsx';
import PayerPanel from './PayerPanel.jsx';
import { professionalsFor, useCatalog } from './useCatalog.js';
import VerbalConsentModal from './VerbalConsentModal.jsx';

// Nivel de verificación de la solicitud (migración 005). Verificar un teléfono no prueba la identidad del titular.
const VERIFICATION = {
  PERSONAL: 'Registrada por el personal',
  OTP_TITULAR: 'Código verificado en el teléfono del paciente',
  OTP_OTRO_TELEFONO: 'Código verificado en otro teléfono',
  WHATSAPP_TITULAR: 'Escribió desde su WhatsApp (teléfono del paciente)',
  WHATSAPP_OTRO_TELEFONO: 'Escribió desde un WhatsApp distinto del registrado',
  SIN_VERIFICAR: 'Sin verificar',
};
const CHANNEL_LABEL = { PORTAL: 'Portal del paciente', ADMISIONES: 'Registrada por el personal', WHATSAPP: 'WhatsApp (reservada por el paciente)' };
const PHONE_CHECK = { WHATSAPP: 'confirmado por WhatsApp (no prueba identidad)', OTP_WHATSAPP: 'confirmado por código (WhatsApp)', OTP_SMS: 'confirmado por código (SMS)', PERSONAL: 'confirmado por el personal' };

const BASE = '/admisiones';

/**
 * Detalle de una solicitud con sus acciones. Se usa como página (/solicitudes/:id) y también
 * dentro del panel lateral del calendario (`embedded`), con la misma lógica.
 */
// Por qué no se ofrece el aviso manual (lo decide el servidor; aquí solo se explica).
const NOTICE_BLOCKED = {
  SIN_AUTORIZACION: ['warning', 'No hay una autorización de contacto aplicable. Confírmela con el paciente (por ejemplo por llamada) y regístrela antes de avisarle por WhatsApp.'],
  TELEFONO_DISTINTO: ['warning', 'El teléfono de esta solicitud es distinto del registrado del paciente, y la autorización consta para el registrado. Confirme con el paciente qué número autoriza.'],
  SIN_TELEFONO: ['info', 'El teléfono de la solicitud no tiene un formato válido para WhatsApp. Avise al paciente por otro medio y deje una observación.'],
};
// Qué se sabe del teléfono de la solicitud (lo calcula el servidor comparando números en formato internacional).
const PHONE_STATUS = {
  VERIFICADO_DEL_PACIENTE: ['green', 'Teléfono verificado del paciente', 'Es el teléfono registrado del paciente y su titularidad está verificada (código o confirmación del personal).'],
  DECLARADO_SIN_VERIFICAR: ['orange', 'Teléfono declarado en la solicitud, sin verificar', 'Lo escribió quien hizo la solicitud y no se ha verificado que sea del paciente. La autorización de contacto no demuestra la titularidad del teléfono: por eso el aviso automático se omite.'],
  DISTINTO_DEL_VERIFICADO: ['red', 'Teléfono distinto del verificado del paciente', 'El paciente tiene otro teléfono verificado. Antes de avisar a este número, confirme con el paciente (por su teléfono verificado) que es suyo.'],
};
const AUTO_STATE = {
  ENVIADO: 'aceptado por el proveedor (todavía sin confirmación de entrega)',
  ENTREGADO: 'entregado, según el proveedor',
};

/**
 * Aviso del cambio de horario cuando el sistema no lo envía solo. Abre el WhatsApp de la Clínica con el mensaje escrito y permite dejar
 * una CONSTANCIA MANUAL: es una anotación del funcionario (usuario, fecha y hora), no una confirmación de entrega. Abrir WhatsApp no cambia
 * la cita. Si ya hay un aviso automático enviado para este cambio, no se ofrece el manual (evita duplicados); si falló, sigue disponible.
 */
function RescheduleNotice({ a, busy, onRegister }) {
  const n = a.manualNotice;
  if (!n || ['SIN_REPROGRAMACION', 'ESTADO'].includes(n.reason)) return null;
  const since = new Date(n.rescheduledAt).getTime() - 1000;
  const automatic = a.notifications.filter((x) => x.eventType === 'CITA_REPROGRAMADA' && new Date(x.createdAt).getTime() >= since);
  const sent = automatic.find((x) => AUTO_STATE[x.status]);
  const failed = automatic.some((x) => x.status === 'FALLIDO');
  const text = `Hola, le escribimos de la Clínica Salud Divina de la Costa. El horario de su solicitud ${a.code} cambió: ahora es el ${fmtDate(a.startAt)} a las ${fmtTime(a.startAt)} en ${a.siteName}. La Clínica confirmará el nuevo horario si hace falta. Si no le sirve, responda a este mensaje.`;

  let body;
  if (n.done) {
    body = (
      <p className="muted">
        Constancia manual registrada por <strong>{n.done.by ?? 'un funcionario'}</strong> el {fmtDateTime(n.done.at)}. Es una anotación de
        quien avisó: no confirma que el mensaje se haya entregado.
      </p>
    );
  } else if (sent) {
    body = (
      <p>
        El aviso automático por {CHANNEL_NAME[sent.channel] ?? sent.channel} figura como <strong>{AUTO_STATE[sent.status]}</strong>. No hace
        falta avisar a mano.
      </p>
    );
  } else if (NOTICE_BLOCKED[n.reason]) {
    body = <Alert kind={NOTICE_BLOCKED[n.reason][0]}>{NOTICE_BLOCKED[n.reason][1]}</Alert>;
  } else {
    body = (
      <>
        <p>
          El aviso automático solo sale si hay un canal de envío configurado y una autorización registrada.{' '}
          {failed ? 'El último intento automático falló: ' : 'Mientras tanto, '}avise al paciente desde el WhatsApp de la Clínica. El mensaje queda escrito y
          usted lo revisa antes de enviarlo. {n.authorization === 'DECLARADA_EN_SOLICITUD' && 'Autorización: la marcó el paciente en esta solicitud.'}
        </p>
        {n.whatsappDigits ? (
          <div className="row-actions">
            <a className="btn" href={`https://wa.me/${n.whatsappDigits}?text=${encodeURIComponent(text)}`} target="_blank" rel="noopener noreferrer">
              Avisar por WhatsApp
            </a>
            <button type="button" className="btn btn-ghost" disabled={busy} onClick={onRegister}>
              Registrar constancia de aviso manual
            </button>
          </div>
        ) : (
          <Alert kind="info">Su rol no puede ver el teléfono del paciente: pida a Admisiones que le avise.</Alert>
        )}
        <p className="muted small">
          Abrir WhatsApp no cambia el estado de la cita ni queda registrado. La constancia es una anotación suya en el historial (con su usuario,
          fecha y hora): no envía el mensaje ni confirma que se haya entregado.
        </p>
        <details className="notice-preview">
          <summary>Ver el mensaje</summary>
          <p className="message-text small">{text}</p>
        </details>
      </>
    );
  }
  const phone = PHONE_STATUS[n.phoneStatus];
  return (
    <section className="panel reschedule-notice" aria-labelledby="rn-title">
      <h2 id="rn-title">Avisar al paciente del cambio de horario</h2>
      {phone && (
        <p className="phone-status">
          <span className={`badge badge-${phone[0]}`}>{phone[1]}</span>
          <span className="muted small">{phone[2]}</span>
        </p>
      )}
      {body}
    </section>
  );
}

export default function RequestDetail({ id: idProp, embedded = false, onChanged }) {
  const params = useParams();
  const id = idProp ?? params.id;
  const location = useLocation();
  const { can } = useAuth();
  const [a, setA] = useState(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState((!embedded && location.state?.notice) || '');
  const [modal, setModal] = useState(null);
  const [busy, setBusy] = useState(false);

  // Recargar no desmonta el contenido (el enlace recién generado debe seguir visible).
  const load = useCallback(() => {
    api(`/staff/appointments/${id}`).then(setA).catch((e) => setError(errorText(e)));
  }, [id]);
  useEffect(() => {
    setA(null);
    setError('');
    load();
  }, [load]);

  async function run(path, body, okMsg) {
    setBusy(true);
    setError('');
    try {
      const updated = await api(`/staff/appointments/${id}/${path}`, { method: 'POST', body });
      setA(updated);
      setModal(null);
      setNotice(okMsg);
      onChanged?.(updated);
    } catch (e) {
      setError(errorText(e));
      // Conflicto: la solicitud pudo cambiar mientras tanto (p. ej., el paciente la canceló o el horario se ocupó).
      // Se recarga para mostrar su estado real. Los errores de validación dejan el diálogo abierto con lo escrito.
      if (e.status === 409) {
        setModal(null);
        load();
      }
    } finally {
      setBusy(false);
    }
  }

  async function copyData() {
    const text = [
      `Solicitud: ${a.code}`,
      `Paciente: ${a.patientName}`,
      `Documento: ${a.documentType} ${a.documentNumber}`,
      `Teléfono: ${a.contactPhone || a.phone}`,
      (a.contactEmail || a.email) ? `Correo: ${a.contactEmail || a.email}` : null,
      `Servicio: ${a.specialtyName}`,
      `Profesional: ${a.professionalName}`,
      `Sede: ${a.siteName}`,
      `Fecha: ${fmtDate(a.startAt)}  Hora: ${fmtTime(a.startAt)}`,
    ].filter(Boolean).join('\n');
    try {
      await navigator.clipboard.writeText(text);
      setNotice('Datos copiados al portapapeles.');
    } catch {
      setError('No se pudo copiar al portapapeles.');
    }
  }

  if (!a) return error ? <Alert>{error}</Alert> : <Spinner />;

  // Atender solo aplica a citas que ya ocurrieron (el backend también lo exige).
  const has = (action) => a.allowedActions.includes(action) && (!['ATENDER', 'MARCAR_NO_ASISTIO'].includes(action) || new Date(a.startAt) <= new Date());
  const manage = can('appointments:update');
  const canNotice = can('communications:manual_notice');
  const registered = a.status === 'REGISTRADA_EN_SALUDSYSTEM12';
  const unconfirmed = ['PENDIENTE', 'EN_GESTION', 'INFO_SOLICITADA'].includes(a.status);

  return (
    <div className="detail">
      {!embedded && <Link to={`${BASE}/solicitudes`} className="back">← Solicitudes y citas</Link>}
      <div className="page-head">
        <div>
          <h1 className="mono">{a.code}</h1>
          <p className="muted">Recibida {fmtDateTime(a.createdAt)} · Canal: {CHANNEL_LABEL[a.channel] ?? a.channel}</p>
        </div>
        <StatusBadge status={a.status} />
      </div>

      <Alert kind="success">{notice}</Alert>
      <Alert>{error}</Alert>
      {canNotice && <RescheduleNotice a={a} busy={busy} onRegister={() => run('manual-notice', {}, 'Constancia de aviso manual registrada en el historial.')} />}
      {unconfirmed && (
        <Alert kind="warning">
          Esta solicitud <strong>no es una cita confirmada</strong>. El horario elegido es una preferencia del paciente: no queda
          reservado hasta que se confirme, y al confirmar se verifica que siga disponible.
        </Alert>
      )}
      {a.verification === 'SIN_VERIFICAR' && (
        <Alert kind="warning">
          Solicitud <strong>sin verificar</strong>: quien la envió no comprobó el teléfono con un código. No cuenta en el cupo del
          paciente y no hay autorización de tratamiento de datos registrada a su nombre. Antes de gestionarla, comuníquese con el
          paciente al teléfono registrado.
          {can('consents:manage') && (
            <> Si el paciente autoriza, <button type="button" className="btn-link" onClick={() => setModal('consent')}>registre la autorización verbal</button>.</>
          )}
        </Alert>
      )}
      {a.verification === 'OTP_OTRO_TELEFONO' && (
        <Alert kind="warning">
          Se verificó con código un teléfono <strong>distinto del registrado</strong> para este paciente. Verificar un teléfono no
          prueba la identidad: confirme con el paciente, al teléfono registrado, antes de gestionarla.
        </Alert>
      )}
      {a.slotStatus?.takenBy && (
        <Alert kind="error">
          El horario solicitado ya está ocupado por la cita confirmada <strong className="mono">{a.slotStatus.takenBy}</strong>.
          No se puede confirmar en ese horario: reprograme a otra alternativa o rechace la solicitud.
        </Alert>
      )}
      {a.slotStatus?.competing?.length > 0 && !a.slotStatus.takenBy && (
        <Alert kind="warning">
          Otras solicitudes piden este mismo horario:{' '}
          {a.slotStatus.competing.map((c, i) => (
            <span key={c.id}>{i > 0 && ', '}<Link to={`${BASE}/solicitudes/${c.id}`} className="mono">{c.code}</Link></span>
          ))}. Solo una podrá confirmarse.
        </Alert>
      )}
      {a.possibleDuplicates.length > 0 && (
        <Alert kind="warning">
          Posible duplicado: el paciente tiene otra solicitud activa de este servicio:{' '}
          {a.possibleDuplicates.map((d, i) => (
            <span key={d.id}>{i > 0 && ', '}<Link to={`${BASE}/solicitudes/${d.id}`}>{d.code}</Link> ({fmtDate(d.startAt)} {fmtTime(d.startAt)})</span>
          ))}.
        </Alert>
      )}

      {a.allowedActions.length > 0 && (
        <div className="action-bar">
          {has('CONFIRMAR') && <button type="button" className="btn btn-success" onClick={() => setModal('confirm')}>{a.status === 'REPROGRAMADA' ? 'Reconfirmar cita' : 'Aprobar y confirmar'}</button>}
          {has('ATENDER') && <button type="button" className="btn btn-success" onClick={() => setModal('attend')}>Marcar atendida</button>}
          {has('MARCAR_NO_ASISTIO') && <button type="button" className="btn btn-ghost" onClick={() => setModal('noshow')}>No asistió</button>}
          {has('TOMAR') && <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => run('take', {}, 'Solicitud tomada: usted quedó como responsable.')}>Tomar para revisión</button>}
          {has('REPROGRAMAR') && <button type="button" className="btn btn-ghost" onClick={() => setModal('reschedule')}>Reprogramar</button>}
          {has('SOLICITAR_INFO') && <button type="button" className="btn btn-ghost" onClick={() => setModal('info')}>Solicitar información</button>}
          {has('REGISTRAR_SALUDSYSTEM12') && <button type="button" className="btn btn-ghost" onClick={() => setModal('register')}>Registrar en SaludSystem12</button>}
          <span className="spacer" />
          {has('RECHAZAR') && <button type="button" className="btn btn-danger-ghost" onClick={() => setModal('reject')}>Rechazar</button>}
          {has('CANCELAR') && <button type="button" className="btn btn-danger-ghost" onClick={() => setModal('cancel')}>Cancelar</button>}
        </div>
      )}

      <div className={`detail-grid ${embedded ? 'single' : ''}`}>
        <section className="panel">
          <h2>{unconfirmed ? 'Solicitud' : 'Cita'}</h2>
          <dl className="summary">
            <dt>Servicio</dt><dd>{a.specialtyName}</dd>
            <dt>Sede</dt><dd>{a.siteName}</dd>
            <dt>Profesional</dt><dd>{a.professionalName}</dd>
            <dt>{unconfirmed ? 'Fecha solicitada' : 'Fecha'}</dt><dd>{fmtDate(a.startAt)}</dd>
            <dt>{unconfirmed ? 'Horario solicitado' : 'Hora'}</dt><dd>{fmtTime(a.startAt)} – {fmtTime(a.endAt)}</dd>
            {a.reason && <><dt>Motivo</dt><dd>{a.reason}</dd></>}
            <dt>Responsable</dt><dd>{a.assignedUsername || <span className="muted">Sin asignar</span>}</dd>
            {a.saludsystemRegAt && <><dt>SaludSystem12</dt><dd>Registrada {fmtDateTime(a.saludsystemRegAt)}{a.saludsystemRef && <> · Nº <span className="mono">{a.saludsystemRef}</span></>}</dd></>}
            {a.cancelReason && <><dt>{a.status === 'RECHAZADA' ? 'Motivo del rechazo' : 'Motivo de cancelación'}</dt><dd>{a.cancelReason}</dd></>}
          </dl>
        </section>

        <PayerPanel appt={a} canEdit={manage} onSaved={() => { setNotice('EPS guardada.'); load(); }} />

        <section className="panel">
          <div className="panel-head">
            <h2>Paciente</h2>
            <div className="row-actions">
              {can('patients:read') && <Link className="btn btn-ghost btn-sm" to={`${BASE}/pacientes?id=${a.patientId}`}>Ver paciente</Link>}
              <button type="button" className="btn btn-ghost btn-sm" onClick={copyData} title="Copia los datos para digitarlos en SaludSystem12">Copiar datos</button>
            </div>
          </div>
          <dl className="summary">
            <dt>Nombre</dt><dd>{a.patientName}</dd>
            <dt>Documento</dt><dd>{a.documentType} {a.documentNumber}</dd>
            <dt>Teléfono</dt><dd>{a.phone}{a.phone && <small className="muted"> · {PHONE_CHECK[a.phoneVerificationMethod] ?? 'sin confirmar'}</small>}</dd>
            <dt>Verificación de la solicitud</dt><dd>{VERIFICATION[a.verification] ?? '—'}</dd>
            <dt>Correo</dt><dd>{a.email || '—'}</dd>
          </dl>
          {a.contactDiffers && (
            <Alert kind="warning">
              En esta solicitud se digitaron datos distintos a los del registro del paciente:{' '}
              <strong>{a.contactName}</strong> · {a.contactPhone}{a.contactEmail ? ` · ${a.contactEmail}` : ''}. Verifique con el
              paciente antes de actualizar su registro.
            </Alert>
          )}
        </section>

        {manage && (
          <section className="panel span-2">
            <h2>Observaciones administrativas</h2>
            <NoteForm busy={busy} onSubmit={(note) => run('notes', { note }, 'Observación registrada.')} />
          </section>
        )}

        <section className="panel span-2">
          <h2>Historial de cambios</h2>
          <ol className="timeline">
            {a.history.map((h) => (
              <li key={h.id} style={{ '--dot': STATUS[h.toStatus]?.color }}>
                <div className="tl-head">
                  <strong>{ACTION_LABEL[h.action] || h.action}</strong>
                  <time>{fmtDateTime(h.createdAt)}</time>
                </div>
                <div className="tl-body">
                  <span>{h.username ? <>Por <strong>{h.userFullName}</strong> ({h.username})</> : 'Por el paciente (portal)'}</span>
                  {h.action !== 'OBSERVACION' && (
                    <span>
                      {h.fromStatus && <><StatusBadge status={h.fromStatus} short /> → </>}
                      <StatusBadge status={h.toStatus} short />
                    </span>
                  )}
                  {h.previousStartAt && (
                    <span>De {fmtDate(h.previousStartAt)} {fmtTime(h.previousStartAt)} a {fmtDate(h.newStartAt)} {fmtTime(h.newStartAt)}</span>
                  )}
                  {h.note && <span className="tl-note">{h.note}</span>}
                </div>
              </li>
            ))}
          </ol>
        </section>

        <PatientLinkPanel appt={a} canManage={manage} initialPath={!embedded ? location.state?.managePath : null} onChanged={load} />

        <section className="panel span-2">
          <div className="panel-head">
            <h2>Notificaciones al paciente</h2>
            {can('communications:read') && (
              <div className="row-actions">
                <Link className="btn btn-ghost btn-sm" to={`${BASE}/comunicaciones?appointmentId=${a.id}`}>Ver en el centro</Link>
                {can('communications:send') && <Link className="btn btn-ghost btn-sm" to={`${BASE}/comunicaciones?appointmentId=${a.id}&nuevo=${a.id}`}>Enviar mensaje</Link>}
              </div>
            )}
          </div>
          {!a.notificationChannel.configured && (
            <p className="muted small">No hay un canal de notificaciones configurado: estos eventos quedaron registrados, pero no se envió ningún mensaje.</p>
          )}
          {a.notifications.length === 0 ? <p className="empty">Sin eventos.</p> : (
            <ul className="notif-list">
              {a.notifications.map((n) => (
                <li key={n.id}>
                  <span>{NOTIFICATION_LABEL[n.eventType] || n.eventType} · {CHANNEL_NAME[n.channel] || n.channel}</span>
                  <span className={`badge ${n.status === 'FALLIDO' ? 'badge-red' : n.status === 'ENTREGADO' ? 'badge-green' : 'badge-gray'}`}>{NOTIFICATION_STATUS[n.status] || n.status}</span>
                  {n.error && <span className="muted small">{n.error}{n.attempts > 1 ? ` (intento ${n.attempts})` : ''}</span>}
                  <time>{fmtDateTime(n.createdAt)}</time>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      {modal === 'confirm' && <NoteModal title="Aprobar y confirmar la cita" label="Nota (opcional)" placeholder="Ej.: Confirmada con el paciente por llamada"
        intro={`${a.specialtyName} · ${fmtDate(a.startAt)} ${fmtTime(a.startAt)} · ${a.professionalName} · ${a.siteName}`}
        confirmText="Confirmar cita" success busy={busy} error={error} onClose={() => setModal(null)}
        check={can('consents:manage') && can('patients:update') && (a.contactPhone || a.phone)
          ? `Hablé con el paciente: confirmo que su teléfono es ${a.contactPhone || a.phone} y que autoriza recibir avisos.` : null}
        onSubmit={(note, contactConfirmed) => run('confirm', { note, contactConfirmed }, 'Cita confirmada.')} />}

      {modal === 'attend' && <NoteModal title="Marcar como atendida" label="Nota (opcional)" confirmText="Marcar atendida" success
        busy={busy} error={error} onClose={() => setModal(null)} onSubmit={(note) => run('attend', { note }, 'Cita marcada como atendida.')} />}

      {modal === 'consent' && (
        <VerbalConsentModal patientId={a.patientId} appointmentId={a.id} onClose={() => setModal(null)}
          onSaved={() => { setModal(null); setNotice('Autorización verbal registrada.'); load(); }} />
      )}

      {modal === 'noshow' && <NoteModal title="Registrar inasistencia" label="Nota (opcional)" confirmText="Registrar que no asistió"
        hint="Use esta opción solo si el paciente no se presentó. Queda en el historial con su nombre."
        busy={busy} error={error} onClose={() => setModal(null)} onSubmit={(note) => run('no-show', { note }, 'Se registró que el paciente no asistió.')} />}

      {modal === 'info' && <NoteModal title="Solicitar información al paciente" label="Mensaje para el paciente" required max={300}
        hint="El paciente verá este mensaje al consultar el estado de su solicitud. No incluya información clínica."
        confirmText="Solicitar información" busy={busy} error={error} onClose={() => setModal(null)}
        onSubmit={(message) => run('request-info', { message }, 'Se solicitó información al paciente.')} />}

      {modal === 'reject' && <NoteModal title="Rechazar la solicitud" label="Motivo del rechazo" required danger
        hint="Queda en el historial. El paciente verá la solicitud como rechazada."
        confirmText="Rechazar solicitud" busy={busy} error={error} onClose={() => setModal(null)}
        onSubmit={(reason) => run('reject', { reason }, 'Solicitud rechazada. El horario quedó libre.')} />}

      {modal === 'cancel' && <NoteModal title="Cancelar" label="Motivo de la cancelación" required danger
        warning={registered ? 'Esta cita ya está registrada en SaludSystem12: recuerde cancelarla también allí.' : null}
        confirmText="Cancelar cita" busy={busy} error={error} onClose={() => setModal(null)}
        onSubmit={(reason) => run('cancel', { reason }, 'Cancelada. El horario quedó libre.')} />}

      {modal === 'register' && <RegisterModal appt={a} busy={busy} error={error} onClose={() => setModal(null)}
        onSubmit={(body) => run('register-saludsystem12', body, 'Registro en SaludSystem12 documentado.')} />}

      {modal === 'reschedule' && <RescheduleModal appt={a} busy={busy} error={error} registered={registered} onClose={() => setModal(null)}
        onSubmit={(body) => run('reschedule', body, 'Reprogramada. Debe confirmarse nuevamente con el paciente. Avísele del cambio (sección «Avisar al paciente»).')} />}
    </div>
  );
}

function NoteForm({ busy, onSubmit }) {
  const [note, setNote] = useState('');
  return (
    <form className="inline-form" onSubmit={(e) => { e.preventDefault(); onSubmit(note.trim()); setNote(''); }}>
      <Field label="Nueva observación" htmlFor="obs" hint="Queda en el historial con su usuario y la fecha. No incluya información clínica.">
        <input id="obs" maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} aria-describedby="obs-hint" />
      </Field>
      <button className="btn btn-ghost" disabled={busy || note.trim().length < 3} style={{ marginBottom: '1.45rem' }}>Agregar</button>
    </form>
  );
}

/**
 * Enlace privado para que el paciente gestione su solicitud. La base de datos solo guarda el hash del
 * token, así que el enlace se ve únicamente al generarlo (o justo después de crear la cita).
 */
function PatientLinkPanel({ appt, canManage, initialPath, onChanged }) {
  const [path, setPath] = useState(initialPath || null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);

  const active = !['CANCELADA', 'RECHAZADA', 'ATENDIDA', 'NO_ASISTIO'].includes(appt.status) && new Date(appt.startAt) > new Date();
  const info = appt.patientLink;
  const firstName = appt.patientName.split(' ')[0];
  const message = path && [
    `Hola ${firstName}, le escribimos de la Clínica Salud Divina de la Costa.`,
    `Su solicitud ${appt.code} de ${appt.specialtyName} es para el ${fmtDate(appt.startAt)} a las ${fmtTime(appt.startAt)} con ${appt.professionalName}, en ${appt.siteName}.`,
    `Puede verla, cambiarla o cancelarla aquí: ${window.location.origin}${path}`,
    'Por seguridad le pediremos su número de documento.',
  ].join('\n');

  async function generate() {
    setBusy(true);
    setError('');
    setCopied(false);
    try {
      setPath((await api(`/staff/appointments/${appt.id}/patient-link`, { method: 'POST' })).path);
      onChanged();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(message);
      setCopied(true);
    } catch {
      setError('No se pudo copiar al portapapeles.');
    }
  }

  return (
    <section className="panel span-2">
      <div className="panel-head">
        <h2>Enlace privado del paciente</h2>
        {canManage && active && (
          <button type="button" className="btn btn-ghost btn-sm" onClick={generate} disabled={busy}>
            {busy ? 'Generando…' : info ? 'Generar enlace nuevo' : 'Generar enlace'}
          </button>
        )}
      </div>
      <p className="muted small">
        {!active ? 'La solicitud está cerrada o la fecha ya pasó: el enlace ya no aplica.'
          : info ? <>Enlace vigente generado {fmtDateTime(info.createdAt)}{info.createdBy ? ` por ${info.createdBy}` : ' al recibir la solicitud'}
            {' · '}{info.lastUsedAt ? `último uso del paciente: ${fmtDateTime(info.lastUsedAt)}` : 'el paciente aún no lo ha abierto'}.
            {!path && ' Por seguridad no se puede volver a mostrar: genere uno nuevo si necesita enviarlo (el anterior deja de funcionar).'}</>
            : 'Esta solicitud no tiene enlace vigente.'}
      </p>
      <Alert>{error}</Alert>
      {path && active && (
        <div className="link-box">
          <textarea readOnly rows={4} value={message} aria-label="Mensaje para el paciente" />
          <div className="row-actions">
            <button type="button" className="btn btn-sm" onClick={copy}>{copied ? 'Mensaje copiado' : 'Copiar mensaje'}</button>
            <span className="muted small">El envío es manual: el portal no envía mensajes.</span>
          </div>
        </div>
      )}
    </section>
  );
}

function NoteModal({ title, label, placeholder, hint, intro, required, danger, success, warning, confirmText, max, busy, error, onClose, onSubmit, check }) {
  const [checked, setChecked] = useState(false); // nunca viene marcada: la marca el funcionario
  const [note, setNote] = useState('');
  const valid = !required || note.trim().length >= 3;
  return (
    <Modal title={title} onClose={onClose} footer={<>
      <button type="button" className="btn btn-ghost" onClick={onClose}>Volver</button>
      <button type="button" className={`btn ${danger ? 'btn-danger' : success ? 'btn-success' : ''}`} disabled={busy || !valid} onClick={() => onSubmit(note.trim(), checked)}>{busy ? 'Guardando…' : confirmText}</button>
    </>}>
      <Alert>{error}</Alert>
      {warning && <Alert kind="warning">{warning}</Alert>}
      {intro && <p>{intro}</p>}
      <Field label={label} htmlFor="note" hint={hint} required={required}>
        <textarea id="note" rows={3} maxLength={max ?? (required ? 200 : 300)} placeholder={placeholder} value={note} onChange={(e) => setNote(e.target.value)} aria-describedby={hint ? 'note-hint' : undefined} />
      </Field>
      {check && (
        <div className="consent">
          <label><input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} /> <span>{check}</span></label>
        </div>
      )}
    </Modal>
  );
}

function RegisterModal({ appt, busy, error, onClose, onSubmit }) {
  const [externalRef, setExternalRef] = useState('');
  const [done, setDone] = useState(false);
  return (
    <Modal title="Registrar en SaludSystem12" onClose={onClose} footer={<>
      <button type="button" className="btn btn-ghost" onClick={onClose}>Volver</button>
      <button type="button" className="btn" disabled={busy || !done} onClick={() => onSubmit({ externalRef: externalRef.trim() })}>{busy ? 'Guardando…' : 'Marcar como registrada'}</button>
    </>}>
      <Alert>{error}</Alert>
      <Alert kind="info">
        SALUTIS <strong>no está integrado</strong> con SaludSystem12. Registre la cita directamente en SaludSystem12 y luego
        márquela aquí: quedará constancia de quién lo hizo y cuándo.
      </Alert>
      <dl className="summary compact">
        <dt>Paciente</dt><dd>{appt.patientName} · {appt.documentType} {appt.documentNumber}</dd>
        <dt>Cita</dt><dd>{appt.specialtyName} · {appt.professionalName}</dd>
        <dt>Fecha</dt><dd>{fmtDate(appt.startAt)} {fmtTime(appt.startAt)}</dd>
      </dl>
      <Field label="Número de cita en SaludSystem12 (opcional)" htmlFor="ref">
        <input id="ref" maxLength={50} value={externalRef} onChange={(e) => setExternalRef(e.target.value)} />
      </Field>
      <label className="check">
        <input type="checkbox" checked={done} onChange={(e) => setDone(e.target.checked)} />
        Confirmo que ya registré esta cita en SaludSystem12.
      </label>
    </Modal>
  );
}

function RescheduleModal({ appt, busy, error: submitError, registered, onClose, onSubmit }) {
  const { professionals, sites } = useCatalog();
  const [siteId, setSiteId] = useState(String(appt.siteId));
  const [professionalId, setProfessionalId] = useState(String(appt.professionalId));
  const [date, setDate] = useState(isoDate());
  const [slots, setSlots] = useState(null);
  const [slot, setSlot] = useState(null);
  const [note, setNote] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    setSlots(null);
    setSlot(null);
    setError('');
    api('/catalog/availability', { params: { specialtyId: appt.specialtyId, siteId, professionalId, date } })
      .then(setSlots)
      .catch((e) => { setSlots([]); setError(errorText(e)); });
  }, [siteId, professionalId, date, appt.specialtyId]);

  const options = professionalsFor(professionals, appt.specialtyId, siteId);
  const isSel = (s) => slot?.time === s.time && slot?.professionalId === s.professionalId;
  return (
    <Modal title="Reprogramar" onClose={onClose} wide footer={<>
      <button type="button" className="btn btn-ghost" onClick={onClose}>Volver</button>
      <button type="button" className="btn" disabled={busy || !slot}
        onClick={() => onSubmit({ professionalId: slot.professionalId, siteId: slot.siteId, date, time: slot.time, note: note.trim() })}>
        {busy ? 'Guardando…' : 'Reprogramar'}
      </button>
    </>}>
      <Alert>{submitError}</Alert>
      {registered && <Alert kind="warning">Esta cita ya está registrada en SaludSystem12: recuerde actualizarla también allí.</Alert>}
      <p className="muted small">Actual: {fmtDate(appt.startAt)} {fmtTime(appt.startAt)} · {appt.professionalName} · {appt.siteName}</p>
      <div className="form-grid">
        <Field label="Sede" htmlFor="rs">
          <select id="rs" value={siteId} onChange={(e) => { setSiteId(e.target.value); setProfessionalId(''); }}>
            {sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </Field>
        <Field label="Profesional" htmlFor="rp">
          <select id="rp" value={professionalId} onChange={(e) => setProfessionalId(e.target.value)}>
            <option value="">Cualquiera disponible</option>
            {options.map((p) => <option key={p.id} value={p.id}>{p.fullName}</option>)}
          </select>
        </Field>
        <Field label="Fecha" htmlFor="rd" hint={fmtPlainDate(date, { weekday: 'long', day: 'numeric', month: 'long' })}>
          <input id="rd" type="date" min={isoDate()} max={addDays(isoDate(), 365)} value={date} onChange={(e) => e.target.value && setDate(e.target.value)} />
        </Field>
      </div>
      <Alert>{error}</Alert>
      {!slots ? <Spinner /> : slots.length === 0 ? <p className="empty">No hay horarios libres ese día con esos filtros.</p> : (
        <div className={`slot-grid compact ${professionalId ? '' : 'with-prof'}`} role="radiogroup" aria-label="Horario">
          {slots.map((s) => (
            <button key={`${s.time}-${s.professionalId}`} type="button" role="radio" aria-checked={isSel(s)}
              className={`slot ${isSel(s) ? 'selected' : ''}`} onClick={() => setSlot(s)}>
              {fmtClock(s.time)}{!professionalId && <small className="slot-prof">{s.professionalName}</small>}
            </button>
          ))}
        </div>
      )}
      <Field label="Nota (opcional)" htmlFor="rn">
        <input id="rn" maxLength={300} placeholder="Ej.: El paciente solicitó otra hora" value={note} onChange={(e) => setNote(e.target.value)} />
      </Field>
    </Modal>
  );
}
