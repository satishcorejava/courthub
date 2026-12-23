import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useApp } from '../app-context.jsx';
import { useAction, useData } from '../hooks.js';
import { api, money, terms } from '../lib.js';
import BusinessFeatures, { RequestsCard } from './PlatformFeatures.jsx';
import PlatformCatalog from './PlatformCatalog.jsx';
import PlatformOwners from './PlatformOwners.jsx';
import TableWrap from '../components/TableWrap.jsx';

const slugify = s => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);

/** The SaaS owner: every business, plans, revenue and onboarding. */
export default function Platform() {
  const [params, setParams] = useSearchParams();
  const TABS = {
    overview: ['Overview', 'Platform overview', 'All businesses on CourtHub'],
    catalog: ['Plans and add-ons', 'Plans and add-ons', 'Prices, limits and what each plan includes'],
    owners: ['Owners and access', 'Owners and access', 'Who can run CourtHub, and your password'],
  };
  const tab = TABS[params.get('tab')] ? params.get('tab') : 'overview';
  const tabs = (
    <div className="page-head">
      <div><h2>{TABS[tab][1]}</h2>
        <p className="muted small" style={{ margin: 0 }}>{TABS[tab][2]}</p></div>
      <div className="seg three" role="tablist" aria-label="Platform sections">
        {Object.entries(TABS).map(([k, [l]]) => (
          <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''}
            onClick={() => setParams(k === 'overview' ? {} : { tab: k })}>{l}</button>
        ))}
      </div>
    </div>
  );
  return <>{tabs}{tab === 'catalog' ? <PlatformCatalog /> : tab === 'owners' ? <PlatformOwners /> : <Overview />}</>;
}

function Overview() {
  const { toast } = useApp();
  const [d, reload] = useData('/platform/overview');
  const act = useAction();
  const blank = { businessType: 'food_court', name: '', slug: '', location: '', planId: 'basic', adminName: '', adminEmail: '', adminPassword: '' };
  const [form, setForm] = useState(blank);
  const [slugTouched, setSlugTouched] = useState(false);
  const [feat, setFeat] = useState(null); // { tenantId, focus }: the business whose features are open
  if (!d) return <div className="empty">Loading…</div>;
  const k = d.kpis, inr = c => money(Number(c), 'INR');

  const patch = act(async (t, body, msg) => {
    await api(`/platform/tenants/${t.id}`, { method: 'PATCH', body });
    if (msg) toast(msg);
    reload();
  });
  const create = act(async e => {
    e.preventDefault();
    await api('/platform/tenants', { method: 'POST', body: form });
    toast(`${form.name} created. Share the owner's sign-in details privately.`);
    setForm(blank);
    setSlugTouched(false);
    reload();
  });

  return (
    <>
      <div className="grid g-kpi">
        {[['Businesses', k.tenants], ['Active', k.activeTenants], ['Paying', k.paying], ['Monthly recurring revenue', inr(k.mrrCents)], ['Add-ons a month', inr(k.addOnMrrCents)],
          ['Annual run rate', inr(k.arrCents)], ['On free trial', k.onTrial], ['Self sign-ups (30 days)', k.selfSignups30d], ['Stalls', k.stalls], ['Orders processed', k.orders]]
          .map(([l, v]) => <div className="card kpi" key={l}><div className="l">{l}</div><div className="v">{v}</div></div>)}
      </div>

      <RequestsCard requests={d.requests} onOpen={(tenantId, focus) => setFeat({ tenantId, focus })} />

      <div className="card mt"><h3>Businesses</h3>
        <TableWrap><table>
          <thead><tr><th>Business</th><th>Owner</th><th>Plan</th><th className="num">Stalls</th><th className="num">Orders</th><th className="num">Sales</th><th>Status</th><th><span className="sr-only">Actions</span></th></tr></thead>
          <tbody>
            {d.tenants.map(t => {
              const trialEnded = t.trialEndsAt && new Date(t.trialEndsAt) < new Date();
              return (
                <tr key={t.id}>
                  <td><b>{t.name}</b><div className="small muted">{terms(t.businessType).Place} · {t.location} · <Link to={`/c/${t.slug}`}>/{t.slug}</Link>{t.customDomain ? ` · ${t.customDomain}` : ''}</div></td>
                  <td className="small">{t.adminEmail || '—'}
                    {t.signupSource === 'self' && <div><span className="pill info">Self sign-up</span></div>}
                    {t.trialEndsAt && <div className="muted">{trialEnded ? 'Trial ended' : 'Trial ends'} {new Date(t.trialEndsAt).toLocaleDateString()}
                      {' '}<button className="sm" onClick={() => patch(t, { extendTrialDays: 14 }, 'Trial extended by 14 days')}>+14 days</button></div>}
                  </td>
                  <td><select aria-label={`Plan for ${t.name}`} value={t.planId} onChange={e => patch(t, { planId: e.target.value }, 'Plan updated')}>
                    {d.plans.map(p => <option key={p.id} value={p.id}>{p.name} ({money(p.priceCents, p.currency)}/mo)</option>)}
                  </select>
                    <div className="small muted pf-addons">
                      {t.addOns > 0 ? `${t.addOns} add-on${t.addOns > 1 ? 's' : ''}${t.addOnMonthlyCents > 0 ? ` · ${money(Number(t.addOnMonthlyCents), t.currency)}/mo` : ''}` : 'No add-ons'}
                      {t.requests > 0 && <span className="pill warn">{t.requests} asked</span>}
                    </div></td>
                  <td className="num">{t.stallCount}</td><td className="num">{t.orderCount}</td><td className="num">{money(Number(t.gmvCents), t.currency)}</td>
                  <td><span className={`pill ${t.status === 'active' ? 'ok' : 'bad'}`}>{t.status}</span></td>
                  <td className="row nowrap"><button className="sm" aria-label={`Features of ${t.name}`} onClick={() => setFeat({ tenantId: t.id })}>Features</button><button className={`sm ${t.status === 'active' ? 'danger' : ''}`} onClick={() => {
                    if (t.status === 'active' && !window.confirm(`Suspend ${t.name}? Customers and staff will be blocked until you reactivate it.`)) return;
                    patch(t, { status: t.status === 'active' ? 'suspended' : 'active' });
                  }}>{t.status === 'active' ? 'Suspend' : 'Reactivate'}</button></td>
                </tr>
              );
            })}
          </tbody>
        </table></TableWrap>
      </div>

      <div className="two mt">
        <form className="card form" onSubmit={create}>
          <h3>Onboard a business</h3>
          <label>Business type<select value={form.businessType} onChange={e => setForm({ ...form, businessType: e.target.value })}>
            <option value="food_court">Food court (many stalls)</option><option value="restaurant">Standalone restaurant (own brand)</option>
          </select></label>
          <label>Business name<input required maxLength={80} value={form.name}
            onChange={e => setForm({ ...form, name: e.target.value, slug: slugTouched ? form.slug : slugify(e.target.value) })} /></label>
          <label>Web address (used in its links)<input required minLength={3} maxLength={40} pattern="[a-z0-9]+(-[a-z0-9]+)*" value={form.slug}
            onChange={e => { setSlugTouched(true); setForm({ ...form, slug: e.target.value }); }} /></label>
          <label>Location<input maxLength={120} value={form.location} onChange={e => setForm({ ...form, location: e.target.value })} /></label>
          <label>Plan<select value={form.planId} onChange={e => setForm({ ...form, planId: e.target.value })}>
            {d.plans.map(p => <option key={p.id} value={p.id}>{p.name} — {money(p.priceCents, p.currency)}/mo</option>)}
          </select></label>
          <label>Owner name<input required maxLength={80} value={form.adminName} onChange={e => setForm({ ...form, adminName: e.target.value })} /></label>
          <label>Owner email<input type="email" required value={form.adminEmail} onChange={e => setForm({ ...form, adminEmail: e.target.value })} /></label>
          <label>Temporary owner password (8+ characters)<input type="password" minLength={8} required autoComplete="new-password" value={form.adminPassword}
            onChange={e => setForm({ ...form, adminPassword: e.target.value })} /></label>
          <button className="primary">Create business</button>
        </form>
        <div className="grid">
          {d.plans.map(p => (
            <div className="card" key={p.id}>
              <div className="row between"><h3>{p.name}</h3><b>{money(p.priceCents, p.currency)}/mo</b></div>
              <div className="small muted">{p.maxStalls >= 999 ? 'Unlimited' : `Up to ${p.maxStalls}`} stalls / kitchen stations{p.whiteLabel ? ' · white-label' : ''}</div>
              <ul className="small">{p.features.map(f => <li key={f}>{f}</li>)}</ul>
            </div>
          ))}
        </div>
      </div>
      <EmailLog />
      {feat && <BusinessFeatures tenantId={feat.tenantId} focus={feat.focus} onClose={() => setFeat(null)} onChanged={reload} />}
    </>
  );
}

