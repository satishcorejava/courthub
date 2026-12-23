import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { useApp } from '../app-context.jsx';
import { api } from '../lib.js';
import { SignInSecondStep } from '../twofactor.jsx';

/** "Forgot password": always shows the same message, so it never reveals which emails have accounts. */
export function Forgot() {
  const { toast } = useApp();
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(false);
  const submit = async e => {
    e.preventDefault();
    try {
      await api('/auth/forgot', { method: 'POST', body: { email } });
      setSent(true);
    } catch (err) {
      toast(err.message, true);
    }
  };
  return (
    <form className="card form auth" onSubmit={submit}>
      <h2>Reset your password</h2>
      {sent ? (
        <p>If <b>{email}</b> has an account, we've emailed a link to choose a new password. It works for 1 hour.</p>
      ) : (
        <>
          <p className="small muted">Enter your sign-in email and we'll send you a link.</p>
          <label>Email<input type="email" autoComplete="username" required value={email} onChange={e => setEmail(e.target.value)} /></label>
          <button className="primary">Send reset link</button>
        </>
      )}
      <Link to={new URLSearchParams(location.search).get('from') === 'console' ? '/console' : '/login'} className="small">Back to sign in</Link>
    </form>
  );
}

/** From a reset email or an invitation ("Set my password"). Signs the person in afterwards. */
export function Reset() {
  const { token } = useParams();
  const { refreshMe, toast } = useApp();
  const navigate = useNavigate();
  const [pw, setPw] = useState({ a: '', b: '' });
  const [busy, setBusy] = useState(false);
  const [info, setInfo] = useState(null); // whose link this is and the password length it needs; { bad } when the link no longer works
  useEffect(() => {
    api('/auth/reset/info', { method: 'POST', body: { token } }).then(setInfo, err => setInfo({ bad: err.message }));
  }, [token]);
  const [step, setStep] = useState(null); // password saved; two-factor is next
  const min = info?.minLength || 8;
  const submit = async e => {
    e.preventDefault();
    if (pw.a !== pw.b) return toast('The two passwords do not match', true);
    setBusy(true);
    try {
      const r = await api('/auth/reset', { method: 'POST', body: { token, password: pw.a } });
      if (r.mfaRequired) {
        toast('Password saved. Now confirm it is you.');
        setStep(r);
        return;
      }
      await refreshMe();
      toast('Password saved. You are signed in.');
      navigate(info?.platform ? '/console' : '/staff');
    } catch (err) {
      toast(err.message, true);
    } finally {
      setBusy(false);
    }
  };
  if (step) {
    return <SignInSecondStep step={step} onCancel={() => navigate(info?.platform ? '/console' : '/login')}
      onDone={async () => { await refreshMe(); toast('You are signed in.'); navigate(info?.platform ? '/console' : '/staff'); }} />;
  }
  return (
    <form className="card form auth" onSubmit={submit}>
      <h2>Choose a password</h2>
      {info?.bad && <div className="banner warn" role="alert"><span>{info.bad} <Link to="/forgot">Ask for a new link</Link></span></div>}
      {info?.name && <p className="small muted" style={{ margin: 0 }}>For {info.name}{info.platform ? ', platform owner' : ''}.</p>}
      <label>New password ({min}+ characters)<input type="password" autoComplete="new-password" minLength={min} required value={pw.a} onChange={e => setPw({ ...pw, a: e.target.value })} /></label>
      <label>Type it again<input type="password" autoComplete="new-password" minLength={min} required value={pw.b} onChange={e => setPw({ ...pw, b: e.target.value })} /></label>
      <p className="small muted" style={{ margin: 0 }}>A few unrelated words make a strong password that is easy to remember. Common passwords like "Welcome@123" are refused.</p>
      <button className="primary" disabled={busy}>{busy ? 'Saving…' : 'Save password and sign in'}</button>
      <p className="small muted">This signs you out everywhere else.</p>
    </form>
  );
}

/** From the "Confirm my email" link. */
export function Verify() {
  const { token } = useParams();
  const { refreshMe } = useApp();
  const [state, setState] = useState({ busy: true });
  const once = useRef(false); // the link works once; don't send it twice in development's double render
  useEffect(() => {
    if (once.current) return;
    once.current = true;
    api('/auth/verify', { method: 'POST', body: { token } })
      .then(r => { setState({ ok: true, email: r.email }); refreshMe(); })
      .catch(e => setState({ error: e.message }));
  }, [token, refreshMe]);
  return (
    <div className="card auth empty">
      {state.busy ? <p>Confirming…</p> : state.ok ? (
        <><div style={{ fontSize: 42 }}>✅</div><h2>Email confirmed</h2><p className="muted">{state.email} is confirmed. Thank you!</p><Link className="btn primary" to="/staff">Go to dashboard</Link></>
      ) : (
        <><h2>That link didn't work</h2><p className="muted">{state.error}</p><Link to="/staff">Go to dashboard</Link></>
      )}
    </div>
  );
}

/** Change password while signed in: keeps this device signed in, signs out all others. */
export function ChangePassword() {
  const { me, toast, refreshMe } = useApp();
  const min = me.user.role === 'platform_admin' ? 12 : 8;
  const [f, setF] = useState({ currentPassword: '', newPassword: '', again: '' });
  const [busy, setBusy] = useState(false);
  const submit = async e => {
    e.preventDefault();
    if (f.newPassword !== f.again) return toast('The two new passwords do not match', true);
    setBusy(true);
    try {
      await api('/auth/change-password', { method: 'POST', body: { currentPassword: f.currentPassword, newPassword: f.newPassword } });
      setF({ currentPassword: '', newPassword: '', again: '' });
      toast('Password changed. Other devices have been signed out.');
      refreshMe();
    } catch (err) {
      toast(err.message, true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="card form" style={{ maxWidth: 460 }} onSubmit={submit}>
      <h3>Your account</h3>
      <p className="small muted">Signed in as {me.user.email}.</p>
      <input type="email" autoComplete="username" value={me.user.email} readOnly hidden />
      <label>Current password<input type="password" autoComplete="current-password" required value={f.currentPassword} onChange={e => setF({ ...f, currentPassword: e.target.value })} /></label>
      <label>New password ({min}+ characters)<input type="password" autoComplete="new-password" minLength={min} required value={f.newPassword} onChange={e => setF({ ...f, newPassword: e.target.value })} /></label>
      <label>Type the new password again<input type="password" autoComplete="new-password" minLength={min} required value={f.again} onChange={e => setF({ ...f, again: e.target.value })} /></label>
      <button className="primary" disabled={busy}>{busy ? 'Saving…' : 'Change password'}</button>
    </form>
  );
}

/** Reminder shown until a self-signed-up owner confirms their email. */
export function VerifyBanner() {
  const { me, toast } = useApp();
  const [sent, setSent] = useState(false);
  if (!me?.user || me.user.emailVerified) return null;
  const resend = async () => {
    try {
      await api('/auth/resend-verification', { method: 'POST' });
      setSent(true);
    } catch (e) {
      toast(e.message, true);
    }
  };
  return (
    <div className="banner warn">
      <span>Please confirm your email address ({me.user.email}) using the link we sent you.</span>
      {sent ? <span className="small">Sent. Check your inbox.</span> : <button className="sm" onClick={resend}>Send it again</button>}
    </div>
  );
}
