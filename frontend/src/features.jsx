import { useCallback, useEffect, useId, useRef, useState } from 'react';
import Icon from './components/Icon.jsx';
import { NavLink } from 'react-router';
import { useApp } from './app-context.jsx';
import { api, money, razorpayCheckout } from './lib.js';

/** Pages that show payments (Billing's history) reload when an add-on is paid. */
const paidListeners = new Set();
export function useOnAddOnPaid(fn) {
  useEffect(() => {
    paidListeners.add(fn);
    return () => paidListeners.delete(fn);
  }, [fn]);
}

/** Is a sellable feature on for the signed-in business? Anything not sellable is part of every plan. */
export const has = (me, key) => (me?.tenant?.features || []).includes(key);

/** Every feature with where it comes from (owners only). Shared by every panel on the page, reloaded after a change. */
let cache = null;
const listeners = new Set();
async function load(force) {
  if (!cache || force) cache = api('/admin/features').catch(e => { cache = null; throw e; });
  const d = await cache;
  listeners.forEach(l => l(d));
  return d;
}

export function useFeatures(enabled = true) {
  const [d, setD] = useState(null);
  useEffect(() => {
    if (!enabled) return undefined;
    listeners.add(setD);
    load().then(setD).catch(() => {});
    return () => listeners.delete(setD);
  }, [enabled]);
  const reload = useCallback(() => load(true), []);
  return [d, reload];
}

const day = iso => (iso ? new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '');
const DAY = 86400000;
const daysLeft = iso => Math.max(0, Math.ceil((new Date(iso) - Date.now()) / DAY));
const addMonths = (d, n) => { const x = new Date(d); x.setMonth(x.getMonth() + n); return x; };
/** Ends within a week (a renewal is due soon). */
const endingSoon = f => f.on && f.until && !f.grace && ['paid', 'free', 'trial'].includes(f.source) && daysLeft(f.until) <= 7;

/** Where a feature that is on comes from, as a pill. */
export function SourcePill({ f }) {
  if (f.source === 'plan') return <span className="pill">In your plan</span>;
  if (f.grace) return <span className="pill warn">Ended · on till {day(f.graceUntil)}</span>;
  if (f.source === 'trial') return <span className={`pill ${daysLeft(f.until) <= 3 ? 'warn' : 'info'}`}>Trial · {daysLeft(f.until)} day{daysLeft(f.until) === 1 ? '' : 's'} left</span>;
  if (f.source === 'paid' && f.paidFrom) return <span className="pill ok">Paid from {day(f.paidFrom)}</span>;
  if (f.source === 'paid') return <span className={`pill ${endingSoon(f) ? 'warn' : 'ok'}`}>Paid{f.until ? ` · to ${day(f.until)}` : ''}</span>;
  if (f.source === 'free') return <span className="pill info">Free{f.until ? ` · to ${day(f.until)}` : ''}</span>;
  if (f.source === 'legacy') return <span className="pill info">Kept free</span>;
  if (f.requestedAt) return <span className="pill warn">Requested</span>;
  return null;
}

function useRequest(key) {
  const { toast } = useApp();
  const [, reload] = useFeatures(false);
  const [busy, setBusy] = useState(false);
  const run = async (method, msg) => {
    setBusy(true);
    try {
      await api(`/admin/features/${key}/request`, { method });
      await reload();
      toast(msg);
    } catch (e) {
      toast(e.message, true);
    } finally {
      setBusy(false);
    }
  };
  return {
    busy,
    ask: () => run('POST', 'Request sent. CourtHub will get in touch to switch it on.'),
    cancel: () => run('DELETE', 'Request withdrawn'),
  };
}

/** The ask button, or the request already made. */
export function AskButton({ f, primary }) {
  const { busy, ask, cancel } = useRequest(f.key);
  if (f.requestedAt) {
    return (
      <span className="row">
        <span className="small muted">Asked on {day(f.requestedAt)}. We will be in touch.</span>
        <button className="link-btn small" disabled={busy} onClick={cancel}>Withdraw</button>
      </span>
    );
  }
  return <button className={primary ? 'primary' : 'sm'} disabled={busy} onClick={ask}>{busy ? 'Sending…' : 'Ask to switch it on'}</button>;
}

