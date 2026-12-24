import { useState } from 'react';
import { Link } from 'react-router';
import { useData } from '../../hooks.js';
import { money } from '../../lib.js';
import BusinessFeatures, { RequestsCard } from '../PlatformFeatures.jsx';
import { Log } from './Activity.jsx';
import { Title } from './Console.jsx';
import { needsAttention, STATES } from './state.js';
import { Wait } from '../../ui.jsx';

/** How the platform is doing, what needs a person, and what changed lately. */
export default function Overview() {
  const [d, reload, error] = useData('/platform/overview');
  const [log, reloadLog, logError] = useData('/platform/activity?limit=8');
  const [feat, setFeat] = useState(null);
  if (!d) return <Wait error={error} retry={reload} />;
  const k = d.kpis, inr = c => money(Number(c), 'INR');
  const attention = needsAttention(d.tenants);
  const most = Math.max(1, ...d.plans.map(p => d.tenants.filter(t => t.planId === p.id).length));

  return (
    <>
      <Title sub="All businesses on CourtHub" actions={<Link className="btn primary" to="/console/businesses/new">Add a business</Link>}>Overview</Title>
      <div className="grid g-kpi">
        {[['Active businesses', k.activeTenants, `${k.tenants} in total`], ['On free trial', k.onTrial, `${k.selfSignups30d} signed up themselves in 30 days`],
          ['Revenue a month', inr(k.mrrCents + k.addOnMrrCents), `${inr(k.mrrCents)} plans, ${inr(k.addOnMrrCents)} add-ons`], ['Orders processed', Number(k.orders).toLocaleString(), `${k.stalls} stalls and stations`]]
          .map(([l, v, s]) => <div className="card kpi" key={l}><div className="l">{l}</div><div className="v">{v}</div><div className="small muted">{s}</div></div>)}
      </div>

      <RequestsCard requests={d.requests} onOpen={(tenantId, focus) => setFeat({ tenantId, focus })} />

      <div className="two mt">
        <section className="card" aria-labelledby="att-h"><h3 id="att-h">Needs attention</h3>
          {attention.length === 0 ? <p className="muted small">Nothing right now. Failed payments and trials that are ending show here.</p> : (
            <ul className="con-list">
              {attention.map(({ tenant: t, state, why }) => (
                <li key={t.id}><Link to={`/console/businesses/${t.id}`}><span className="grow"><b>{t.name}</b><span className="small muted">{why}</span></span>
                  <span className={`pill ${STATES[state][1]}`}>{STATES[state][0]}</span></Link></li>
              ))}
            </ul>
          )}
        </section>
        <section className="card" aria-labelledby="mix-h"><h3 id="mix-h">Businesses by plan</h3>
          {d.plans.map(p => {
            const n = d.tenants.filter(t => t.planId === p.id).length;
            return <div className="barrow" key={p.id}><span>{p.name}</span><div className="barbg"><div className="barfill" style={{ width: `${(n / most) * 100}%` }} /></div><span className="num">{n}</span></div>;
          })}
        </section>
      </div>

      <section className="card mt" aria-labelledby="rec-h">
        <div className="row between"><h3 id="rec-h">Recent changes</h3><Link className="small" to="/console/activity">See all</Link></div>
        <Log rows={log?.activity} error={logError} retry={reloadLog} />
      </section>
      {feat && <BusinessFeatures {...feat} edit onClose={() => setFeat(null)} onChanged={() => { reload(); reloadLog(); }} />}
    </>
  );
}
