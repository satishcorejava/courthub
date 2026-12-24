import { useState } from 'react';
import { useApp } from '../../app-context.jsx';
import { useAction, useData } from '../../hooks.js';
import { api, money, razorpayCheckout } from '../../lib.js';
import { AddOns, useOnAddOnPaid } from '../../features.jsx';
import { Meter } from '../PlatformFeatures.jsx';
import TableWrap from '../../components/TableWrap.jsx';
import { ask, Wait } from '../../ui.jsx';

const LIMIT_TEXT = [['maxStalls', 'stalls or stations'], ['maxStaff', 'staff accounts'], ['maxTables', 'tables'], ['maxItems', 'menu items'],
  ['maxMessages', 'SMS / WhatsApp a month']];
/** "Up to 3 stalls or stations · 10 staff accounts …", or "No limits". */
const limitsLine = p => {
  const parts = LIMIT_TEXT.filter(([f]) => p[f] != null && !(f === 'maxStalls' && p[f] >= 999)).map(([f, l]) => `${Number(p[f]).toLocaleString()} ${l}`);
  return parts.length ? `Up to ${parts.join(' · ')}` : 'No usage limits';
};

const STATUS = {
  trialing: ['Free trial', 'info'], authenticated: ['Subscribed', 'ok'], active: ['Active', 'ok'], past_due: ['Payment failed', 'warn'],
  halted: ['Payments stopped', 'bad'], cancelled: ['Cancelled', ''], manual: ['Billed by invoice', ''],
};
const day = iso => (iso ? new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' }) : '');

/** Plan and subscription: UPI AutoPay or card mandate through Razorpay, plan changes, cancel, payment history. */
export default function Billing() {
  const { toast, refreshMe } = useApp();
  const [d, reload, error] = useData('/admin/billing');
  const [mock, setMock] = useState(null); // development stand-in for Razorpay's window
  const [busy, setBusy] = useState(false);
  const act = useAction();
  useOnAddOnPaid(reload); // add-on payments join the history straight away

  const finish = async payload => {
    await api('/admin/billing/confirm', { method: 'POST', body: payload });
    setMock(null);
    toast('Subscription set up. Thank you!');
    await Promise.all([reload(), refreshMe()]);
  };

  const subscribe = act(async planId => {
    setBusy(true);
    try {
      const { checkout: c } = await api('/admin/billing/subscribe', { method: 'POST', body: { planId } });
      if (c.provider !== 'razorpay') return setMock(c);
      const r = await razorpayCheckout({ key: c.keyId, subscription_id: c.subscriptionId, name: c.name, description: c.description, prefill: c.prefill });
      if (r) await finish(r);
    } finally {
      setBusy(false);
    }
  });
  const changePlan = act(async plan => {
    if (!await ask(`Switch to ${plan.name} at ${money(plan.priceCents, plan.currency)} a month?`, 'Switch plan', { danger: false })) return;
    await api('/admin/billing/change-plan', { method: 'POST', body: { planId: plan.id } });
    toast(`Now on ${plan.name}`);
    await Promise.all([reload(), refreshMe()]);
  });
  const cancel = act(async () => {
    if (!await ask('Cancel the subscription? You will not be charged again.', 'Cancel subscription', { cancel: 'Keep it' })) return;
    await api('/admin/billing/cancel', { method: 'POST' });
    toast('Subscription cancelled');
    await Promise.all([reload(), refreshMe()]);
  });

  if (!d) return <Wait error={error} retry={reload} />;
  const s = d.state;
  const [label, pill] = STATUS[s.status] || [s.status, ''];
  const current = d.plans.find(p => p.id === d.planId);
  const subscribed = d.subscription.subscribed;
  const canSubscribe = d.provider !== 'none' && !subscribed && s.status !== 'manual';

  return (
    <>
      <div className="card">
        <div className="row between"><h3>Your plan</h3><span className={`pill ${pill}`}>{label}</span></div>
        {current && <p><b>{current.name}</b> · {money(current.priceCents, current.currency)} a month</p>}
        {s.message && <div className={`banner ${s.level === 'locked' ? 'bad' : s.level === 'warn' ? 'warn' : 'info'}`}>{s.message}</div>}
        {subscribed && d.subscription.currentPeriodEnd && <p className="small muted">Next payment around {day(d.subscription.currentPeriodEnd)}.</p>}
        {d.provider === 'mock' && <p className="small muted">Development mode: subscribing uses a test window and nothing is charged.</p>}
        {d.provider === 'none' && <p className="small muted">Online subscriptions are not switched on for this platform; your plan is billed by invoice.</p>}
        {subscribed && <button className="danger" onClick={cancel}>Cancel subscription</button>}
      </div>

      {d.usage && (
        <section className="card usage" aria-labelledby="usage-h">
          <h3 id="usage-h">Usage</h3>
          <ul>
            {d.usage.map(u => (
              <li key={u.key}>
                <span className="grow">{u.label}{u.custom && <span className="small muted"> · set for you by CourtHub</span>}</span>
                <Meter u={u} />
              </li>
            ))}
          </ul>
          {d.usage.some(u => u.limit != null && u.used >= u.limit) && (
            <p className="small banner warn">You have reached a limit. Nothing is removed, but you cannot add more until you move to a bigger plan below or ask CourtHub for more.</p>
          )}
        </section>
      )}

      <AddOns />

      <div className="plans">
        {d.plans.map(p => {
          const isCurrent = p.id === d.planId;
          const tooSmall = p.over?.length > 0;
          return (
            <div key={p.id} className={`card plan${isCurrent ? ' current' : ''}`}>
              <h3>{p.name}</h3>
              <div className="price">{money(p.priceCents, p.currency)}<span className="small muted"> / month</span></div>
              <p className="small muted">{limitsLine(p)}</p>
              <ul className="small">{p.features.map(f => <li key={f}>{f}</li>)}</ul>
              {tooSmall ? <p className="small muted">Too small: {p.over.map(o => `you have ${o.used} ${o.label.toLowerCase()} (allows ${o.limit})`).join('; ')}.</p>
                : canSubscribe ? <button className={isCurrent ? 'primary' : ''} disabled={busy} onClick={() => subscribe(p.id)}>{busy ? 'Opening…' : `Subscribe to ${p.name}`}</button>
                  : isCurrent ? <span className="pill ok">Current plan</span>
                    : (subscribed || s.status === 'trialing') ? <button onClick={() => changePlan(p)}>Switch to {p.name}</button> : null}
            </div>
          );
        })}
      </div>

      <div className="card">
        <h3>Payment history</h3>
        <TableWrap><table>
          <thead><tr><th>Date</th><th>For</th><th className="num">Amount</th><th>Payment ID</th></tr></thead>
          <tbody>
            {d.invoices.length === 0 && <tr><td colSpan={4} className="muted">No payments yet</td></tr>}
            {d.invoices.map(i => (
              <tr key={i.paymentId}><td>{day(i.paidAt)}</td><td>{i.feature ? `${i.featureName} add-on · ${i.months} month${i.months > 1 ? 's' : ''}` : i.planName || i.planId}</td>
                <td className="num">{money(i.amountCents, i.currency)}</td><td><code>{i.paymentId}</code></td></tr>
            ))}
          </tbody>
        </table></TableWrap>
      </div>

      {mock && (
        <div className="modal" onClick={e => e.target === e.currentTarget && setMock(null)}>
          <div className="card">
            <h2>Test subscription</h2>
            <p><b>{money(mock.amountCents, mock.currency)}</b> a month: {mock.description}</p>
            <p className="small muted">{mock.firstChargeAt ? `First charge on ${day(mock.firstChargeAt)}, when the free trial ends. ` : ''}
              Development stand-in for Razorpay's UPI AutoPay / card window. Nothing is charged.</p>
            <div className="row">
              <button className="primary" onClick={() => finish({ mockResult: 'success' }).catch(e => toast(e.message, true))}>Authorise (test)</button>
              <button onClick={() => finish({ mockResult: 'failed' }).catch(e => toast(e.message, true))}>Simulate failure</button>
              <button onClick={() => setMock(null)}>Cancel</button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
