import { useState } from 'react';
import { useApp } from '../app-context.jsx';
import { useAction, useData } from '../hooks.js';
import { ago, api } from '../lib.js';
import { ChangePassword } from './Account.jsx';
import { TwoFactorSettings } from '../twofactor.jsx';
import { ask, Wait } from '../ui.jsx';

/** Who can run the platform: one account per person, invited by email, never fewer than one. */
export default function PlatformOwners() {
  const { toast } = useApp();
  const [d, reload, error, setD] = useData('/platform/owners');
  const act = useAction();
  const [form, setForm] = useState({ name: '', email: '' });
  const [busy, setBusy] = useState(null);
  if (!d) return <Wait error={error} retry={reload} />;
  const active = d.owners.filter(o => o.isActive).length;

  const call = (key, fn) => act(async () => {
    setBusy(key);
    try { await fn(); } finally { setBusy(null); }
  })();
  const invite = e => {
    e.preventDefault();
    call('invite', async () => {
      setD(await api('/platform/owners', { method: 'POST', body: form }));
      toast(`Invitation sent to ${form.email}. The link works for ${d.inviteHours} hours.`);
      setForm({ name: '', email: '' });
    });
  };
  const resend = o => call(o.id, async () => {
    setD(await api(`/platform/owners/${o.id}/resend`, { method: 'POST' }));
    toast(`A new link was sent to ${o.email}. The old one no longer works.`);
  });
  const resetTwoFactor = async o => {
    if (!await ask(`Reset ${o.name}'s two-factor sign-in? Their passkeys, authenticator app and recovery codes stop working, they are signed out, `
      + 'and they set it up again at their next sign-in. Only do this if you have checked with them, for example by phone.', 'Reset two-factor')) return;
    call(o.id, async () => {
      setD(await api(`/platform/owners/${o.id}/reset-two-factor`, { method: 'POST' }));
      toast(`${o.name}'s two-factor sign-in was reset`);
    });
  };
  const setActive = async (o, on) => {
    if (!on && !await ask(`Switch off ${o.name}? They are signed out at once and cannot sign in until switched back on.`, 'Switch off')) return;
    call(o.id, async () => {
      setD(await api(`/platform/owners/${o.id}/active`, { method: 'POST', body: { active: on } }));
      toast(on ? `${o.name} can sign in again` : `${o.name} is switched off and signed out`);
    });
  };

  return (
    <div className="owners">
      <section className="card">
        <h3>Platform owners</h3>
        <p className="small muted">Platform owners can see and change every business. Give each person their own account; never share one.
          {active < 2 && <strong> Add a second owner, so one of you can always let the other back in.</strong>}</p>
        <ul className="owner-list">
          {d.owners.map(o => {
            const me = o.id === d.me;
            const state = !o.isActive ? ['', 'Switched off'] : o.locked ? ['bad', 'Locked 15 min'] : o.invited ? ['warn', 'Invited'] : ['ok', 'Active'];
            return (
              <li key={o.id} className={o.isActive ? '' : 'off'}>
                <div className="owner-who">
                  <strong>{o.name}{me && <span className="muted"> (you)</span>}</strong>
                  <span className="small muted">{o.email}</span>
                  <span className="small muted">
                    {o.invited ? 'Has not chosen a password yet' : o.lastLoginAt ? `Last signed in ${ago(o.lastLoginAt)}` : 'Not signed in yet'}
                    {o.invitedBy && ` · added by ${o.invitedBy}`}
                  </span>
                  {!o.invited && o.isActive && (
                    <span className={`small ${o.mfa ? 'muted' : 'warn-text'}`}>
                      {o.mfa ? `Two-factor: ${[o.passkeys > 0 && `${o.passkeys} passkey${o.passkeys > 1 ? 's' : ''}`, o.totp && 'authenticator app'].filter(Boolean).join(' + ')}`
                        : 'Two-factor not set up yet (asked at next sign-in)'}
                    </span>
                  )}
                </div>
                <span className={`pill ${state[0]}`}>{state[1]}</span>
                <div className="owner-acts">
                  {o.isActive && o.invited && <button className="ghost sm" disabled={busy === o.id} onClick={() => resend(o)}>Send link again</button>}
                  {!me && o.isActive && o.mfa && <button className="ghost sm" disabled={busy === o.id} onClick={() => resetTwoFactor(o)}>Reset two-factor</button>}
                  {!me && (o.isActive
                    ? <button className="ghost sm danger" disabled={busy === o.id || active <= 1} title={active <= 1 ? 'The last platform owner cannot be switched off' : undefined}
                        onClick={() => setActive(o, false)}>Switch off</button>
                    : <button className="ghost sm" disabled={busy === o.id} onClick={() => setActive(o, true)}>Switch on</button>)}
                </div>
              </li>
            );
          })}
        </ul>
        <form className="owner-invite" onSubmit={invite}>
          <h4>Add a platform owner</h4>
          <div className="owner-fields">
            <label>Name<input required maxLength={80} autoComplete="off" value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} /></label>
            <label>Their own email<input type="email" required autoComplete="off" value={form.email} onChange={e => setForm({ ...form, email: e.target.value })} /></label>
            <button className="primary" disabled={busy === 'invite'}>{busy === 'invite' ? 'Sending…' : 'Send invitation'}</button>
          </div>
          <p className="small muted">They get an email to choose their own password ({d.minLength}+ characters); you never see or send one.
            The link works for {d.inviteHours} hours. Every other owner is emailed when someone is added or switched off.</p>
        </form>
      </section>

      <div className="owners-side">
        <TwoFactorSettings />
        <ChangePassword />
        <section className="card">
          <h3>If every owner is locked out</h3>
          <p className="small muted">If someone loses their passkeys and phone, another owner can reset their two-factor here. If nobody can get in,
            someone with access to the server runs this once, next to the running app. It prints a 30-minute link to choose a new password,
            removes that account's two-factor (set it up again after signing in), signs it out everywhere and tells the other owners:</p>
          <pre className="owner-cmd">java -jar courthub.jar --break-glass=you@yourcompany.com</pre>
          <p className="small muted">Nothing on this website can do that, so someone who only has an owner's email cannot use it.</p>
        </section>
      </div>
    </div>
  );
}
