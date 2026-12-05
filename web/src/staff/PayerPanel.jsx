import { useEffect, useState } from 'react';
import { api, errorText } from '../api.js';
import { Alert, Field } from '../ui.jsx';

/** EPS y autorización de la cita: sin EPS, el puente no la registra en SaludSystem12. */
export default function PayerPanel({ appt, canEdit, onSaved }) {
  const [payers, setPayers] = useState([]);
  const [payerId, setPayerId] = useState(appt.payerId ?? '');
  const [auth, setAuth] = useState(appt.authorizationNo ?? '');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => { api('/staff/saludsystem/payers').then(setPayers).catch((e) => setError(errorText(e))); }, []);
  useEffect(() => { setPayerId(appt.payerId ?? ''); setAuth(appt.authorizationNo ?? ''); }, [appt.id, appt.payerId, appt.authorizationNo]);

  const selected = payers.find((p) => p.id === Number(payerId));
  const sent = appt.syncStatus === 'ENVIADO';

  async function save(e) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api(`/staff/saludsystem/appointments/${appt.id}/payer`, {
        method: 'PATCH', body: { payerId: payerId ? Number(payerId) : null, authorizationNo: auth.trim() || null },
      });
      onSaved();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  if (!payers.length && !error) return null; // todavía no se han registrado EPS
  return (
    <section className="panel span-2">
      <h2>EPS y autorización</h2>
      <Alert>{error}</Alert>
      {appt.syncError && <Alert kind="warning">SaludSystem12: {appt.syncError}</Alert>}
      <form onSubmit={save}>
        <Field label="EPS o convenio" htmlFor="payer">
          <select id="payer" value={payerId} disabled={!canEdit || sent} onChange={(e) => setPayerId(e.target.value)}>
            <option value="">Sin definir</option>
            {payers.filter((p) => p.active || p.id === appt.payerId).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </Field>
        <Field label="Número de autorización" htmlFor="auth"
          hint={selected?.requiresAuthorization ? 'Esta EPS la exige para registrar la cita.' : undefined}>
          <input id="auth" value={auth} maxLength={30} disabled={!canEdit || sent} onChange={(e) => setAuth(e.target.value)} />
        </Field>
        {sent && <p className="muted small">Ya registrada en SaludSystem12: la EPS se corrige allá.</p>}
        {canEdit && !sent && <button type="submit" className="btn" disabled={busy}>Guardar EPS</button>}
      </form>
    </section>
  );
}
