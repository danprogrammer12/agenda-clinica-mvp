import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, errorText } from '../api.js';
import { addDays, DOC_TYPES, fmtClock, fmtDateTime, fmtPlainDate, isoDate, LONG_DATE, minutesLabel } from '../format.js';
import { Alert, Field, Spinner, StatusBadge, usePageTitle, usePublicConfig } from '../ui.jsx';
import Captcha, { captchaActive } from '../Captcha.jsx';

const STEPS = ['Sus datos', 'Verificación', 'Servicio', 'Sede y profesional', 'Fecha y horario', 'Confirmación'];
const DAYS_SHOWN = 28;
const NAME_RE = /^[\p{L}][\p{L}\p{M}' .-]*$/u;

const emptyPatient = { documentType: 'CC', documentNumber: '', firstNames: '', lastNames: '', phone: '', email: '' };
// Campo con error devuelto por el servidor → paso del formulario donde se corrige.
const FIELD_STEP = { documentType: 0, documentNumber: 0, firstNames: 0, lastNames: 0, phone: 0, email: 0, verificationToken: 1, specialtyId: 2, siteId: 3, professionalId: 3, date: 4, time: 4, reason: 5 };

export default function Booking() {
  usePageTitle('Solicitar cita');
  const config = usePublicConfig();
  const [step, setStep] = useState(0);
  const [patient, setPatient] = useState(emptyPatient);
  const [services, setServices] = useState(null);
  const [serviceId, setServiceId] = useState(null);
  const [sites, setSites] = useState(null);
  const [siteId, setSiteId] = useState(null);
  const [professionals, setProfessionals] = useState([]);
  const [professionalId, setProfessionalId] = useState('');
  const [date, setDate] = useState(null);
  const [slots, setSlots] = useState(null);
  const [slot, setSlot] = useState(null);
  const [reason, setReason] = useState('');
  const [dataConsent, setDataConsent] = useState(false);
  const [contactConsent, setContactConsent] = useState(false);
  const [fieldErrors, setFieldErrors] = useState({});
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState(null);
  // Comprobante de verificación del teléfono: solo vale para el documento y teléfono con que se obtuvo.
  const [verification, setVerification] = useState(null);
  const [website, setWebsite] = useState(''); // campo trampa contra envíos automatizados
  const [captchaToken, setCaptchaToken] = useState(null);
  const [captchaReset, setCaptchaReset] = useState(0); // cada ficha sirve una vez
  const verified = verification?.key === identityKey(patient) ? verification : null;
  const headingRef = useRef(null);

  const service = services?.find((s) => s.id === serviceId);
  const site = sites?.find((s) => s.id === siteId);
  const days = useMemo(
    () => Array.from({ length: Math.min(DAYS_SHOWN, (config?.bookingWindowDays ?? DAYS_SHOWN) + 1) }, (_, i) => addDays(isoDate(), i)),
    [config],
  );

  useEffect(() => {
    api('/catalog/services', { params: { bookable: 'true' } }).then(setServices).catch((e) => { setServices([]); setError(errorText(e)); });
  }, []);

  // Sedes que prestan el servicio elegido.
  useEffect(() => {
    if (!serviceId) return;
    setSites(null);
    setSiteId(null);
    api('/catalog/sites', { params: { specialtyId: serviceId } })
      .then((rows) => { setSites(rows); if (rows.length === 1) setSiteId(rows[0].id); })
      .catch((e) => { setSites([]); setError(errorText(e)); });
  }, [serviceId]);

  // Profesionales que prestan el servicio en la sede elegida.
  useEffect(() => {
    setProfessionalId('');
    if (!serviceId || !siteId) return setProfessionals([]);
    api('/catalog/professionals', { params: { specialtyId: serviceId, siteId } }).then(setProfessionals).catch((e) => setError(errorText(e)));
  }, [serviceId, siteId]);

  function loadSlots(d = date) {
    if (!d) return;
    setSlots(null);
    setSlot(null);
    api('/catalog/availability', { params: { specialtyId: serviceId, siteId, professionalId, date: d } })
      .then(setSlots)
      .catch((e) => { setSlots([]); setError(errorText(e)); });
  }
  useEffect(() => { if (step === 4) loadSlots(); }, [date, professionalId, siteId, serviceId, step]); // eslint-disable-line react-hooks/exhaustive-deps

  // Al cambiar de paso, el foco va al título del paso (lectores de pantalla y teclado).
  useEffect(() => { headingRef.current?.focus(); }, [step, result]);

  // Sin profesional elegido se muestra cada hora una sola vez.
  const visibleSlots = useMemo(() => {
    if (!slots) return null;
    if (professionalId) return slots;
    const byTime = new Map();
    for (const s of slots) if (!byTime.has(s.time)) byTime.set(s.time, { ...s, professionalName: null });
    return [...byTime.values()];
  }, [slots, professionalId]);

  const set = (k) => (e) => setPatient((p) => ({ ...p, [k]: e.target.value }));
  const go = (n) => { setError(''); setStep(n); };

  function validatePatient() {
    const e = {};
    const p = Object.fromEntries(Object.entries(patient).map(([k, v]) => [k, v.trim()]));
    if (!/^[A-Za-z0-9]{3,20}$/.test(p.documentNumber)) e.documentNumber = 'Escriba solo letras y números, sin puntos ni espacios';
    if (p.firstNames.length < 2 || !NAME_RE.test(p.firstNames)) e.firstNames = 'Escriba sus nombres (solo letras)';
    if (p.lastNames.length < 2 || !NAME_RE.test(p.lastNames)) e.lastNames = 'Escriba sus apellidos (solo letras)';
    if (!/^\+?\d{7,15}$/.test(p.phone)) e.phone = 'Escriba solo números, por ejemplo 3001234567';
    if (p.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(p.email)) e.email = 'Revise el correo, por ejemplo nombre@correo.com';
    setFieldErrors(e);
    if (Object.keys(e).length) {
      document.getElementById({ documentNumber: 'dn', firstNames: 'fn', lastNames: 'ln', phone: 'ph', email: 'em' }[Object.keys(e)[0]])?.focus();
      return false;
    }
    setPatient(p);
    return true;
  }

  function validateConfirm() {
    const e = {};
    if (service?.requiresReason && reason.trim().length < 3) e.reason = 'Indique brevemente el motivo';
    if (!dataConsent) e.dataConsent = 'Debe autorizar el tratamiento de sus datos para enviar la solicitud';
    if (!contactConsent) e.contactConsent = 'Debe autorizar el contacto para que la Clínica pueda avisarle de cambios en su solicitud';
    setFieldErrors(e);
    return Object.keys(e).length === 0;
  }

  async function submit() {
    if (!validateConfirm()) return;
    setSending(true);
    setError('');
    try {
      const res = await api('/public/requests', {
        method: 'POST',
        body: {
          ...patient,
          specialtyId: serviceId,
          siteId,
          professionalId: professionalId ? Number(professionalId) : null,
          date,
          time: slot.time,
          reason: service?.requiresReason ? reason.trim() : undefined,
          dataConsent,
          contactConsent,
          verificationToken: verified?.token,
          website: website || undefined,
          captchaToken: captchaToken ?? undefined,
        },
      });
      setResult(res);
    } catch (e) {
      setError(errorText(e));
      if (/verifi/i.test(e.message)) {
        setVerification(null); // comprobante vencido, usado o que no corresponde: verificar de nuevo
        setStep(1);
      } else if (e.status === 409 && /horario/i.test(e.message)) {
        setStep(4);
        loadSlots();
      } else if (e.details?.length) {
        const target = Math.min(...e.details.map((d) => FIELD_STEP[d.field] ?? 5));
        setFieldErrors(Object.fromEntries(e.details.map((d) => [d.field, d.message])));
        setStep(target);
      }
    } finally {
      setSending(false);
      setCaptchaReset((k) => k + 1);
    }
  }

  if (result) return <Receipt result={result} patient={patient} contactConsent={contactConsent} headingRef={headingRef} />;

  const professionalName = professionalId ? professionals.find((p) => String(p.id) === professionalId)?.fullName : null;

  return (
    <div className="booking-page">
      <div className="booking-main">
        <header className="booking-head">
          <h1 id="booking-title">Solicitud de cita</h1>
          <p className="step-meta">Paso {step + 1} de {STEPS.length} · {STEPS[step]}</p>
        </header>
        <ol className="stepper" aria-label="Pasos de la solicitud">
          {STEPS.map((s, i) => (
            <li key={s} className={i === step ? 'current' : i < step ? 'done' : ''} aria-current={i === step ? 'step' : undefined}>
              <b>Paso {i + 1}{i < step && <span className="sr-only"> (completado)</span>}</b><span>{s}</span>
            </li>
          ))}
        </ol>
        <section className="booking" aria-labelledby="booking-title">

        <Alert>{error}</Alert>

        {step === 0 && (
          <form onSubmit={(e) => { e.preventDefault(); if (validatePatient()) go(1); }} noValidate>
            <h2 ref={headingRef} tabIndex={-1}>Identificación del paciente</h2>
            <p className="step-lead">Solo pedimos los datos necesarios para gestionar su solicitud. Los campos con * son obligatorios.</p>
            <div className="form-grid">
              <Field label="Tipo de documento" htmlFor="dt" required>
                <select id="dt" value={patient.documentType} onChange={set('documentType')}>
                  {DOC_TYPES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                </select>
              </Field>
              <Field label="Número de documento" htmlFor="dn" error={fieldErrors.documentNumber} required>
                <input id="dn" inputMode="numeric" autoComplete="off" value={patient.documentNumber} onChange={set('documentNumber')}
                  aria-invalid={Boolean(fieldErrors.documentNumber)} aria-describedby={fieldErrors.documentNumber ? 'dn-err' : undefined} />
              </Field>
              <Field label="Nombres" htmlFor="fn" error={fieldErrors.firstNames} required>
                <input id="fn" autoComplete="given-name" maxLength={60} value={patient.firstNames} onChange={set('firstNames')}
                  aria-invalid={Boolean(fieldErrors.firstNames)} aria-describedby={fieldErrors.firstNames ? 'fn-err' : undefined} />
              </Field>
              <Field label="Apellidos" htmlFor="ln" error={fieldErrors.lastNames} required>
                <input id="ln" autoComplete="family-name" maxLength={60} value={patient.lastNames} onChange={set('lastNames')}
                  aria-invalid={Boolean(fieldErrors.lastNames)} aria-describedby={fieldErrors.lastNames ? 'ln-err' : undefined} />
              </Field>
              <Field label="Teléfono de contacto" htmlFor="ph" error={fieldErrors.phone} required hint="Celular, solo números">
                <input id="ph" type="tel" inputMode="tel" autoComplete="tel" value={patient.phone} onChange={set('phone')}
                  aria-invalid={Boolean(fieldErrors.phone)} aria-describedby={fieldErrors.phone ? 'ph-err' : 'ph-hint'} />
              </Field>
              <Field label="Correo electrónico" htmlFor="em" error={fieldErrors.email} hint="Opcional">
                <input id="em" type="email" autoComplete="email" maxLength={120} value={patient.email} onChange={set('email')}
                  aria-invalid={Boolean(fieldErrors.email)} aria-describedby={fieldErrors.email ? 'em-err' : 'em-hint'} />
              </Field>
            </div>
            <div aria-hidden="true" style={{ position: 'absolute', left: '-10000px', width: 1, height: 1, overflow: 'hidden' }}>
              <label htmlFor="website">No llene este campo</label>
              <input id="website" name="website" tabIndex={-1} autoComplete="off" value={website} onChange={(e) => setWebsite(e.target.value)} />
            </div>
            <div className="wizard-nav">
              <Link to="/" className="btn btn-ghost">Cancelar</Link>
              <button className="btn" type="submit">Continuar</button>
            </div>
          </form>
        )}

        {step === 1 && (
          <VerifyPhone patient={patient} config={config} verification={verification} onVerified={setVerification}
            onBack={() => go(0)} onNext={() => go(2)} headingRef={headingRef} />
        )}

        {step === 2 && (
          <div>
            <h2 ref={headingRef} tabIndex={-1}>¿Qué servicio necesita?</h2>
            <p className="step-lead">Estos son los servicios habilitados para solicitud en línea.</p>
            {!services ? <Spinner /> : services.length === 0 ? (
              <Alert kind="info">
                Por ahora no hay servicios habilitados para solicitud en línea. Comuníquese con la Clínica por los
                datos de contacto de la <Link to="/#sedes">sede</Link>.
              </Alert>
            ) : (
              <div className="choice-grid" role="radiogroup" aria-label="Servicio">
                {services.map((s) => (
                  <button key={s.id} type="button" role="radio" aria-checked={s.id === serviceId}
                    className={`choice ${s.id === serviceId ? 'selected' : ''}`}
                    onClick={() => { setServiceId(s.id); setDate(null); setSlot(null); setError(''); }}>
                    <strong>{s.name}</strong>
                    {s.description && <small>{s.description}</small>}
                    <small>Duración aproximada: {minutesLabel(s.slotMinutes)}</small>
                  </button>
                ))}
              </div>
            )}
            <div className="wizard-nav">
              <button type="button" className="btn btn-ghost" onClick={() => go(1)}>Atrás</button>
              <button type="button" className="btn" disabled={!serviceId} onClick={() => go(3)}>Continuar</button>
            </div>
          </div>
        )}

        {step === 3 && (
          <div>
            <h2 ref={headingRef} tabIndex={-1}>Sede y profesional</h2>
            <p className="step-lead">{service?.name}. Elija la sede donde quiere ser atendido.</p>
            {!sites ? <Spinner /> : sites.length === 0 ? (
              <Alert kind="info">Este servicio aún no tiene sedes con agenda configurada. Elija otro servicio o comuníquese con la Clínica.</Alert>
            ) : (
              <>
                <h3 id="site-label">Sede</h3>
                <div className="choice-grid" role="radiogroup" aria-labelledby="site-label">
                  {sites.map((s) => (
                    <button key={s.id} type="button" role="radio" aria-checked={s.id === siteId}
                      className={`choice ${s.id === siteId ? 'selected' : ''}`}
                      onClick={() => { setSiteId(s.id); setDate(null); setSlot(null); }}>
                      <strong>{s.name}</strong>
                      {s.address && <small>{s.address}{s.city ? `, ${s.city}` : ''}</small>}
                    </button>
                  ))}
                </div>
                {siteId && (
                  <Field label="Profesional" htmlFor="prof" hint="Si no tiene preferencia, se le asigna el primero disponible en el horario que elija.">
                    <select id="prof" value={professionalId} onChange={(e) => { setProfessionalId(e.target.value); setSlot(null); }} aria-describedby="prof-hint">
                      <option value="">Sin preferencia</option>
                      {professionals.map((p) => <option key={p.id} value={p.id}>{p.fullName}</option>)}
                    </select>
                  </Field>
                )}
              </>
            )}
            <div className="wizard-nav">
              <button type="button" className="btn btn-ghost" onClick={() => go(2)}>Atrás</button>
              <button type="button" className="btn" disabled={!siteId} onClick={() => go(4)}>Continuar</button>
            </div>
          </div>
        )}

        {step === 4 && (
          <div>
            <h2 ref={headingRef} tabIndex={-1}>Fecha y horario de preferencia</h2>
            <p className="step-lead">{service?.name} · {site?.name}{professionalName ? ` · ${professionalName}` : ''}. Elija un día y una hora de preferencia: la Clínica los confirma.</p>
            <div className="day-strip" role="listbox" aria-label="Día">
              {days.map((d) => (
                <button key={d} type="button" role="option" aria-selected={d === date}
                  aria-label={fmtPlainDate(d, { weekday: 'long', day: 'numeric', month: 'long' })}
                  className={`day ${d === date ? 'selected' : ''}`} onClick={() => { setDate(d); setError(''); }}>
                  <small>{fmtPlainDate(d, { weekday: 'short' })}</small>
                  <strong>{fmtPlainDate(d, { day: 'numeric' })}</strong>
                  <small>{fmtPlainDate(d, { month: 'short' })}</small>
                </button>
              ))}
            </div>
            <div aria-live="polite">
              {!date && <p className="muted center">Seleccione un día para ver los horarios disponibles.</p>}
              {date && !visibleSlots && <Spinner label="Buscando horarios…" />}
              {date && visibleSlots?.length === 0 && (
                <Alert kind="info">No hay horarios disponibles ese día. Pruebe otro día{professionalId ? ', otro profesional' : ''} u otra sede.</Alert>
              )}
            </div>
            {visibleSlots?.length > 0 && (
              <div className="slot-grid" role="radiogroup" aria-label="Horario">
                {visibleSlots.map((s) => {
                  const selected = slot?.time === s.time && (!professionalId || slot?.professionalId === s.professionalId);
                  return (
                    <button key={`${s.time}-${s.professionalId}`} type="button" role="radio" aria-checked={selected}
                      className={`slot ${selected ? 'selected' : ''}`} onClick={() => setSlot(s)}>
                      {fmtClock(s.time)}
                    </button>
                  );
                })}
              </div>
            )}
            <div className="wizard-nav">
              <button type="button" className="btn btn-ghost" onClick={() => go(3)}>Atrás</button>
              <button type="button" className="btn" disabled={!slot} onClick={() => go(5)}>Continuar</button>
            </div>
          </div>
        )}

        {step === 5 && (
          <div>
            <h2 ref={headingRef} tabIndex={-1}>Revise y envíe su solicitud</h2>
            <dl className="summary">
              <dt>Paciente</dt><dd>{patient.firstNames} {patient.lastNames}</dd>
              <dt>Documento</dt><dd>{patient.documentType} {patient.documentNumber}</dd>
              <dt>Teléfono</dt><dd>{patient.phone} · {verified ? 'verificado con código' : 'sin verificar'}</dd>
              <dt>Correo</dt><dd>{patient.email || 'No registrado'}</dd>
              <dt>Servicio</dt><dd>{service?.name}</dd>
              <dt>Sede</dt><dd>{site?.name}</dd>
              <dt>Profesional</dt><dd>{professionalName || 'Sin preferencia'}</dd>
              <dt>Fecha solicitada</dt><dd>{fmtPlainDate(date, LONG_DATE)}</dd>
              <dt>Horario solicitado</dt><dd>{fmtClock(slot.time)}</dd>
            </dl>
            <p><button type="button" className="btn-link" onClick={() => go(0)}>Corregir mis datos</button></p>

            {service?.requiresReason && (
              <Field label="Motivo de la consulta" htmlFor="rs" error={fieldErrors.reason} required
                hint="Una frase corta, por ejemplo «control» o «primera vez». No incluya diagnósticos ni información clínica.">
                <input id="rs" maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} aria-describedby={fieldErrors.reason ? 'rs-err' : 'rs-hint'} />
              </Field>
            )}

            <div className={`consent ${fieldErrors.dataConsent ? 'has-error' : ''}`}>
              <label>
                <input type="checkbox" checked={dataConsent} onChange={(e) => setDataConsent(e.target.checked)} aria-describedby={fieldErrors.dataConsent ? 'dc-err' : undefined} />
                <span>
                  Autorizo a la Clínica Salud Divina de la Costa S.A.S. el tratamiento de mis datos personales para gestionar esta
                  solicitud de cita, conforme a la Ley 1581 de 2012 y al{' '}
                  <Link to="/privacidad" target="_blank" rel="noopener">aviso de privacidad</Link>, y acepto los{' '}
                  <Link to="/terminos" target="_blank" rel="noopener">términos y condiciones</Link>. <span className="req">*</span>
                </span>
              </label>
              {fieldErrors.dataConsent && <small className="field-error" id="dc-err" role="alert">{fieldErrors.dataConsent}</small>}
            </div>
            <div className={`consent ${fieldErrors.contactConsent ? 'has-error' : ''}`}>
              <label>
                <input type="checkbox" checked={contactConsent} onChange={(e) => setContactConsent(e.target.checked)}
                  aria-describedby={fieldErrors.contactConsent ? 'cc-err' : undefined} />
                <span>
                  Autorizo que la Clínica me contacte por el teléfono y el correo que registré (llamada, mensaje de texto, WhatsApp o
                  correo electrónico) únicamente para informarme del estado de mi solicitud y de mi cita (recibida, confirmada,
                  reprogramada o cancelada) y enviarme recordatorios de la cita.{' '}
                  <span className="req">*</span>
                </span>
              </label>
              {fieldErrors.contactConsent && <small className="field-error" id="cc-err" role="alert">{fieldErrors.contactConsent}</small>}
            </div>

            {!verified && (
              <Alert kind="info">
                Su teléfono no está verificado: la solicitud quedará <strong>sin verificar</strong> y su aceptación quedará asociada
                solo a esta solicitud. La Clínica le contactará para confirmar sus datos antes de registrar la autorización a su nombre.
              </Alert>
            )}
            <Alert kind="warning">
              Al enviar, su solicitud queda <strong>pendiente de revisión</strong>. No es una cita confirmada hasta que el personal
              de la Clínica la apruebe.
            </Alert>
            <Captcha config={config} onToken={setCaptchaToken} resetKey={captchaReset} />
            <div className="wizard-nav">
              <button type="button" className="btn btn-ghost" onClick={() => go(4)} disabled={sending}>Atrás</button>
              <button type="button" className="btn btn-success" onClick={submit} disabled={sending || (captchaActive(config) && !captchaToken)}>{sending ? 'Enviando…' : 'Enviar solicitud'}</button>
            </div>
          </div>
        )}
        </section>
      </div>

      <aside className="booking-summary" aria-label="Resumen de su solicitud">
        <h2>Su solicitud hasta ahora</h2>
        {service ? (
          <dl>
            {patient.firstNames.trim() && step > 0 && (<><dt>Paciente</dt><dd>{patient.firstNames.trim()} {patient.lastNames.trim()}</dd></>)}
            <dt>Servicio</dt><dd>{service.name}</dd>
            {site && step >= 3 && (<><dt>Sede</dt><dd>{site.name}</dd></>)}
            {step >= 4 && (<><dt>Profesional</dt><dd>{professionalName || 'Sin preferencia'}</dd></>)}
            {date && step >= 4 && (<><dt>Fecha</dt><dd>{fmtPlainDate(date, LONG_DATE)}{slot ? ` · ${fmtClock(slot.time)}` : ''}</dd></>)}
          </dl>
        ) : (
          <p className="muted small">Aquí verá el resumen a medida que avance.</p>
        )}
        <p className="booking-summary-note">Una persona de la Clínica revisa su solicitud y la confirma. Hasta entonces no es una cita.</p>
      </aside>
    </div>
  );
}

/** Comprobante de recepción. Deja claro que la solicitud está pendiente, no confirmada. */
function Receipt({ result, patient, contactConsent, headingRef }) {
  const config = usePublicConfig();
  const [copied, setCopied] = useState(false);
  const link = `${window.location.origin}${result.managePath}`;

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  return (
    <div className="flow-page">
      <section className="receipt">
        <div className="receipt-head">
          <h1 ref={headingRef} tabIndex={-1}>Recibimos su solicitud</h1>
          <StatusBadge status={result.status} />
        </div>
        {result.verification === 'SIN_VERIFICAR' && (
          <Alert kind="info">
            Su solicitud quedó <strong>sin verificar</strong> porque no se confirmó el teléfono con un código. La Clínica se comunicará
            con usted para confirmar sus datos.
          </Alert>
        )}
        <Alert kind="warning">
          Su solicitud está <strong>pendiente de revisión</strong>. Todavía <strong>no es una cita confirmada</strong>: el personal
          de la Clínica la revisará y podrá confirmarla, proponerle otro horario o pedirle información adicional.
        </Alert>

        <div className="receipt-code receipt-box">
          <p className="receipt-label">Código de solicitud</p>
          <p className="big-code">{result.code}</p>
          <p className="receipt-label">Recibida el {fmtDateTime(result.receivedAt)}</p>
        </div>

        <h2>Datos de su solicitud</h2>
        <dl className="summary">
          <dt>Paciente</dt><dd>{patient.firstNames} {patient.lastNames}</dd>
          <dt>Servicio</dt><dd>{result.serviceName}</dd>
          <dt>Sede</dt><dd>{result.siteName}</dd>
          <dt>Profesional</dt><dd>{result.professionalName}</dd>
          <dt>Fecha solicitada</dt><dd>{fmtPlainDate(result.date, LONG_DATE)}</dd>
          <dt>Horario solicitado</dt><dd>{fmtClock(result.time)}</dd>
        </dl>

        <h2>Qué sigue</h2>
        <ol className="next-steps">
          <li>Guarde su código: con él y su número de documento puede <Link to="/consultar" state={{ code: result.code }}>consultar el estado</Link> cuando quiera.</li>
          <li>
            {config?.notificationsConfigured && contactConsent
              ? 'Le avisaremos por los canales que autorizó cuando su solicitud sea gestionada.'
              : 'Por ahora el portal no envía avisos automáticos: consulte el estado con su código.'}
          </li>
        </ol>

        <div className="private-link">
          <h2>Enlace privado para cambiar o cancelar</h2>
          <p className="muted small">Guárdelo y no lo comparta. Se muestra solo esta vez; para usarlo se le pedirá su número de documento.</p>
          <p className="mono break">{link}</p>
          <div className="row-actions">
            <Link className="btn" to={result.managePath}>Gestionar mi solicitud</Link>
            <button type="button" className="btn btn-ghost" onClick={copyLink}>{copied ? 'Enlace copiado' : 'Copiar enlace'}</button>
            <button type="button" className="btn btn-ghost" onClick={() => window.print()}>Imprimir comprobante</button>
          </div>
        </div>
        <div className="row-actions receipt-actions">
          <Link className="btn" to="/consultar" state={{ code: result.code }}>Consultar estado</Link>
          <Link className="btn btn-ghost" to="/">Volver al inicio</Link>
        </div>
      </section>
    </div>
  );
}

/** El comprobante de verificación solo vale para este documento y este teléfono. */
function identityKey(p) {
  return `${p.documentType}|${p.documentNumber.trim().toUpperCase()}|${p.phone.trim()}`;
}

const CHANNEL_NAME = { WHATSAPP: 'WhatsApp', SMS: 'Mensaje de texto (SMS)' };

/**
 * Verificación del teléfono con un código de un solo uso. El código lo genera, guarda y valida
 * el servidor; aquí solo se pide y se escribe. Verificar el teléfono no prueba la identidad.
 */
function VerifyPhone({ patient, config, verification, onVerified, onBack, onNext, headingRef }) {
  const channels = useMemo(() => config?.verification?.channels ?? [], [config]);
  const required = config?.verification?.mode === 'required';
  const key = identityKey(patient);
  const done = verification?.key === key;
  const [channel, setChannel] = useState(channels[0] ?? null);
  const [sent, setSent] = useState(null);
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [wait, setWait] = useState(0);
  const [captchaToken, setCaptchaToken] = useState(null);
  const [captchaReset, setCaptchaReset] = useState(0);

  useEffect(() => { if (!channel && channels.length) setChannel(channels[0]); }, [channels, channel]);
  useEffect(() => { setSent(null); setCode(''); setError(''); }, [key]);
  useEffect(() => {
    if (wait <= 0) return undefined;
    const t = setTimeout(() => setWait((w) => w - 1), 1000);
    return () => clearTimeout(t);
  }, [wait]);

  async function send() {
    setBusy(true);
    setError('');
    try {
      const res = await api('/public/verifications', {
        method: 'POST',
        body: {
          documentType: patient.documentType, documentNumber: patient.documentNumber, phone: patient.phone, channel,
          captchaToken: captchaToken ?? undefined,
        },
      });
      setSent(res);
      setCode('');
      setWait(res.resendAfterSeconds);
    } catch (e) {
      setError(errorText(e));
      const m = /Espere (\d+) segundos/.exec(e.message);
      if (m) setWait(Number(m[1]));
    } finally {
      setBusy(false);
      setCaptchaReset((k) => k + 1);
    }
  }

  async function check(e) {
    e.preventDefault();
    if (!/^\d{6}$/.test(code)) return setError('Escriba los 6 dígitos del código');
    setBusy(true);
    setError('');
    try {
      const res = await api('/public/verifications/check', { method: 'POST', body: { verificationId: sent.verificationId, code } });
      onVerified({ key, token: res.verificationToken });
    } catch (err) {
      setError(errorText(err));
      if ([409, 410, 429].includes(err.status)) setSent(null); // hay que pedir un código nuevo
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <h2 ref={headingRef} tabIndex={-1}>Verifique su teléfono</h2>
      {channels.length > 0 && (
        <p className="step-lead">
          Le enviaremos un código de 6 dígitos al <strong>{patient.phone}</strong> para comprobar que ese número es suyo. Así,
          nadie más puede hacer solicitudes que cuenten como suyas con su número de documento. Esta verificación confirma su
          teléfono de contacto; no reemplaza la validación de identidad que hace la Clínica.
        </p>
      )}
      <Alert>{error}</Alert>

      {done ? (
        <Alert kind="success">Teléfono verificado. Puede continuar con su solicitud.</Alert>
      ) : channels.length === 0 ? (
        <Alert kind="info">
          La verificación por código todavía no está disponible.{' '}
          {required
            ? 'Por ahora no es posible enviar la solicitud en línea: comuníquese con la Clínica.'
            : 'Puede continuar sin verificar: la Clínica le contactará para confirmar sus datos.'}
        </Alert>
      ) : !sent ? (
        <>
          {channels.length > 1 && (
            <div className="choice-grid" role="radiogroup" aria-label="Canal para recibir el código">
              {channels.map((c) => (
                <button key={c} type="button" role="radio" aria-checked={c === channel}
                  className={`choice ${c === channel ? 'selected' : ''}`} onClick={() => setChannel(c)}>
                  <strong>{CHANNEL_NAME[c]}</strong>
                </button>
              ))}
            </div>
          )}
          <Captcha config={config} onToken={setCaptchaToken} resetKey={captchaReset} />
          <p>
            <button type="button" className="btn" onClick={send} disabled={busy || wait > 0 || !channel || (captchaActive(config) && !captchaToken)}>
              {busy ? 'Enviando…' : wait > 0 ? `Enviar código (${wait} s)` : `Enviar código por ${CHANNEL_NAME[channel] ?? ''}`}
            </button>
          </p>
        </>
      ) : (
        <form onSubmit={check} noValidate>
          <p>Enviamos el código por {CHANNEL_NAME[sent.channel]} al {sent.sentTo}. Vence: {fmtDateTime(sent.expiresAt)}.</p>
          <Field label="Código de verificación" htmlFor="otp" required hint={`Tiene ${sent.maxAttempts} intentos`}>
            <input id="otp" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} aria-describedby="otp-hint" />
          </Field>
          <div className="row-actions">
            <button className="btn" type="submit" disabled={busy}>{busy ? 'Verificando…' : 'Verificar'}</button>
            <button type="button" className="btn btn-ghost" onClick={send} disabled={busy || wait > 0}>
              {wait > 0 ? `Enviar otro código (${wait} s)` : 'Enviar otro código'}
            </button>
          </div>
        </form>
      )}

      {!done && !required && channels.length > 0 && (
        <p className="muted small">
          Si no puede recibir el código, puede continuar sin verificar: su solicitud quedará marcada como no verificada y la
          Clínica le contactará para confirmar sus datos.
        </p>
      )}
      <div className="wizard-nav">
        <button type="button" className="btn btn-ghost" onClick={onBack}>Atrás</button>
        {done ? (
          <button type="button" className="btn" onClick={onNext}>Continuar</button>
        ) : !required ? (
          <button type="button" className="btn btn-ghost" onClick={onNext}>Continuar sin verificar</button>
        ) : null}
      </div>
    </div>
  );
}
