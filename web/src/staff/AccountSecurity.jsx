import { useState } from 'react';
import { api, errorText } from '../api.js';
import { Alert, Field } from '../ui.jsx';
import { useAuth } from './StaffApp.jsx';

/**
 * Seguridad de la cuenta: activar o desactivar la verificación en dos pasos (TOTP).
 * `forced`: la política del rol la exige y la persona aún no la activa (no puede usar el panel hasta hacerlo).
 */
export default function AccountSecurity({ forced = false, onDone }) {
  const { user, setUser } = useAuth();
  const [setup, setSetup] = useState(null);
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [recovery, setRecovery] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function act(fn) {
    setBusy(true);
    setError('');
    try {
      await fn();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  const start = () => act(async () => setSetup(await api('/auth/mfa/setup', { method: 'POST' })));
  const enable = (e) => {
    e.preventDefault();
    act(async () => {
      const res = await api('/auth/mfa/enable', { method: 'POST', body: { code } });
      setRecovery(res.recoveryCodes);
      setSetup(null);
      setCode('');
      setUser(res.user);
    });
  };
  const disable = (e) => {
    e.preventDefault();
    act(async () => {
      await api('/auth/mfa/disable', { method: 'POST', body: { password, code } });
      setUser(null); // se cierran las sesiones: volver a ingresar
    });
  };

  if (recovery) {
    return (
      <section className="panel" style={{ maxWidth: 560 }}>
        <h1>Verificación en dos pasos activada</h1>
        <Alert kind="warning">
          Guarde estos <strong>códigos de recuperación</strong> en un lugar seguro (no en el mismo teléfono). Cada uno sirve una
          sola vez si pierde el teléfono. <strong>No se volverán a mostrar.</strong>
        </Alert>
        <ul className="mono recovery-codes">{recovery.map((c) => <li key={c}>{c}</li>)}</ul>
        <div className="row-actions">
          <button type="button" className="btn btn-ghost" onClick={() => navigator.clipboard?.writeText(recovery.join('\n'))}>Copiar códigos</button>
          <button type="button" className="btn" onClick={() => { setRecovery(null); onDone?.(); }}>Ya los guardé</button>
        </div>
      </section>
    );
  }

  return (
    <section className="panel" style={{ maxWidth: 560 }}>
      <h1>{forced ? 'Active la verificación en dos pasos' : 'Seguridad de mi cuenta'}</h1>
      {forced && (
        <Alert kind="warning">
          La política de la Clínica exige verificación en dos pasos para su rol. Actívela para continuar.
        </Alert>
      )}
      <Alert>{error}</Alert>

      {user.mfaEnabled ? (
        <>
          <Alert kind="success">La verificación en dos pasos está activa.</Alert>
          {user.mfaRequired ? (
            <p className="muted small">Es obligatoria para su rol. Si cambia o pierde el teléfono, pida a un administrador que la reinicie.</p>
          ) : (
            <form onSubmit={disable} noValidate>
              <h2>Desactivar</h2>
              <Field label="Contraseña" htmlFor="mp"><input id="mp" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
              <Field label="Código actual de la aplicación" htmlFor="mc">
                <input id="mc" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} />
              </Field>
              <button className="btn btn-danger" disabled={busy || !password || code.length !== 6}>Desactivar</button>
            </form>
          )}
        </>
      ) : !setup ? (
        <>
          <p>
            Además de su contraseña, al ingresar se le pedirá un código de 6 dígitos de una aplicación autenticadora en su
            teléfono (por ejemplo Google Authenticator, Microsoft Authenticator o Authy).
          </p>
          <button type="button" className="btn" onClick={start} disabled={busy}>Comenzar</button>
        </>
      ) : (
        <form onSubmit={enable} noValidate>
          <ol className="steps-list">
            <li>En la aplicación autenticadora, elija <em>agregar cuenta</em> → <em>ingresar clave manualmente</em>.</li>
            <li>
              Cuenta: <strong>SALUTIS ({user.username})</strong> · Clave:
              <span className="mono break secret-key"> {setup.secret.match(/.{1,4}/g).join(' ')}</span>
              <button type="button" className="btn-link" onClick={() => navigator.clipboard?.writeText(setup.secret)}>Copiar</button>
            </li>
            <li>Escriba el código de 6 dígitos que muestra la aplicación.</li>
          </ol>
          <Field label="Código de la aplicación" htmlFor="ec">
            <input id="ec" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} autoFocus />
          </Field>
          <button className="btn" disabled={busy || code.length !== 6}>{busy ? 'Verificando…' : 'Activar'}</button>
        </form>
      )}

      {!forced && <ChangePassword />}
    </section>
  );
}

function ChangePassword() {
  const empty = { currentPassword: "", newPassword: "", repeat: "" };
  const [form, setForm] = useState(empty);
  const [error, setError] = useState("");
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);
  const set = (key) => (e) => { setForm({ ...form, [key]: e.target.value }); setDone(false); };

  async function submit(e) {
    e.preventDefault();
    setError("");
    if (form.newPassword !== form.repeat) return setError("La confirmación no coincide con la contraseña nueva.");
    setBusy(true);
    try {
      await api("/auth/password", { method: "POST", body: { currentPassword: form.currentPassword, newPassword: form.newPassword } });
      setForm(empty);
      setDone(true);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} noValidate>
      <h2>Cambiar contraseña</h2>
      <Alert>{error}</Alert>
      {done && <Alert kind="success">Contraseña cambiada. Las demás sesiones abiertas se cerraron.</Alert>}
      <Field label="Contraseña actual" htmlFor="pw-actual"><input id="pw-actual" type="password" autoComplete="current-password" value={form.currentPassword} onChange={set("currentPassword")} /></Field>
      <Field label="Contraseña nueva (mínimo 10, con mayúsculas, minúsculas y números)" htmlFor="pw-nueva"><input id="pw-nueva" type="password" autoComplete="new-password" value={form.newPassword} onChange={set("newPassword")} /></Field>
      <Field label="Repita la contraseña nueva" htmlFor="pw-repite"><input id="pw-repite" type="password" autoComplete="new-password" value={form.repeat} onChange={set("repeat")} /></Field>
      <button className="btn" disabled={busy || !form.currentPassword || !form.newPassword || !form.repeat}>{busy ? "Guardando…" : "Cambiar contraseña"}</button>
    </form>
  );
}