/**
 * Paying for an add-on: pick 1, 3, 6 or 12 months (a year costs ten), see when it runs to, pay in Razorpay Checkout
 * (UPI, card, net banking). `pending` pays a payment request the platform sent instead. In development a test window
 * stands in for Razorpay.
 */
export function PayDialog({ f, d, pending, onClose }) {
  const { toast, refreshMe } = useApp();
  const [, reload] = useFeatures(false);
  const id = useId();
  const [months, setMonths] = useState(pending?.months || 1);
  const [mock, setMock] = useState(null); // { paymentId, checkout }
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const first = useRef(null);
  useEffect(() => { first.current?.focus(); }, [mock]);
  useEffect(() => {
    const onKey = e => e.key === 'Escape' && !busy && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, onClose]);

  const cur = d.plan.currency;
  const price = t => f.priceCents * t.payFor;
  const total = pending ? Number(pending.amountCents) : price(d.terms.find(t => t.months === months));
  // Paid time starts when time already running (paid, trial or free) ends, so paying early loses nothing.
  const from = f.on && f.until && !f.grace && ['paid', 'trial', 'free'].includes(f.source) && new Date(f.until) > new Date() ? new Date(f.until) : new Date();
  const runsTo = addMonths(from, pending ? pending.months : months);

  const confirm = async (paymentId, payload) => {
    const r = await api(`/admin/addon-payments/${paymentId}/confirm`, { method: 'POST', body: payload });
    const on = r.features.features.find(x => x.key === f.key);
    await Promise.all([reload(), refreshMe(), ...[...paidListeners].map(l => l())]);
    toast(`${f.name} is paid until ${day(on?.until)}. The receipt is in your email.`);
    onClose();
  };
  const pay = async () => {
    setErr('');
    setBusy(true);
    try {
      const r = pending
        ? await api(`/admin/addon-payments/${pending.id}/pay`, { method: 'POST' })
        : await api(`/admin/features/${f.key}/checkout`, { method: 'POST', body: { months } });
      const c = r.checkout;
      if (c.provider !== 'razorpay') { setMock(r); return; }
      const res = await razorpayCheckout({ key: c.keyId, order_id: c.orderId, amount: c.amountCents, currency: c.currency,
        name: c.name, description: c.description, prefill: c.prefill });
      if (res) await confirm(r.paymentId, res);
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  };
  const testPay = async result => {
    setErr('');
    setBusy(true);
    try {
      await confirm(mock.paymentId, { mockResult: result });
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal" onClick={e => e.target === e.currentTarget && !busy && onClose()}>
      <div className="card pay-dialog" role="dialog" aria-modal="true" aria-labelledby={`${id}-h`}>
        <div className="pay-head">
          <span className="pay-icon" aria-hidden="true">{f.icon}</span>
          <div>
            <h2 id={`${id}-h`}>{f.on && f.source === 'paid' ? `Renew ${f.name}` : `Add ${f.name}`}</h2>
            <p className="small muted">{pending ? 'Payment request from CourtHub' : `${money(f.priceCents, cur)} a month · one-time payment, nothing renews by itself`}</p>
          </div>
        </div>
        {mock ? (
          <>
            <p><b>{money(mock.checkout.amountCents, cur)}</b> · {mock.checkout.description}</p>
            <p className="small muted">Development stand-in for Razorpay's payment window. Nothing is charged.</p>
            {err && <p className="pf-err" role="alert">{err}</p>}
            <div className="row">
              <button ref={first} className="primary" disabled={busy} onClick={() => testPay('success')}>{busy ? 'Paying…' : 'Pay (test)'}</button>
              <button disabled={busy} onClick={() => testPay('failed')}>Simulate failure</button>
              <button disabled={busy} onClick={onClose}>Cancel</button>
            </div>
          </>
        ) : (
          <>
            {pending ? (
              <div className="pay-summary">
                <span>{pending.months} month{pending.months > 1 ? 's' : ''}</span><b>{money(total, cur)}</b>
                {pending.note && <span className="small muted wide">{pending.note}</span>}
              </div>
            ) : (
              <fieldset className="pay-terms">
                <legend className="sr-only">How long</legend>
                {d.terms.map((t, i) => (
                  <label key={t.months} className={months === t.months ? 'on' : ''}>
                    <input ref={i === 0 ? first : undefined} type="radio" name={`${id}-m`} checked={months === t.months} onChange={() => setMonths(t.months)} />
                    <span className="pay-term">{t.months === 12 ? '1 year' : `${t.months} month${t.months > 1 ? 's' : ''}`}</span>
                    <b>{money(price(t), cur)}</b>
                    {t.payFor < t.months && <span className="pill ok">{t.months - t.payFor} months free</span>}
                  </label>
                ))}
              </fieldset>
            )}
            <p className="small">
              {from > new Date() ? <>Starts {day(from)}, when your {f.source === 'trial' ? 'trial' : f.source === 'free' ? 'free time' : 'paid time'} ends, and runs</> : 'Switches on straight away and runs'} until <b>{day(runsTo)}</b>.
              {' '}We email you a week before it ends.
            </p>
            {f.requires === 'razorpay' && <p className="small muted">{REQUIRES.razorpay}</p>}
            {err && <p className="pf-err" role="alert">{err}</p>}
            <div className="row">
              <button ref={pending ? first : undefined} className="primary" disabled={busy} onClick={pay}>{busy ? 'Opening…' : `Pay ${money(total, cur)}`}</button>
              <button disabled={busy} onClick={onClose}>Not now</button>
            </div>
            <p className="small muted">UPI, card or net banking through Razorpay. A receipt is emailed and kept under Payment history.</p>
          </>
        )}
      </div>
    </div>
  );
}

/** Try it free, or add it. Falls back to asking CourtHub when online payments are off. */
export function GetIt({ f, d, compact = false }) {
  const { toast, refreshMe } = useApp();
  const [, reload] = useFeatures(false);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!d.canPay) return f.on ? null : <AskButton f={f} primary={!compact} />;
  const canTry = !f.on && !f.trialUsed && !(f.requires && f.requires !== 'razorpay' && !d.features.find(x => x.key === f.requires)?.on);
  const tryIt = async () => {
    setBusy(true);
    try {
      const r = await api(`/admin/features/${f.key}/trial`, { method: 'POST' });
      await Promise.all([reload(), refreshMe()]);
      const on = r.features.find(x => x.key === f.key);
      toast(`${f.name} is on. Your free trial runs until ${day(on?.until)}.`);
    } catch (e) {
      toast(e.message, true);
    } finally {
      setBusy(false);
    }
  };
  const label = f.grace ? `Renew ${f.name}` : f.on && f.source === 'paid' ? 'Renew' : f.on && f.source !== 'legacy' ? `Keep it · ${money(f.priceCents, d.plan.currency)}/mo`
    : `Add · ${money(f.priceCents, d.plan.currency)}/mo`;
  return (
    <span className="row get-it">
      {canTry && <button className={compact ? 'sm' : ''} disabled={busy} onClick={tryIt}>{busy ? 'Starting…' : `Try free for ${d.trialDays} days`}</button>}
      <button className={`${compact ? 'sm ' : ''}${!f.on || f.grace || endingSoon(f) ? 'primary' : ''}`} onClick={() => setOpen(true)}>{label}</button>
      {open && <PayDialog f={f} d={d} onClose={() => setOpen(false)} />}
    </span>
  );
}

const REQUIRES = { table_service: 'Needs table service.', razorpay: 'Needs Razorpay connected (Settings → Payments).' };

/**
 * What a locked feature looks like: what it does, its price, which plans include it, and a way to get it.
 * Staff who are not owners are told to ask their owner. `compact` is a one-line version for inside editors.
 */
export function Upsell({ feature, compact = false }) {
  const { me } = useApp();
  const owner = me?.user?.role === 'court_admin';
  const [d] = useFeatures(owner);
  const f = d?.features.find(x => x.key === feature);
  if (!owner) {
    return (
      <div className={compact ? 'upsell compact' : 'card upsell'}>
        <span className="lock"><Icon name="lock" /></span>
        <div><b>Not part of your plan</b><p className="small muted">Ask your owner to add it under Billing.</p></div>
      </div>
    );
  }
  if (!d) return <div className={compact ? 'upsell compact' : 'card upsell'}><span className="small muted">Loading…</span></div>;
  if (!f) {
    // Taken off sale by CourtHub.
    return (
      <div className={compact ? 'upsell compact' : 'card upsell'}>
        <span className="lock"><Icon name="lock" /></span>
        <div><b>Not part of your plan</b><p className="small muted">This add-on is not offered at the moment.</p></div>
      </div>
    );
  }
  const other = f.plans.filter(p => p !== d.plan.name);
  if (compact) {
    return (
      <div className="upsell compact" role="note">
        <span className="lock"><Icon name="lock" /></span>
        <div className="grow"><b>{f.name}</b> is an add-on · {money(f.priceCents, d.plan.currency)} a month
          {other.length > 0 && <span className="muted"> · in {other.join(', ')}</span>}</div>
        <GetIt f={f} d={d} compact />
      </div>
    );
  }
  return (
    <div className="card upsell">
      <div className="upsell-art" aria-hidden="true">{f.icon}</div>
      <div className="upsell-body">
        <span className="pill warn"><Icon name="lock" /> Add-on</span>
        <h3>{f.name}</h3>
        <p>{f.blurb}</p>
        {REQUIRES[f.requires] && <p className="small muted">{REQUIRES[f.requires]}</p>}
        <div className="upsell-price"><b>{money(f.priceCents, d.plan.currency)}</b><span className="muted"> a month, on top of {d.plan.name}</span></div>
        <div className="row"><GetIt f={f} d={d} /><NavLink className="btn" to="/staff/billing">See all add-ons</NavLink></div>
        {d.canPay && !f.trialUsed && <p className="small muted">The trial is free and stops by itself. Nothing is charged unless you pay.</p>}
        {other.length > 0 && <p className="small muted">Also included in {other.join(' and ')}.</p>}
      </div>
    </div>
  );
}

/** What an add-on card says about its state. */
function addOnState(f) {
  if (f.source === 'legacy') return 'You used this before add-ons started, so it stays free.';
  if (f.grace) return `Paid time ended on ${day(f.until)}. It keeps working until ${day(f.graceUntil)} so nothing stops in the middle of service.`;
  if (f.source === 'trial') return `Free trial until ${day(f.until)}. Add it to keep it; the rest of your trial stays free.`;
  if (f.source === 'paid' && f.paidFrom) return `Your ${f.note && /trial/i.test(f.note) ? 'trial' : 'free time'} runs to ${day(f.paidFrom)}, then paid time runs until ${day(f.until)}.`;
  if (f.source === 'free') return `${f.note ? `${f.note}. ` : ''}${f.until ? `Free until ${day(f.until)}.` : 'Free, no end date.'}`;
  return `Paid until ${day(f.until)}. Renewing early adds the time on to the end.`;
}

/** Billing: what the plan includes, payment requests, anything ending soon, and every add-on with its state. */
export function AddOns() {
  const { toast } = useApp();
  const [d] = useFeatures();
  const [paying, setPaying] = useState(null); // a payment request being paid
  // Back from a payment link (or its email): open that request, or say it is already paid.
  const [linkId] = useState(() => new URLSearchParams(window.location.search).get('pay'));
  useEffect(() => {
    if (!linkId || !d) return;
    window.history.replaceState(null, '', window.location.pathname);
    const w = d.waiting.find(x => x.id === linkId);
    if (w) setPaying(w);
    else api(`/admin/addon-payments/${linkId}`).then(p => toast(p.status === 'paid' ? `Payment received. ${p.featureName} is on.` : 'That payment request is no longer open.', p.status !== 'paid')).catch(() => {});
  }, [linkId, d, toast]);
  if (!d) return null;
  const included = d.features.filter(f => f.source === 'plan');
  const extras = d.features.filter(f => f.source !== 'plan');
  const live = extras.filter(f => f.on);
  const attention = extras.filter(f => f.grace || endingSoon(f));
  const fOf = key => d.features.find(f => f.key === key);
  return (
    <section className="card addons" aria-labelledby="addons-h">
      <div className="row between">
        <h3 id="addons-h">Plan and add-ons</h3>
        {d.addOnMonthlyCents > 0 && <span className="small muted">Paid add-ons: {money(d.addOnMonthlyCents, d.plan.currency)} a month</span>}
      </div>
      <p className="small muted">Ordering page, QR codes, counter billing, kitchen screens, menu and GST bills come with every plan.
        {d.canPay && ` Every add-on can be tried free for ${d.trialDays} days, once.`}</p>

      {d.waiting.length > 0 && (
        <ul className="addon-alerts">
          {d.waiting.map(w => (
            <li key={w.id} className="banner info">
              <span className="grow"><b>Payment request:</b> {w.featureName}, {w.months} month{w.months > 1 ? 's' : ''} · {money(Number(w.amountCents), w.currency)}
                <span className="small muted"> · open until {day(w.expiresAt)}</span></span>
              <button className="sm primary" onClick={() => setPaying(w)}>Pay {money(Number(w.amountCents), w.currency)}</button>
            </li>
          ))}
        </ul>
      )}
      {attention.length > 0 && (
        <ul className="addon-alerts">
          {attention.map(f => (
            <li key={f.key} className="banner warn">
              <span className="grow"><b>{f.name}</b> {f.grace ? `has run out. It stays on until ${day(f.graceUntil)}.`
                : f.source === 'trial' ? `trial ends in ${daysLeft(f.until)} day${daysLeft(f.until) === 1 ? '' : 's'}.` : `ends on ${day(f.until)}.`}</span>
              {d.canPay ? <GetIt f={f} d={d} compact /> : <AskButton f={f} />}
            </li>
          ))}
        </ul>
      )}

      {included.length > 0 && (
        <>
          <h4>In {d.plan.name}</h4>
          <ul className="addon-chips">{included.map(f => <li key={f.key}><span aria-hidden="true">{f.icon}</span> {f.name}</li>)}</ul>
        </>
      )}
      <h4>{live.length ? 'Add-ons' : 'Add-ons you can switch on'}</h4>
      <ul className="addon-grid">
        {extras.map(f => (
          <li key={f.key} className={`addon${f.on ? ' on' : ''}${f.grace || endingSoon(f) ? ' due' : ''}`}>
            <div className="row between nowrap"><b><span aria-hidden="true">{f.icon}</span> {f.name}</b><SourcePill f={f} /></div>
            <p className="small muted">{f.blurb}</p>
            {f.on && <p className="small">{addOnState(f)}</p>}
            {!(f.on && (f.source === 'legacy' || (f.source === 'free' && !f.until))) && (
              <div className="addon-foot">
                {!f.on && <span><b>{money(f.priceCents, d.plan.currency)}</b><span className="small muted"> / month</span></span>}
                <GetIt f={f} d={d} compact />
              </div>
            )}
          </li>
        ))}
      </ul>
      {paying && fOf(paying.feature) && <PayDialog f={fOf(paying.feature)} d={d} pending={paying} onClose={() => setPaying(null)} />}
    </section>
  );
}
