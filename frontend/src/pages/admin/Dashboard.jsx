import { useState } from 'react';
import { Link } from 'react-router';
import { useApp, useLive } from '../../app-context.jsx';
import { useData } from '../../hooks.js';
import { money, store, terms } from '../../lib.js';
import Icon from '../../components/Icon.jsx';
import { Wait } from '../../ui.jsx';

function Checklist({ setup, T, slug, dismissKey, onDismiss }) {
  const LABELS = {
    stalls: T.place === 'restaurant' ? 'Set up your kitchen stations (e.g. Grill, Drinks)' : 'Add your stalls',
    menu: 'Add your menu items and prices',
    branding: 'Add your logo and brand colour',
    payments: 'Connect Razorpay for UPI and card payments (optional: cash works without it)',
    staff: `Create ${T.StallStaff.toLowerCase()} accounts for the kitchen screens (optional)`,
    first_order: 'Place a test order from your ordering page',
  };
  if (store.get(dismissKey, false)) return null;
  const done = setup.steps.filter(s => s.done).length;
  return (
    <div className="card setup">
      <div className="row between">
        <h3>{setup.complete ? 'You are ready to take orders' : 'Get your business ready'}</h3>
        <button className="sm" onClick={onDismiss}>{setup.complete ? 'Close' : 'Hide'}</button>
      </div>
      <div className="small muted mt">{done} of {setup.steps.length} done</div>
      <div className="progress"><div style={{ width: `${(done / setup.steps.length) * 100}%` }} /></div>
      <ul className="checklist">
        {setup.steps.map(s => (
          <li key={s.key} className={s.done ? 'done' : ''}>
            <span className="tick">{s.done && <Icon name="check" />}</span><span className="label">{LABELS[s.key]}</span>
            {!s.done && (s.tab ? <Link className="btn sm" to={`/staff/${s.tab}`}>Open</Link>
              : <a className="btn sm" href={`/c/${slug}`} target="_blank" rel="noopener">Open ordering page</a>)}
          </li>
        ))}
      </ul>
    </div>
  );
}

function Bars({ rows, label, value, fmt }) {
  const max = Math.max(1, ...rows.map(value));
  return rows.map((r, i) => (
    <div className="barrow" key={i}>
      <span className="small">{label(r)}</span>
      <div className="barbg"><div className="barfill" style={{ width: `${(value(r) / max) * 100}%` }} /></div>
      <span className="small" style={{ textAlign: 'right' }}>{fmt(value(r))}</span>
    </div>
  ));
}

export default function Dashboard() {
  const { me } = useApp();
  const t = me.tenant;
  const T = terms(t.businessType);
  const [days, setDays] = useState(() => store.get('ch.days', 30));
  const [d, reload, error] = useData(`/admin/dashboard?days=${days}`);
  const [setup] = useData('/admin/setup');
  const [, rerender] = useState(0);
  useLive('/api/kitchen/events', { order: reload, resync: reload });
  const dismissKey = `ch.setup-dismissed.${t.id}`;
  const m = c => money(Number(c), t.currency);

  if (!d) return <Wait error={error} retry={reload} />;
  // First thing on the page until the business is ready, last once it is.
  const checklist = setup && <Checklist setup={setup} T={T} slug={t.slug} dismissKey={dismissKey} onDismiss={() => { store.set(dismissKey, true); rerender(x => x + 1); }} />;
  return (
    <>
      {!setup?.complete && checklist}
      <div className="page-head">
        <div><h1>Overview</h1><p className="muted small">How {t.name} is doing</p></div>
        <select aria-label="Period" value={days} onChange={e => { setDays(+e.target.value); store.set('ch.days', +e.target.value); }}>
          {[1, 7, 30, 90].map(n => <option key={n} value={n}>{n === 1 ? 'Last 24 hours' : `Last ${n} days`}</option>)}
        </select>
      </div>
      <div className="grid g-kpi">
        {[['Sales', m(d.salesCents)], ['Orders', d.ordersCount], ['Average order', m(d.avgOrderCents)], ['Orders in progress', d.activeOrders]].map(([l, v]) => (
          <div className="card kpi" key={l}><div className="l">{l}</div><div className="v">{v}</div></div>
        ))}
      </div>
      <div className="two mt">
        <div className="card"><h3>Sales by {T.stall}</h3>
          {d.byStall.length ? <Bars rows={d.byStall} label={s => `${s.emoji} ${s.name}`} value={s => Number(s.sales)} fmt={m} /> : <span className="muted">No {T.stalls}</span>}
          {T.place === 'food court' && <p className="small muted">Use this to settle each stall's share (before tax).</p>}
        </div>
        <div className="card"><h3>Top items</h3>
          <table><tbody>
            {d.topItems.length ? d.topItems.map((i, n) => (
              <tr key={i.name}><td>{n + 1}. {i.name}</td><td className="num">{Number(i.qty)} sold</td><td className="num">{m(i.sales)}</td></tr>
            )) : <tr><td className="muted">No sales yet</td></tr>}
          </tbody></table>
        </div>
      </div>
      <div className="card mt"><h3>Sales by day</h3>
        {d.byDay.length ? <Bars rows={d.byDay.slice(-14)} value={x => Number(x.sales)} fmt={m}
          label={x => new Date(`${x.day}T00:00:00Z`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' })} />
          : <span className="muted">No sales in this period</span>}
      </div>
      {setup?.complete && checklist}
    </>
  );
}
