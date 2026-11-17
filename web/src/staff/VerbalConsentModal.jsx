import { useState } from 'react';
import { api, errorText } from '../api.js';
import { Alert, Field, Modal } from '../ui.jsx';

const EVIDENCE = [
  ['LLAMADA', 'Llamada telefónica'],
  ['PRESENCIAL', 'En persona'],
  ['VIDEOLLAMADA', 'Videollamada'],
  ['MENSAJE_ESCRITO', 'Mensaje escrito del paciente'],
];

/**
 * Registrar una autorización (o su retiro) que el paciente dio de palabra o por escrito.
 * Queda a nombre de quien la registra, con la finalidad y una descripción de cómo ocurrió.
 * No equivale a una verificación por código: el sistema nunca la marca como verificada.
 */
export default function VerbalConsentModal({ patientId, appointmentId = null, onClose, onSaved }) {
  const [form, setForm] = useState({
    consentType: 'TRATAMIENTO_DATOS', granted: true, purpose: 'Gestión de solicitudes y citas odontológicas', evidenceType: 'LLAMADA', evidenceNote: '',
  });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }));

  async function save() {
    setBusy(true);
    setError('');
    try {
      await api(`/staff/patients/${patientId}/consents`, { method: 'POST', body: { ...form, appointmentId: appointmentId ?? undefined } });
      onSaved?.();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title="Registrar autorización verbal" onClose={onClose}
      footer={(
        <>
          <button type="button" className="btn btn-ghost" onClick={onClose}>Cancelar</button>
          <button type="button" className="btn" onClick={save} disabled={busy || form.evidenceNote.trim().length < 10 || form.purpose.trim().length < 5}>
            {busy ? 'Guardando…' : 'Registrar'}
          </button>
        </>
      )}>
      <Alert kind="info">
        Registre solo lo que el paciente expresó. Quedará a su nombre, con fecha y hora. No reemplaza la verificación del
        teléfono por código ni prueba la identidad del paciente.
      </Alert>
      <Alert>{error}</Alert>
      <Field label="Autorización" htmlFor="vc-type">
        <select id="vc-type" value={form.consentType} onChange={set('consentType')}>
          <option value="TRATAMIENTO_DATOS">Tratamiento de datos personales</option>
          <option value="CONTACTO_NOTIFICACIONES">Contacto por teléfono, WhatsApp o correo</option>
        </select>
      </Field>
      <Field label="Decisión del paciente" htmlFor="vc-granted">
        <select id="vc-granted" value={form.granted ? 'si' : 'no'} onChange={(e) => setForm((f) => ({ ...f, granted: e.target.value === 'si' }))}>
          <option value="si">Autoriza</option>
          <option value="no">No autoriza / retira la autorización</option>
        </select>
      </Field>
      <Field label="Finalidad" htmlFor="vc-purpose" required>
        <input id="vc-purpose" maxLength={200} value={form.purpose} onChange={set('purpose')} />
      </Field>
      <Field label="¿Cómo la expresó?" htmlFor="vc-ev" required>
        <select id="vc-ev" value={form.evidenceType} onChange={set('evidenceType')}>
          {EVIDENCE.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
      </Field>
      <Field label="Descripción" htmlFor="vc-note" required hint="Ejemplo: «Llamada al teléfono registrado; confirmó nombre y documento y autorizó.» Mínimo 10 caracteres.">
        <textarea id="vc-note" rows={3} maxLength={500} value={form.evidenceNote} onChange={set('evidenceNote')} aria-describedby="vc-note-hint" />
      </Field>
    </Modal>
  );
}