/** Recent emails sent by the platform. In development the text is shown, so links can be opened from here. */
function EmailLog() {
  const [d] = useData('/platform/emails');
  const [open, setOpen] = useState(null);
  if (!d) return null;
  return (
    <div className="card">
      <div className="row between"><h3>Emails</h3><span className="small muted">Provider: {d.provider}</span></div>
      <TableWrap><table>
        <thead><tr><th>To</th><th>Subject</th><th>Business</th><th>Status</th><th>When</th><th><span className="sr-only">Actions</span></th></tr></thead>
        <tbody>
          {d.emails.length === 0 && <tr><td colSpan={6} className="muted">No emails yet</td></tr>}
          {d.emails.map(e => (
            <tr key={e.id}>
              <td>{e.toEmail}</td><td>{e.subject}</td><td className="small">{e.tenantName || '—'}</td>
              <td><span className={`pill ${e.status === 'sent' ? 'ok' : e.status === 'failed' ? 'bad' : 'warn'}`}>{e.status}</span>
                {e.error && <div className="small muted">{e.error}</div>}</td>
              <td className="small muted">{new Date(e.createdAt).toLocaleString()}</td>
              <td>{e.bodyText && <button className="sm" onClick={() => setOpen(e)}>Read</button>}</td>
            </tr>
          ))}
        </tbody>
      </table></TableWrap>
      {open && (
        <div className="modal" onClick={ev => ev.target === ev.currentTarget && setOpen(null)}>
          <div className="card" style={{ maxWidth: 620 }}>
            <h3>{open.subject}</h3>
            <p className="small muted">To {open.toEmail}</p>
            <pre style={{ whiteSpace: 'pre-wrap', fontFamily: 'inherit' }}>{open.bodyText}</pre>
            <button onClick={() => setOpen(null)}>Close</button>
          </div>
        </div>
      )}
    </div>
  );
}
