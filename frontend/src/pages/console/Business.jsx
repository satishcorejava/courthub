import { useState } from 'react';
import { Link, useParams } from 'react-router';
import { useApp } from '../../app-context.jsx';
import { useAction, useData } from '../../hooks.js';
import { ago, api, money, terms } from '../../lib.js';
import { FeaturesPanel } from '../PlatformFeatures.jsx';
import { Log } from './Activity.jsx';
import { daysTo, STATES, stateOf } from './state.js';
import { ask, Wait } from '../../ui.jsx';

const day = iso => (iso ? new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '');
const BILLED = { manual: 'By invoice', trialing: 'Free trial', authenticated: 'Subscribed, first payment due when the trial ends', active: 'Subscription',
  past_due: 'Subscription, last payment failed', halted: 'Subscription stopped after failed payments', cancelled: 'Subscription cancelled' };

/** One business: plan and billing, entitlements and limits, the people who manage it, and everything the platform changed. */
export default function Business() {
  const { id } = useParams();
  const { toast } = useApp();
  const act = useAction();
  const [d, reload, error] = useData(`/platform/tenants/${id}`);
  const [ver, setVer] = useState(0); // reloads entitlements after a plan change
  if (!d) return <><p><Link to="/console/businesses">← Businesses</Link></p><Wait error={error} retry={reload} /></>;
  const t = d.tenant;
  const [label, pill] = STATES[stateOf(t)];
  const patch = async (body, msg) => {
    await api(`/platform/tenants/${id}`, { method: 'PATCH', body });
    toast(msg);
    await reload();
    setVer(v => v + 1);
  };
  const sendLink = act(async m => {
    if (!await ask(`Email ${m.email} a link to choose a new password? It works for 1 hour. Their current password keeps working until they use it.`, 'Send link', { danger: false })) return;
    await api(`/platform/tenants/${id}/managers/${m.id}/sign-in-link`, { method: 'POST' });
    toast(`Link sent to ${m.email}`);
    reload();
  });

  return (
    <>
      <Link className="con-back" to="/console/businesses">← Businesses</Link>
      <div className="page-head"><div><h1>{t.name} <span className={`pill ${pill}`}>{label}</span></h1>
        <p className="muted small">{[terms(t.businessType).Place, t.location, `joined ${day(t.createdAt)}`, t.signupSource === 'self' && 'signed up themselves'].filter(Boolean).join(' · ')}</p></div>
        <a className="btn" href={`/c/${t.slug}`} target="_blank" rel="noreferrer">Open its menu ↗</a></div>

      <div className="grid g-kpi">
        {[['Orders in 30 days', Number(t.orders30d).toLocaleString(), t.lastOrderAt ? `last one ${ago(t.lastOrderAt)}` : 'none yet'], ['All orders', Number(t.orderCount).toLocaleString(), ''],
          ['All sales', money(Number(t.gmvCents), t.currency), '']].map(([l, v, s]) => <div className="card kpi" key={l}><div className="l">{l}</div><div className="v">{v}</div>{s && <div className="small muted">{s}</div>}</div>)}
      </div>

      <div className="con-cols mt">
        <div className="con-main">
          <section className="card" aria-labelledby="ent-h"><h3 id="ent-h">Entitlements</h3>
            <p className="small muted">What this business can use, where each one comes from, and how much of its limits it uses.</p>
            <FeaturesPanel key={ver} tenantId={id} onChanged={reload} /></section>
          <section className="card" aria-labelledby="act-h"><h3 id="act-h">What we changed</h3><Log rows={d.activity} plain /></section>
        </div>
        <div className="con-side">
          <PlanCard d={d} patch={patch} />
          <Details key={`${t.name}|${t.location}`} t={t} patch={patch} />
          <section className="card" aria-labelledby="mgr-h"><h3 id="mgr-h">Managers</h3>
            <ul className="con-list">
              {d.managers.map(m => (
                <li key={m.id} className="row between"><span className="grow"><b>{m.name}</b><span className="small muted">{m.email}{m.isActive ? '' : ' · switched off'}{m.emailVerified ? '' : ' · email not confirmed'}</span></span>
                  {m.isActive && <button className="sm" onClick={() => sendLink(m)} aria-label={`Send ${m.name} a password link`}>Send password link</button>}</li>
              ))}
            </ul>
          </section>
          {d.invoices.length > 0 && <section className="card" aria-labelledby="inv-h"><h3 id="inv-h">Payments to CourtHub</h3>
            <ul className="con-list">{d.invoices.map(i => (
              <li key={i.paymentId} className="row between"><span className="grow"><b>{i.featureName || d.plans.find(p => p.id === i.planId)?.name || i.planId}</b><span className="small muted">{day(i.paidAt)}{i.months ? ` · ${i.months} month${i.months > 1 ? 's' : ''}` : ''}</span></span>
                <span className="num">{money(Number(i.amountCents), i.currency)}</span></li>))}</ul></section>}
          <Suspend t={t} patch={patch} />
        </div>
      </div>
    </>
  );
}

