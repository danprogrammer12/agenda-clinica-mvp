import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, errorText } from '../api.js';
import { Alert, DemoBanner, Field, Logo } from '../ui.jsx';

/**
 * Inicio de sesión del personal. Si la cuenta tiene verificación en dos pasos, la contraseña sola no
 * abre sesión: se pide el código de la aplicación autenticadora (o un código de recuperación).
 */
export default function Login({ onLogin }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [step, setStep] = useState('password'); // password | code | recovery
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  async function submitPassword(e) {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const res = await api('/auth/login', { method: 'POST', body: { username, password } });
      if (res.mfaRequired) {
        setPassword('');
        setStep('code');
      } else {
        onLogin(res.user);
      }
    } catch (err) {
      setError(errorText(err));
    } finally {
      setLoading(false);
    }
  }

  async function submitCode(e) {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const body = step === 'code' ? { code: code.trim() } : { recoveryCode: code.trim().toLowerCase() };
      const { user } = await api('/auth/mfa/verify', { method: 'POST', body });
      onLogin(user);
    } catch (err) {
      setError(errorText(err));
      if (err.status === 401 && /venció/.test(err.message)) setStep('password');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="login-page">
      <DemoBanner />
      {step === 'password' ? (
        <form className="card login-card" onSubmit={submitPassword}>
          <Logo file="/brand/logo-sin-fondo.png" />
          <h1>SALUTIS · Panel administrativo</h1>
          <p className="muted small">Acceso exclusivo para personal autorizado de la Clínica.</p>
          <Field label="Usuario" htmlFor="u">
            <input id="u" autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} autoFocus />
          </Field>
          <Field label="Contraseña" htmlFor="p">
            <input id="p" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
          </Field>
          <Alert>{error}</Alert>
          <button className="btn btn-block" disabled={loading || !username || !password}>{loading ? 'Ingresando…' : 'Ingresar'}</button>
          <p className="small center" style={{ margin: '1rem 0 0' }}><Link to="/">Ir al portal de pacientes</Link></p>
        </form>
      ) : (
        <form className="card login-card" onSubmit={submitCode}>
          <Logo file="/brand/logo-sin-fondo.png" />
          <h1>Verificación en dos pasos</h1>
          {step === 'code' ? (
            <Field label="Código de su aplicación autenticadora" htmlFor="c" hint="6 dígitos. Cambia cada 30 segundos.">
              <input id="c" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} autoFocus aria-describedby="c-hint" />
            </Field>
          ) : (
            <Field label="Código de recuperación" htmlFor="c" hint="Formato xxxx-xxxx. Cada código sirve una sola vez.">
              <input id="c" autoComplete="off" maxLength={9} value={code} onChange={(e) => setCode(e.target.value)} autoFocus aria-describedby="c-hint" />
            </Field>
          )}
          <Alert>{error}</Alert>
          <button className="btn btn-block" disabled={loading || (step === 'code' ? code.length !== 6 : code.trim().length !== 9)}>
            {loading ? 'Verificando…' : 'Verificar'}
          </button>
          <p className="small center" style={{ margin: '1rem 0 0' }}>
            <button type="button" className="btn-link" onClick={() => { setCode(''); setError(''); setStep(step === 'code' ? 'recovery' : 'code'); }}>
              {step === 'code' ? 'No tengo el teléfono: usar un código de recuperación' : 'Usar el código de la aplicación'}
            </button>
          </p>
          <p className="small center" style={{ margin: '.5rem 0 0' }}>
            <button type="button" className="btn-link" onClick={() => { setStep('password'); setCode(''); setError(''); }}>Volver</button>
          </p>
        </form>
      )}
    </div>
  );
}
