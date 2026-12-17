import { useState } from 'react';
import { Link, Navigate, useNavigate } from 'react-router';
import { useApp } from '../app-context.jsx';
import { api } from '../lib.js';
import { SignInSecondStep } from '../twofactor.jsx';

export default function Login() {
  const { me, site, refreshMe, toast } = useApp();
  const navigate = useNavigate();
  const [form, setForm] = useState({ email: '', password: '' });
  const [busy, setBusy] = useState(false);
  const [step, setStep] = useState(null); // the password was right; two-factor is next
  if (me) return <Navigate to="/staff" replace />;
  const done = async () => {
    await refreshMe();
    navigate('/staff');
  };
  if (step) return <SignInSecondStep step={step} onDone={done} onCancel={() => { setStep(null); setForm({ ...form, password: '' }); }} />;

  const submit = async e => {
    e.preventDefault();
    setBusy(true);
    try {
      const r = await api('/auth/login', { method: 'POST', body: form });
      if (r.mfaRequired) setStep(r);
      else await done();
    } catch (err) {
      toast(err.message, true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="card form auth" onSubmit={submit}>
      <h2>Staff sign in</h2>
      <p className="small muted">
        {site?.mode === 'tenant' ? `For ${site.brand.name} staff.` : 'For platform admins, business owners and kitchen staff.'} Customers don't need an account.
      </p>
      <label>Email<input type="email" autoComplete="username" required value={form.email} onChange={e => setForm({ ...form, email: e.target.value })} /></label>
      <label>Password<input type="password" autoComplete="current-password" required value={form.password} onChange={e => setForm({ ...form, password: e.target.value })} /></label>
      <button className="primary" type="submit" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
      <Link to="/forgot" className="small">Forgot your password?</Link>
    </form>
  );
}
