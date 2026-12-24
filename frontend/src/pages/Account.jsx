import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { useApp } from '../app-context.jsx';
import { api } from '../lib.js';
import { SignInSecondStep } from '../twofactor.jsx';
import { AuthCard, FormError, PasswordInput, Wait } from '../ui.jsx';
import Icon from '../components/Icon.jsx';

/** "Forgot password": always shows the same message, so it never reveals which emails have accounts. */
export function Forgot() {
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const console_ = new URLSearchParams(location.search).get('from') === 'console';
  const submit = async e => {
    e.preventDefault();
    setBusy(true);
    setErr('');
    try {
      await api('/auth/forgot', { method: 'POST', body: { email } });
      setSent(true);
    } catch (x) {
      setErr(x.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <AuthCard title={sent ? 'Check your email' : 'Reset your password'} onSubmit={submit}
      sub={sent ? null : "Enter your sign-in email and we'll send you a link."}
      foot={<Link to={console_ ? '/console' : '/login'}>Back to sign in</Link>}>
      {sent ? (
        <>
          <p role="status">If <b>{email}</b> has an account, a link to choose a new password is on its way. It works for {console_ ? '30 minutes' : '1 hour'}.</p>
          <p className="small muted">Nothing after a few minutes? Look in your spam folder, or <button type="button" className="link-btn" onClick={() => setSent(false)}>try again</button>.</p>
        </>
      ) : (
        <>
          <label>Email<input type="email" autoComplete="username" required value={email} onChange={e => setEmail(e.target.value)} /></label>
          <FormError>{err}</FormError>
          <button className="primary lg" disabled={busy}>{busy ? 'Sending…' : 'Send reset link'}</button>
        </>
      )}
    </AuthCard>
  );
}

/** From a reset email or an invitation ("Set my password"). Signs the person in afterwards. */
export function Reset() {
  const { token } = useParams();
  const { refreshMe, toast } = useApp();
  const navigate = useNavigate();
  const [pw, setPw] = useState({ a: '', b: '' });
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [info, setInfo] = useState(null); // whose link this is and the password length it needs; { bad } when the link no longer works
  useEffect(() => {
    api('/auth/reset/info', { method: 'POST', body: { token } }).then(setInfo, err => setInfo({ bad: err.message }));
  }, [token]);
  const [step, setStep] = useState(null); // password saved; two-factor is next
  const min = info?.minLength || 8;
  const submit = async e => {
    e.preventDefault();
    if (pw.a !== pw.b) { setErr('The two passwords do not match'); return; }
    setBusy(true);
    setErr('');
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
    } catch (x) {
      setErr(x.message);
    } finally {
      setBusy(false);
    }
  };
  if (step) {
    return <SignInSecondStep step={step} onCancel={() => navigate(info?.platform ? '/console' : '/login')}
      onDone={async () => { await refreshMe(); toast('You are signed in.'); navigate(info?.platform ? '/console' : '/staff'); }} />;
  }
  if (!info) return <Wait />;
  if (info.bad) {
    return (
      <AuthCard title="This link doesn't work" foot={<Link to="/login">Back to sign in</Link>}>
        <p role="alert">{info.bad}</p>
        <Link className="btn primary lg" to="/forgot">Ask for a new link</Link>
      </AuthCard>
    );
  }
  return (
    <AuthCard title="Choose a password" sub={info.name && `For ${info.name}${info.platform ? ', platform owner' : ''}.`} onSubmit={submit}>
      <label>New password<PasswordInput aria-describedby="pw-tip" autoComplete="new-password" minLength={min} required value={pw.a} onChange={e => setPw({ ...pw, a: e.target.value })} /></label>
      <p className="small muted" id="pw-tip">At least {min} characters. A few unrelated words are strong and easy to remember; common ones like "Welcome@123" are refused.</p>
      <label>Type it again<PasswordInput autoComplete="new-password" minLength={min} required value={pw.b} onChange={e => setPw({ ...pw, b: e.target.value })} /></label>
      <FormError>{err}</FormError>
      <button className="primary lg" disabled={busy}>{busy ? 'Saving…' : 'Save password and sign in'}</button>
      <p className="small muted">This signs you out everywhere else.</p>
    </AuthCard>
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
  if (state.busy) return <Wait label="Confirming your email…" />;
  return (
    <AuthCard title={state.ok ? 'Email confirmed' : "That link didn't work"} sub={state.ok ? `${state.email} is confirmed. Thank you!` : state.error}>
      {state.ok && <span className="tf-badge ok" aria-hidden="true"><Icon name="check" /></span>}
      <Link className="btn primary lg" to="/staff">Go to your dashboard</Link>
    </AuthCard>
  );
}

/** Change password while signed in: keeps this device signed in, signs out all others. */
export function ChangePassword() {
  const { me, toast, refreshMe } = useApp();
  const min = me.user.role === 'platform_admin' ? 12 : 8;
  const [err, setErr] = useState('');
  const [f, setF] = useState({ currentPassword: '', newPassword: '', again: '' });
  const [busy, setBusy] = useState(false);
  const submit = async e => {
    e.preventDefault();
    if (f.newPassword !== f.again) { setErr('The two new passwords do not match'); return; }
    setBusy(true);
    setErr('');
    try {
      await api('/auth/change-password', { method: 'POST', body: { currentPassword: f.currentPassword, newPassword: f.newPassword } });
      setF({ currentPassword: '', newPassword: '', again: '' });
      toast('Password changed. Other devices have been signed out.');
      refreshMe();
    } catch (x) {
      setErr(x.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="card form narrow" onSubmit={submit}>
      <h3>Change your password</h3>
      <p className="small muted">You are signed in as {me.user.email}. Changing your password signs out your other devices.</p>
      <input type="email" autoComplete="username" value={me.user.email} readOnly hidden />
      <label>Current password<PasswordInput autoComplete="current-password" required value={f.currentPassword} onChange={e => setF({ ...f, currentPassword: e.target.value })} /></label>
      <label>New password ({min}+ characters)<PasswordInput autoComplete="new-password" minLength={min} required value={f.newPassword} onChange={e => setF({ ...f, newPassword: e.target.value })} /></label>
      <label>Type the new password again<PasswordInput autoComplete="new-password" minLength={min} required value={f.again} onChange={e => setF({ ...f, again: e.target.value })} /></label>
      <FormError>{err}</FormError>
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
