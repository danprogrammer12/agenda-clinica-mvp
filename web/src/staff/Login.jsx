import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, errorText } from '../api.js';
import { Alert, DemoBanner, Field, Logo } from '../ui.jsx';

export default function Login({ onLogin }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  async function submit(e) {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const { user } = await api('/auth/login', { method: 'POST', body: { username, password } });
      onLogin(user);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="login-page">
      <DemoBanner />
      <form className="card login-card" onSubmit={submit}>
        <Logo />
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
    </div>
  );
}