/** The plan, how it is billed and the trial. Changing plan shows what is gained and lost first. */
function PlanCard({ d, patch }) {
  const act = useAction();
  const t = d.tenant;
  const cur = d.plans.find(p => p.id === t.planId);
  const [to, setTo] = useState('');
  const [cat] = useData(to ? '/platform/catalog' : null);
  const [busy, setBusy] = useState(false);
  const next = d.plans.find(p => p.id === to);
  const inc = id => cat?.plans.find(p => p.id === id)?.includes || [];
  const names = keys => keys.map(k => cat.features.find(f => f.key === k)?.name).join(', ');
  const lost = cat && to ? inc(t.planId).filter(k => !inc(to).includes(k)) : [];
  const won = cat && to ? inc(to).filter(k => !inc(t.planId).includes(k)) : [];
  const run = (body, msg) => act(async () => { setBusy(true); try { await patch(body, msg); setTo(''); } finally { setBusy(false); } })();
  const trial = t.billingStatus === 'trialing' && t.trialEndsAt;
  const left = trial ? daysTo(t.trialEndsAt) : 0;
  return (
    <section className="card form" aria-labelledby="plan-h"><h3 id="plan-h">Plan and billing</h3>
      <dl className="con-dl"><dt>Plan</dt><dd>{cur.name}, {money(cur.priceCents, cur.currency)} a month</dd>
        <dt>Billed</dt><dd>{BILLED[t.billingStatus] || t.billingStatus}</dd>
        {trial && <><dt>Trial</dt><dd>{left > 0 ? `${left} day${left === 1 ? '' : 's'} left, to ${day(t.trialEndsAt)}` : `Ended ${day(t.trialEndsAt)}`}</dd></>}
        {t.currentPeriodEnd && <><dt>Paid to</dt><dd>{day(t.currentPeriodEnd)}</dd></>}</dl>
      <label>Move to another plan<select value={to} onChange={e => setTo(e.target.value)}><option value="">Choose a plan</option>
        {d.plans.filter(p => p.id !== t.planId).map(p => <option key={p.id} value={p.id}>{p.name}: {money(p.priceCents, p.currency)}{p.onSale ? '' : ' (off sale)'}</option>)}</select></label>
      {next && cat && (
        <div className={`banner con-change ${lost.length ? 'warn' : 'info'}`} role="status">
          <ul className="small">
            <li>{money(cur.priceCents, cur.currency)} → <b>{money(next.priceCents, next.currency)}</b> a month</li>
            {won.length > 0 && <li>Gains {names(won)}</li>}
            {lost.length > 0 && <li><b>No longer in the plan: {names(lost)}.</b> These stop at once unless switched on separately.</li>}
          </ul>
          <button className="primary" disabled={busy} onClick={() => run({ planId: to }, `${t.name} is now on ${next.name}`)}>{busy ? 'Changing…' : `Move to ${next.name}`}</button>
        </div>
      )}
      {trial && <button disabled={busy} onClick={() => run({ extendTrialDays: 14 }, 'Trial extended by 14 days')}>Extend the trial by 14 days</button>}
    </section>
  );
}

function Details({ t, patch }) {
  const act = useAction();
  const [f, setF] = useState({ name: t.name, location: t.location });
  const same = f.name === t.name && f.location === t.location;
  return (
    <form className="card form" onSubmit={act(async e => { e.preventDefault(); await patch(f, 'Details saved'); })}><h3>Details</h3>
      <label>Name<input required maxLength={80} value={f.name} onChange={e => setF({ ...f, name: e.target.value })} /></label>
      <label>City or area<input maxLength={120} value={f.location} onChange={e => setF({ ...f, location: e.target.value })} /></label>
      <p className="small muted">Web address: /c/{t.slug}{t.customDomain ? ` and ${t.customDomain}` : ''}. It can't be changed, because printed QR codes use it.</p>
      <button disabled={same}>Save details</button>
    </form>
  );
}

function Suspend({ t, patch }) {
  const act = useAction();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  if (t.status !== 'active') {
    return <section className="card form"><h3>Suspended</h3><p className="small muted">Customers cannot order and staff cannot sign in. Nothing has been deleted.</p>
      <button className="primary" onClick={act(() => patch({ status: 'active' }, `${t.name} is active again`))}>Reactivate</button></section>;
  }
  return (
    <section className="card form"><h3>Suspend</h3>
      {!open ? <><p className="small muted">Stops ordering and staff sign-in until you reactivate it. Nothing is deleted.</p><button className="danger" onClick={() => setOpen(true)}>Suspend {t.name}…</button></> : (
        <form className="form" onSubmit={act(async e => { e.preventDefault(); await patch({ status: 'suspended', reason }, `${t.name} is suspended`); setOpen(false); setReason(''); })}>
          <p className="small"><b>Customers and staff are locked out straight away.</b></p>
          <label>Why (kept in the activity log)<input required autoFocus maxLength={200} placeholder="Unpaid invoice" value={reason} onChange={e => setReason(e.target.value)} /></label>
          <div className="row"><button className="danger">Suspend now</button><button type="button" onClick={() => setOpen(false)}>Cancel</button></div>
        </form>
      )}
    </section>
  );
}
