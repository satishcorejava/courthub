import { useState } from 'react';
import { Link } from 'react-router';
import { useApp } from '../../app-context.jsx';
import { api } from '../../lib.js';
import { SignInSecondStep } from '../../twofactor.jsx';
import { FormError, PasswordInput } from '../../ui.jsx';

/** The console's sign-in page look: dark, so it is never mistaken for the staff sign-in. */
export function ConsoleGate({ children, wide }) {
  return (
    <div className={`con-gate staff-app${wide ? ' wide' : ''}`}>
      <div className="con-gate-in">
        <div className="con-gate-brand"><span className="logo-mark" aria-hidden="true">🍽️</span><b>CourtHub Console</b></div>
        {children}
      </div>
    </div>
  );
}

/** Platform owners only: email and password, then the second step. The server refuses every other account here. */
export default function ConsoleLogin({ notice, onSignedIn }) {
  const { me, refreshMe } = useApp();
  const [form, setForm] = useState({ email: '', password: '' });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [step, setStep] = useState(null); // the password was right; two-factor is next
  const done = async () => { onSignedIn(); await refreshMe(); };

  const submit = async e => {
    e.preventDefault();
    setBusy(true);
    setErr('');
    try {
      const r = await api('/auth/login', { method: 'POST', body: { ...form, area: 'console' } });
      if (r.mfaRequired) setStep(r);
      else await done();
    } catch (x) {
      setErr(x.message);
    } finally {
      setBusy(false);
    }
  };

  if (step) {
    return <ConsoleGate><SignInSecondStep step={step} onDone={done} onCancel={() => { setStep(null); setForm({ ...form, password: '' }); }} /></ConsoleGate>;
  }
  return (
    <ConsoleGate>
      <form className="card form auth" onSubmit={submit}>
        <div><h1>Sign in</h1><p className="muted">For the people who run CourtHub.</p></div>
        {notice && <div className="banner info" role="status">{notice}</div>}
        {me && <div className="banner info" role="status">This browser is signed in as {me.user.email}. Signing in here replaces that.</div>}
        <label>Email<input type="email" autoComplete="username" autoFocus required value={form.email} onChange={e => setForm({ ...form, email: e.target.value })} /></label>
        <label>Password<PasswordInput autoComplete="current-password" required value={form.password} onChange={e => setForm({ ...form, password: e.target.value })} /></label>
        <FormError>{err}</FormError>
        <button className="primary lg" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
        <Link to="/forgot?from=console" className="small">Forgot your password?</Link>
      </form>
      <p className="con-gate-foot">Run a restaurant or food court? <Link to={me ? '/staff' : '/login'}>{me ? 'Back to your dashboard' : 'Staff sign in'}</Link></p>
    </ConsoleGate>
  );
}
