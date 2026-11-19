import { useState } from 'react';
import { api, errorText } from '../api.js';
import { Alert, Field } from '../ui.jsx';

/**
 * Comunicaciones → Ajustes → Canal de atención por WhatsApp.
 * Es el número PÚBLICO al que escribe el paciente desde el botón «Contactar por WhatsApp»; no tiene relación con las credenciales de
 * Meta. El servidor valida y normaliza el número (+57) y genera el enlace: aquí nunca se escribe un enlace a mano.
 */
const SAMPLE_CODE = 'SOL-000123';
const TEMPLATES = [
  ['consulta', 'Mensaje de consulta', 'Se usa en «Consultar mi solicitud» para las solicitudes en curso o confirmadas.'],
  ['gestion', 'Mensaje de gestión', 'Se usa en «Gestionar mi solicitud» (enlace privado) para pedir ayuda con una reprogramación o cancelación.'],
  ['nueva_cita', 'Mensaje para solicitudes rechazadas, canceladas o con inasistencia', 'Orienta al paciente a pedir una cita nueva; no busca modificar la anterior.'],
];

export function displayPhone(e164) {
  const m = /^\+57(\d{3})(\d{3})(\d{4})$/.exec(e164 ?? '');
  return m ? `+57 ${m[1]} ${m[2]} ${m[3]}` : (e164 ?? '');
}

const fromSaved = (saved) => ({ enabled: saved.enabled, phone: displayPhone(saved.phone), messages: { ...saved.messages } });

export default function WhatsappContactSettings({ saved, canManage, onSaved }) {
  const [form, setForm] = useState(() => fromSaved(saved));
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);

  async function save(e) {
    e.preventDefault();
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const res = await api('/staff/communications/settings', { method: 'PUT', body: { whatsapp_contact: form } });
      const next = res.settings.whatsapp_contact;
      setForm(fromSaved(next));
      setNotice(next.enabled
        ? `Guardado. El botón aparecerá con el número ${displayPhone(next.phone)}.`
        : 'Guardado. El botón «Contactar por WhatsApp» no se mostrará.');
      onSaved?.(next);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  const setMessage = (key) => (e) => setForm((f) => ({ ...f, messages: { ...f.messages, [key]: e.target.value } }));
  const preview = (key) => form.messages[key].split('{codigo}').join(SAMPLE_CODE);
  const testUrl = saved.enabled && saved.phone
    ? `https://wa.me/${saved.phone.slice(1)}?text=${encodeURIComponent(saved.messages.consulta.split('{codigo}').join(SAMPLE_CODE))}`
    : null;

  return (
    <form className="panel span-2 whatsapp-contact" onSubmit={save} aria-labelledby="wa-title">
      <h2 id="wa-title">Canal de atención por WhatsApp</h2>
      <p className="muted">
        Número al que escribe el paciente desde el botón «Contactar por WhatsApp» de «Consultar mi solicitud» y «Gestionar mi solicitud».
        Es el número de atención de la institución: <strong>no es</strong> el número de la API de Meta ni usa sus credenciales.
      </p>
      <Alert kind="info">
        Abrir WhatsApp <strong>no cambia</strong> el estado de ninguna cita. Las reprogramaciones y cancelaciones se registran en Salutis, por
        las operaciones autorizadas. El mensaje precargado solo lleva el código de la solicitud.
      </Alert>
      <Alert kind="success">{notice}</Alert>
      <Alert>{error}</Alert>

      <fieldset className="plain" disabled={!canManage}>
        <legend>Botón para los pacientes</legend>
        <label className="check">
          <input type="checkbox" checked={form.enabled} onChange={(e) => setForm((f) => ({ ...f, enabled: e.target.checked }))} />
          Mostrar el botón «Contactar por WhatsApp»
        </label>
      </fieldset>

      <div className="form-grid">
        <Field label="Número de WhatsApp de atención" htmlFor="wa-phone"
          hint="Celular colombiano de 10 dígitos (se guarda como +57…) o número internacional con «+» y el indicativo del país.">
          <input id="wa-phone" type="tel" inputMode="tel" autoComplete="off" value={form.phone} disabled={!canManage}
            onChange={(e) => setForm((f) => ({ ...f, phone: e.target.value }))} placeholder="300 123 4567" aria-describedby="wa-phone-hint" />
        </Field>
      </div>

      <h3>Mensajes precargados</h3>
      <p className="muted small">
        Use <code>{'{codigo}'}</code> donde debe ir el código de la solicitud. No incluya documentos, teléfonos, nombres ni enlaces: el servidor
        rechaza esos mensajes.
      </p>
      {TEMPLATES.map(([key, label, hint]) => (
        <Field key={key} label={label} htmlFor={`wa-${key}`} hint={`${hint} Máximo 300 caracteres.`}>
          <textarea id={`wa-${key}`} rows={3} maxLength={300} value={form.messages[key]} disabled={!canManage}
            onChange={setMessage(key)} aria-describedby={`wa-${key}-hint`} />
          <small className="wa-preview"><span className="muted">Vista previa: </span>{preview(key)}</small>
        </Field>
      ))}

      <div className="row-actions">
        {canManage
          ? <button className="btn" disabled={busy}>{busy ? 'Guardando…' : 'Guardar canal de WhatsApp'}</button>
          : <p className="muted small">Solo quien administra las comunicaciones puede cambiar esta configuración.</p>}
        {testUrl && (
          <a className="btn btn-ghost" href={testUrl} target="_blank" rel="noopener noreferrer">
            Probar el enlace guardado (abre WhatsApp, no envía nada)
          </a>
        )}
      </div>
    </form>
  );
}
