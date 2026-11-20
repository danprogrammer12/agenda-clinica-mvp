import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, errorText } from '../api.js';
import { Alert, DemoBanner, Field } from '../ui.jsx';
import { NavIcon } from '../patient/HeaderArt.jsx';
import LoginArt, { CardWave } from './LoginArt.jsx';
import './login.css';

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
  const [showPassword, setShowPassword] = useState(false); // solo presentación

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

  // Logotipo de la clínica + filete + logotipo de Salutis (archivos de /brand: logo-sin-fondo.png y salutis-logo.png)
  const brand = (
    <div className="lg-brand">
      <img className="lg-brand-clinic" src="/brand/logo-sin-fondo.png" width="700" height="562" alt="Clínica Salud Divina de la Costa" />
      <span className="lg-brand-sep" aria-hidden="true" />
      <img className="lg-brand-salutis" src="/brand/salutis-logo.png" width="900" height="235" alt="Salutis · Portal de citas" />
    </div>
  );

  return (
    <div className="lg-page">
      <DemoBanner />
      <LoginArt />
      <div className="lg-stage">
        {step === 'password' ? (
          <form className="lg-card" onSubmit={submitPassword}>
            <CardWave />
            {brand}
            <h1>Panel administrativo</h1>
            <p className="lg-lead">Acceso exclusivo para personal autorizado de la Clínica.</p>
            <Field label={<><NavIcon name="user" size={20} className="lg-ico" />Usuario</>} htmlFor="u">
              <input id="u" placeholder="Ingrese su usuario" autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} autoFocus />
            </Field>
            <Field label={<><NavIcon name="lock" size={20} className="lg-ico" />Contraseña</>} htmlFor="p">
              <div className="lg-pass">
                <input id="p" type={showPassword ? 'text' : 'password'} placeholder="Ingrese su contraseña" autoComplete="current-password"
                  value={password} onChange={(e) => setPassword(e.target.value)} />
                <button type="button" className="lg-eye" aria-pressed={showPassword} aria-label="Mostrar u ocultar la clave escrita"
                  onClick={() => setShowPassword((v) => !v)}>
                  <NavIcon name={showPassword ? 'eye' : 'eyeOff'} size={22} className="" />
                </button>
              </div>
            </Field>
            <Alert>{error}</Alert>
            <button className={`lg-submit${loading ? ' is-loading' : ''}`} disabled={loading || !username || !password}>
              {!loading && <NavIcon name="logIn" size={22} className="" />}{loading ? 'Ingresando…' : 'Ingresar'}
            </button>
            <div className="lg-foot">
              <hr />
              <Link to="/"><NavIcon name="users" size={22} className="" />Ir al portal de pacientes<NavIcon name="arrow" size={18} className="" /></Link>
            </div>
          </form>
        ) : (
          <form className="lg-card" onSubmit={submitCode}>
            <CardWave />
            {brand}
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
            <button className={`lg-submit${loading ? ' is-loading' : ''}`} disabled={loading || (step === 'code' ? code.length !== 6 : code.trim().length !== 9)}>
              {loading ? 'Verificando…' : 'Verificar'}
            </button>
            <p className="lg-links">
              <button type="button" className="btn-link" onClick={() => { setCode(''); setError(''); setStep(step === 'code' ? 'recovery' : 'code'); }}>
                {step === 'code' ? 'No tengo el teléfono: usar un código de recuperación' : 'Usar el código de la aplicación'}
              </button>
            </p>
            <p className="lg-links">
              <button type="button" className="btn-link" onClick={() => { setStep('password'); setCode(''); setError(''); }}>Volver</button>
            </p>
          </form>
        )}
      </div>
    </div>
  );
}
