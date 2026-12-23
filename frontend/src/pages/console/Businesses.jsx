import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { useData } from '../../hooks.js';
import { money, terms } from '../../lib.js';
import TableWrap from '../../components/TableWrap.jsx';
import { Title } from './Console.jsx';
import { STATES, stateOf } from './state.js';

/** Every business, with search and filters. A row opens the business. */
export default function Businesses() {
  const [d, , error] = useData('/platform/overview');
  const navigate = useNavigate();
  const [q, setQ] = useState('');
  const [state, setState] = useState('');
  const [plan, setPlan] = useState('');
  if (error) return <div className="card empty">{error.message}</div>;
  if (!d) return <div className="empty">Loading…</div>;
  const needle = q.trim().toLowerCase();
  const rows = d.tenants.filter(t => (!needle || [t.name, t.slug, t.location, t.adminEmail, t.customDomain].some(x => x?.toLowerCase().includes(needle)))
    && (!state || stateOf(t) === state) && (!plan || t.planId === plan));

  return (
    <>
      <Title sub={`${d.tenants.length} on CourtHub`} actions={<Link className="btn primary" to="/console/businesses/new">Add a business</Link>}>Businesses</Title>
      <div className="con-filters">
        <input type="search" aria-label="Find a business" placeholder="Name, web address, city or owner's email" value={q} onChange={e => setQ(e.target.value)} />
        <select aria-label="Status" value={state} onChange={e => setState(e.target.value)}><option value="">Any status</option>
          {Object.entries(STATES).map(([k, [l]]) => <option key={k} value={k}>{l}</option>)}</select>
        <select aria-label="Plan" value={plan} onChange={e => setPlan(e.target.value)}><option value="">Any plan</option>
          {d.plans.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
      </div>
      <div className="card">
        {rows.length === 0 ? <div className="empty">No business matches. <button className="link-btn" onClick={() => { setQ(''); setState(''); setPlan(''); }}>Clear the filters</button></div> : (
          <TableWrap className="con-biz"><table>
            <thead><tr><th>Business</th><th>Plan</th><th>Status</th><th className="num">Orders</th><th className="num">Sales</th></tr></thead>
            <tbody>
              {rows.map(t => {
                const [label, pill] = STATES[stateOf(t)];
                return (
                  <tr key={t.id} onClick={e => !e.target.closest('a') && navigate(`/console/businesses/${t.id}`)}>
                    <td><Link to={`/console/businesses/${t.id}`}><b>{t.name}</b></Link>
                      <div className="small muted">{[terms(t.businessType).Place, t.location, t.adminEmail].filter(Boolean).join(' · ')}</div></td>
                    <td>{t.planName}{(t.addOns > 0 || t.requests > 0) && <div className="small muted">{t.addOns > 0 && `${t.addOns} add-on${t.addOns > 1 ? 's' : ''}`}{t.requests > 0 && <span className="pill warn pf-asked">{t.requests} asked</span>}</div>}</td>
                    <td><span className={`pill ${pill}`}>{label}</span></td>
                    <td className="num">{Number(t.orderCount).toLocaleString()}</td><td className="num">{money(Number(t.gmvCents), t.currency)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table></TableWrap>
        )}
      </div>
    </>
  );
}
