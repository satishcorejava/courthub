import { useState } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router';
import { useApp } from '../app-context.jsx';
import { api } from '../lib.js';
import { SignInSecondStep } from '../twofactor.jsx';
import { AuthCard, FormError, PasswordInput } from '../ui.jsx';

export default function Login() {
  const { me, site, refreshMe } = useApp();
  const navigate = useNavigate();
  const from = useLocation().state?.from || '/staff'; // back to the screen they were on when the session ended
  const [form, setForm] = useState({ email: '', password: '' });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [tries, setTries] = useState(0);
  const [step, setStep] = useState(null); // the password was right; two-factor is next
  if (me) return <Navigate to={from} replace />;
  const done = async () => {
    await refreshMe();
    navigate(from, { replace: true });
  };
  if (step) return <SignInSecondStep step={step} onDone={done} onCancel={() => { setStep(null); setForm({ ...form, password: '' }); }} />;

  const submit = async e => {
    e.preventDefault();
    setBusy(true);
    setErr('');
    try {
      const r = await api('/auth/login', { method: 'POST', body: form });
      if (r.mfaRequired) setStep(r);
      else await done();
    } catch (x) {
      setErr(x.message);
      if (x.code === 'BAD_CREDENTIALS') setTries(n => n + 1);
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthCard title="Sign in" sub={site?.mode === 'tenant' ? `For ${site.brand.name} staff.` : 'For business owners and their staff.'} onSubmit={submit}
      foot={site?.mode === 'tenant' ? <Link to="/">Back to the menu</Link> : <>New to CourtHub? <Link to="/signup">Start a free trial</Link></>}>
      <label>Email<input type="email" autoComplete="username" autoFocus required value={form.email} onChange={e => setForm({ ...form, email: e.target.value })} /></label>
      <label>Password<PasswordInput autoComplete="current-password" required value={form.password} onChange={e => setForm({ ...form, password: e.target.value })} /></label>
      <FormError>{err}{tries >= 3 && err && ' After several wrong tries, signing in is paused for 15 minutes. Resetting your password gets you in straight away.'}</FormError>
      <button className="primary lg" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
      <Link to="/forgot" className="small">Forgot your password?</Link>
    </AuthCard>
  );
}
