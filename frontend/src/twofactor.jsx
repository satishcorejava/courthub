import { useEffect, useId, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { useApp } from './app-context.jsx';
import { ago, api, createPasskey, passkeyError, passkeysSupported, setReauth, signWithPasskey } from './lib.js';
import { ask, AuthCard, FormError, PasswordInput, Wait } from './ui.jsx';
import Icon from './components/Icon.jsx';

/** A device name for a new passkey, from the browser. */
function deviceName() {
  const ua = navigator.userAgent;
  const os = /iPhone|iPad/.test(ua) ? 'iPhone or iPad' : /Android/.test(ua) ? 'Android phone' : /Mac/.test(ua) ? 'Mac'
    : /Windows/.test(ua) ? 'Windows PC' : /Linux/.test(ua) ? 'Linux computer' : 'This device';
  return os;
}

/** Six digits from an authenticator app, or a recovery code. */
function CodeInput({ recovery, value, onChange, autoFocus }) {
  const id = useId();
  return (
    <label htmlFor={id}>{recovery ? 'Recovery code' : '6-digit code from your authenticator app'}
      <input id={id} className={recovery ? '' : 'tf-code'} required autoFocus={autoFocus} value={value}
        inputMode={recovery ? 'text' : 'numeric'} autoComplete="one-time-code" spellCheck={false}
        maxLength={recovery ? 20 : 7} pattern={recovery ? undefined : '\\s*\\d{3}\\s?\\d{3}\\s*'}
        placeholder={recovery ? 'abcde-12345' : '123 456'} onChange={e => onChange(e.target.value)} />
    </label>
  );
}

/**
 * The second step of signing in (or confirming it's you): a passkey, a code from the app, or a recovery code.
 * {methods} says which this person has; {send(body)} posts the choice and resolves when it worked;
 * {passkeyOptions()} fetches a passkey challenge.
 */
export function SecondStep({ methods, send, passkeyOptions, autoPasskey = false, onCancel, cancelLabel = 'Cancel' }) {
  const [mode, setMode] = useState(methods.passkey && passkeysSupported() ? 'passkey' : methods.totp ? 'totp' : 'recovery');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const tried = useRef(false);

  const run = async fn => {
    setBusy(true);
    setErr('');
    try { await fn(); } catch (e) { setErr(e.code ? e.message : passkeyError(e)); } finally { setBusy(false); }
  };
  const withPasskey = () => run(async () => send({ method: 'passkey', credential: await signWithPasskey(await passkeyOptions()) }));
  const withCode = e => {
    e.preventDefault();
    run(async () => send({ method: mode, code }));
  };
  useEffect(() => {
    // Offer the passkey straight away when it is the main way in (the browser still asks the person first).
    if (autoPasskey && mode === 'passkey' && !tried.current) { tried.current = true; withPasskey(); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const others = [
    methods.passkey && passkeysSupported() && mode !== 'passkey' && ['passkey', 'Use a passkey instead'],
    methods.totp && mode !== 'totp' && ['totp', 'Use your authenticator app'],
    methods.recovery && mode !== 'recovery' && ['recovery', 'Use a recovery code'],
  ].filter(Boolean);

  return (
    <div className="tf-step">
      {mode === 'passkey' ? (
        <>
          <p className="small muted">Use the fingerprint, face, PIN or security key you set up for CourtHub.</p>
          <button type="button" className="primary" disabled={busy} onClick={withPasskey}>{busy ? 'Waiting for your passkey…' : 'Use my passkey'}</button>
        </>
      ) : (
        <form className="form" onSubmit={withCode}>
          {mode === 'recovery' && <p className="small muted">Each recovery code works once. You saved them when you set up two-factor sign-in.</p>}
          <CodeInput recovery={mode === 'recovery'} value={code} onChange={setCode} autoFocus />
          <button className="primary" disabled={busy}>{busy ? 'Checking…' : 'Continue'}</button>
        </form>
      )}
      <FormError>{err}</FormError>
      <div className="tf-others">
        {others.map(([m, l]) => <button key={m} type="button" className="link-btn" onClick={() => { setMode(m); setCode(''); setErr(''); }}>{l}</button>)}
        {onCancel && <button type="button" className="link-btn" onClick={onCancel}>{cancelLabel}</button>}
      </div>
    </div>
  );
}

/** After a correct password (or reset link) when two-factor is on. */
export function SignInSecondStep({ step, onDone, onCancel }) {
  return (
    <AuthCard title="Confirm it's you" sub={`${step.name ? `${step.name}, your` : 'Your'} account has two-factor sign-in. This step expires in 5 minutes.`}>
      <SecondStep methods={step.methods} autoPasskey onCancel={onCancel} cancelLabel="Start again"
        passkeyOptions={() => api('/auth/mfa/passkey-options', { method: 'POST', body: { mfaToken: step.mfaToken } })}
        send={async body => {
          const r = await api('/auth/mfa/verify', { method: 'POST', body: { ...body, mfaToken: step.mfaToken } });
          await onDone(r);
        }} />
    </AuthCard>
  );
}

/** Shows new recovery codes once, with copy and download, and asks the person to confirm they saved them. */
export function RecoveryCodes({ codes, onDone, doneLabel = 'Continue' }) {
  const { toast } = useApp();
  const [saved, setSaved] = useState(false);
  const text = `CourtHub recovery codes\nEach code works once. Keep them somewhere safe, away from your phone.\n\n${codes.join('\n')}\n`;
  const copy = () => navigator.clipboard.writeText(text).then(() => toast('Recovery codes copied'), () => toast('Copy did not work; download them instead', true));
  const download = () => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
    a.download = 'courthub-recovery-codes.txt';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  return (
    <div className="tf-codes">
      <p className="small">If you lose your passkey and phone, each of these codes gets you in once. <b>They are shown only now.</b></p>
      <ol className="tf-code-list" aria-label="Recovery codes">{codes.map(c => <li key={c}><code>{c}</code></li>)}</ol>
      <div className="row">
        <button type="button" onClick={copy}>Copy</button>
        <button type="button" onClick={download}>Download .txt</button>
        <button type="button" onClick={() => window.print()}>Print</button>
      </div>
      <label className="tf-check"><input type="checkbox" checked={saved} onChange={e => setSaved(e.target.checked)} /> I have saved these codes somewhere safe</label>
      <button type="button" className="primary" disabled={!saved} onClick={onDone}>{doneLabel}</button>
    </div>
  );
}

/** Adds an authenticator app: QR code (and the key to type in), then a code from the app. */
function AddApp({ onAdded, onCancel }) {
  const [start, setStart] = useState(null);
  const [qr, setQr] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  useEffect(() => {
    let live = true;
    api('/auth/mfa/totp/start', { method: 'POST' }).then(s => {
      if (!live) return;
      setStart(s);
      QRCode.toDataURL(s.uri, { margin: 1, width: 220 }).then(u => live && setQr(u));
    }, e => setErr(e.message));
    return () => { live = false; };
  }, []);
  const confirm = async e => {
    e.preventDefault();
    setBusy(true);
    setErr('');
    try { onAdded(await api('/auth/mfa/totp/confirm', { method: 'POST', body: { code } })); } catch (x) { setErr(x.message); } finally { setBusy(false); }
  };
  return (
    <form className="form tf-app" onSubmit={confirm}>
      <ol className="tf-steps">
        <li>Open an authenticator app on your phone (Google Authenticator, Microsoft Authenticator, Authy, 1Password…).</li>
        <li>Scan this code, or type the key.
          <div className="tf-qr">
            {qr ? <img src={qr} width="180" height="180" alt="QR code to add CourtHub to your authenticator app" /> : <div className="tf-qr-wait">{err ? '' : 'Loading…'}</div>}
            {start && <code className="tf-key" aria-label="Key to type into the app">{start.secret.match(/.{1,4}/g).join(' ')}</code>}
          </div>
        </li>
        <li>Type the 6-digit code it shows.</li>
      </ol>
      <CodeInput value={code} onChange={setCode} />
      <FormError>{err}</FormError>
      <div className="row">
        <button className="primary" disabled={busy || !start}>{busy ? 'Checking…' : 'Add the app'}</button>
        {onCancel && <button type="button" onClick={onCancel}>Cancel</button>}
      </div>
    </form>
  );
}

/** Adds a passkey on this device. Resolves with the server's reply. */
async function addPasskey(name) {
  const credential = await createPasskey(await api('/auth/mfa/passkey/options', { method: 'POST' }));
  return api('/auth/mfa/passkey/finish', { method: 'POST', body: { name, credential } });
}

/** Full-page gate: a platform owner without two-factor must set it up before anything else. */
export function MfaSetup() {
  const { me, refreshMe, signOut } = useApp();
  const [mode, setMode] = useState(null); // null | 'app'
  const [codes, setCodes] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const canPasskey = passkeysSupported();

  const passkey = async () => {
    setBusy(true);
    setErr('');
    try {
      const r = await addPasskey(deviceName());
      setCodes(r.recoveryCodes);
    } catch (e) { setErr(e.code ? e.message : passkeyError(e)); } finally { setBusy(false); }
  };

  if (codes) {
    return (
      <section className="card tf-setup">
        <span className="tf-badge ok" aria-hidden="true"><Icon name="check" /></span>
        <h1>Two-factor sign-in is on</h1>
        <p className="muted small">Other devices were signed out. Last step: save your recovery codes.</p>
        <RecoveryCodes codes={codes} onDone={refreshMe} doneLabel="Open the console" />
      </section>
    );
  }
  return (
    <section className="card tf-setup">
      <span className="tf-badge" aria-hidden="true"><Icon name="shield" /></span>
      <h1>Protect your platform account</h1>
      <p className="muted">You can see and change every business on CourtHub, so a password alone is not enough.
        Add a second step now; it takes about a minute.</p>
      {mode === 'app' ? (
        <AddApp onAdded={r => setCodes(r.recoveryCodes)} onCancel={() => setMode(null)} />
      ) : (
        <div className="tf-choices">
          <button type="button" className="tf-choice rec" disabled={!canPasskey || busy} onClick={passkey}>
            <span className="tf-choice-h">Passkey <span className="pill ok">Recommended</span></span>
            <span className="small muted">{canPasskey ? 'Your fingerprint, face, PIN or a security key. Cannot be phished or guessed.' : 'This browser does not support passkeys.'}</span>
            {busy && <span className="small">Follow your browser's prompt…</span>}
          </button>
          <button type="button" className="tf-choice" disabled={busy} onClick={() => setMode('app')}>
            <span className="tf-choice-h">Authenticator app</span>
            <span className="small muted">A 6-digit code from an app on your phone, such as Google Authenticator.</span>
          </button>
        </div>
      )}
      <FormError>{err}</FormError>
      <p className="small muted">Signed in as {me.user.email}. <button type="button" className="link-btn" onClick={signOut}>Sign out</button></p>
    </section>
  );
}

/** For someone without two-factor: their password again. */
function PasswordStep({ send, onCancel }) {
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const submit = async e => {
    e.preventDefault();
    setBusy(true);
    setErr('');
    try { await send({ method: 'password', password }); } catch (x) { setErr(x.message); setPassword(''); } finally { setBusy(false); }
  };
  return (
    <form className="form" onSubmit={submit}>
      <label>Your password<PasswordInput autoFocus required autoComplete="current-password" value={password} onChange={e => setPassword(e.target.value)} /></label>
      <FormError>{err}</FormError>
      <div className="ask-btns">
        <button type="button" onClick={onCancel}>Cancel</button>
        <button className="primary" disabled={busy}>{busy ? 'Checking…' : 'Continue'}</button>
      </div>
    </form>
  );
}

/**
 * The "Confirm it's you" dialog. Any request that answers REAUTH_REQUIRED opens it (see lib.js), and is sent again
 * once confirmed.
 */
export function ReauthHost() {
  const [pending, setPending] = useState(null); // { resolve, reject, methods }
  const id = useId();
  useEffect(() => {
    let open = null; // several requests at once share one dialog
    setReauth(() => {
      if (open) return open;
      open = api('/auth/me').then(me => new Promise((resolve, reject) => {
        setPending({ resolve, reject, methods: me?.mfa || {}, password: !me?.user?.mfaEnabled });
      })).finally(() => { open = null; setPending(null); });
      return open;
    });
    return () => setReauth(null);
  }, []);
  if (!pending) return null;
  const cancel = () => pending.reject(new Error('cancelled'));
  const send = async body => { await api('/auth/mfa/confirm', { method: 'POST', body, retried: true }); pending.resolve(); };
  return (
    <div className="modal" onClick={e => e.target === e.currentTarget && cancel()}>
      <div className="card tf-dialog" role="dialog" aria-modal="true" aria-labelledby={`${id}-h`}>
        <h2 id={`${id}-h`}>Confirm it's you</h2>
        <p className="small muted">This is a sensitive change, so we check first. We won't ask again for 15 minutes.</p>
        {pending.password ? <PasswordStep send={send} onCancel={cancel} /> : <SecondStep methods={pending.methods} onCancel={cancel}
          passkeyOptions={() => api('/auth/mfa/confirm/options', { method: 'POST', retried: true })}
          send={send} />}
      </div>
    </div>
  );
}

/** Your own two-factor methods: platform owners must have it, business owners and managers may (and can turn it off). */
export function TwoFactorSettings() {
  const { me, refreshMe, toast } = useApp();
  const must = me.user.role === 'platform_admin';
  const [s, setS] = useState(null);
  const [error, setError] = useState(null);
  const [adding, setAdding] = useState(null); // 'app'
  const [codes, setCodes] = useState(null);
  const [busy, setBusy] = useState(false);
  const load = () => api('/auth/mfa').then(d => { setS(d); setError(null); }, setError);
  useEffect(() => { load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  if (!s) return <section className="card"><h3>Two-factor sign-in</h3><Wait error={error} retry={load} /></section>;
  const on = !!s.enabledAt;
  const ways = s.passkeys.length + (s.totp ? 1 : 0);
  const last = !must && ways === 1 ? ' It is your only method, so two-factor sign-in turns off and a password alone will be enough.' : '';

  const act = async (fn, msg) => {
    setBusy(true);
    try {
      const r = await fn();
      if (r?.recoveryCodes) setCodes(r.recoveryCodes);
      if (msg) toast(msg);
      await Promise.all([load(), refreshMe()]);
    } catch (e) {
      if (e.message !== 'cancelled') toast(e.code ? e.message : passkeyError(e), true);
    } finally { setBusy(false); }
  };
  // Changes here need two-factor confirmed in the last 15 minutes: the request asks for it if needed.
  const newPasskey = async () => {
    const name = await ask('Name this passkey so you can recognise it later', 'Continue', { title: 'Name this passkey', input: deviceName() });
    if (name !== null) act(() => addPasskey(name || deviceName()), 'Passkey added');
  };
  const removePasskey = async p => await ask(`Remove the passkey "${p.name}"? It will no longer sign you in.${last}`, 'Remove')
    && act(() => api(`/auth/mfa/passkeys/${p.id}`, { method: 'DELETE' }), 'Passkey removed');
  const removeApp = async () => await ask(`Remove your authenticator app? Its codes will no longer sign you in.${last}`, 'Remove')
    && act(() => api('/auth/mfa/totp', { method: 'DELETE' }), 'Authenticator app removed');
  const newCodes = async () => await ask('Make 10 new recovery codes? The old ones stop working.', 'Make new codes', { danger: false })
    && act(() => api('/auth/mfa/recovery-codes', { method: 'POST' }));

  return (
    <section className="card tf-settings">
      <h3>Two-factor sign-in <span className={`pill ${on ? 'ok' : ''}`}>{on ? 'On' : 'Off'}</span></h3>
      {!on ? <p className="small muted">Ask for a second step after your password, so a stolen password is not enough to reach your sales and payment details. Takes about a minute.</p>
        : <p className="small muted">On since {new Date(s.enabledAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}. Keep at least two ways in, such as a passkey and an app.</p>}
      {codes ? (
        <RecoveryCodes codes={codes} onDone={() => setCodes(null)} doneLabel="Done" />
      ) : adding === 'app' ? (
        <AddApp onAdded={r => { setAdding(null); if (r.recoveryCodes) setCodes(r.recoveryCodes); refreshMe(); toast(s.totp ? 'Authenticator app replaced' : 'Authenticator app added'); load(); }} onCancel={() => setAdding(null)} />
      ) : (
        <ul className="tf-methods">
          {s.passkeys.map(p => (
            <li key={p.id}>
              <span><b>{p.name}</b><span className="small muted">Passkey · {p.lastUsedAt ? `used ${ago(p.lastUsedAt)}` : `added ${ago(p.createdAt)}`}</span></span>
              <button className="ghost sm danger" disabled={busy} onClick={() => removePasskey(p)}>Remove</button>
            </li>
          ))}
          <li>
            <span><b>Authenticator app</b><span className="small muted">{s.totp ? 'Set up' : 'Not set up'}</span></span>
            <span className="row">
              <button className="ghost sm" disabled={busy} onClick={() => setAdding('app')}>{s.totp ? 'Replace' : 'Set up'}</button>
              {s.totp && <button className="ghost sm danger" disabled={busy} onClick={removeApp}>Remove</button>}
            </span>
          </li>
          {on && <li>
            <span><b>Recovery codes</b><span className={`small ${s.recoveryLeft <= 3 ? 'warn-text' : 'muted'}`}>{s.recoveryLeft} of 10 left</span></span>
            <button className="ghost sm" disabled={busy} onClick={newCodes}>Make new codes</button>
          </li>}
        </ul>
      )}
      {!codes && !adding && passkeysSupported() && <button disabled={busy} onClick={newPasskey}>Add a passkey on this device</button>}
    </section>
  );
}
