import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { useApp } from '../../app-context.jsx';
import { useData, useSubmit } from '../../hooks.js';
import { api, money } from '../../lib.js';
import { Title } from './Console.jsx';
import { FormError, Wait } from '../../ui.jsx';

const slugify = s => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);

const plansFor = (d, f) => d.plans.filter(p => p.audience === 'all' || p.audience === f.businessType);
const planOf = (d, f) => f.planId || plansFor(d, f)[0]?.id || d.plans[0].id;

/** Onboard a business. The owner gets an email to choose their own password. */
export default function NewBusiness() {
  const { toast } = useApp();
  const navigate = useNavigate();
  const [d, reload, error] = useData('/platform/plans');
  const [f, setF] = useState({ businessType: 'restaurant', name: '', slug: '', location: '', planId: '', trialDays: '14', adminName: '', adminEmail: '' });
  const [slugTouched, setSlugTouched] = useState(false);
  const [save, refused, busy] = useSubmit(async () => {
    const r = await api('/platform/tenants', { method: 'POST', body: { ...f, planId: planOf(d, f), trialDays: Number(f.trialDays) } });
    toast(`${f.name} is ready. ${f.adminEmail} has been emailed a link to choose a password.`);
    navigate(`/console/businesses/${r.tenant.id}`);
  });
  if (!d) return <Wait error={error} retry={reload} />;
  const set = patch => setF({ ...f, ...patch });
  const fits = plansFor(d, f);
  const planId = planOf(d, f);

  return (
    <>
      <Link className="con-back" to="/console/businesses">← Businesses</Link>
      <Title>Add a business</Title>
      <form className="card form con-form" onSubmit={save}>
        <h3>The business</h3>
        <label>Kind<select value={f.businessType} onChange={e => set({ businessType: e.target.value, planId: '' })}>
          <option value="restaurant">Restaurant (one brand)</option><option value="food_court">Food court (many stalls)</option></select></label>
        <label>Name<input required maxLength={80} value={f.name} onChange={e => set({ name: e.target.value, slug: slugTouched ? f.slug : slugify(e.target.value) })} /></label>
        <label>Web address<input required minLength={3} maxLength={40} pattern="[a-z0-9]+(-[a-z0-9]+)*" title="Small letters, numbers and dashes" value={f.slug}
          onChange={e => { setSlugTouched(true); set({ slug: e.target.value }); }} /><span className="small muted">{location.host}/c/{f.slug || '…'}</span></label>
        <label>City or area<input maxLength={120} value={f.location} onChange={e => set({ location: e.target.value })} /></label>
        <h3>Plan</h3>
        <label>Plan<select value={planId} onChange={e => set({ planId: e.target.value })}>
          {fits.map(p => <option key={p.id} value={p.id}>{p.name}: {money(p.priceCents, p.currency)} a month{p.onSale ? '' : ' (off sale)'}</option>)}</select></label>
        <label>Free trial<select value={f.trialDays} onChange={e => set({ trialDays: e.target.value })}>
          <option value="0">No trial, billed by invoice</option><option value="7">7 days</option><option value="14">14 days</option><option value="30">30 days</option><option value="60">60 days</option></select></label>
        <h3>The owner</h3>
        <label>Name<input required maxLength={80} autoComplete="off" value={f.adminName} onChange={e => set({ adminName: e.target.value })} /></label>
        <label>Email<input type="email" required autoComplete="off" value={f.adminEmail} onChange={e => set({ adminEmail: e.target.value })} />
          <span className="small muted">They get a link to choose their own password. It works for 7 days.</span></label>
        <FormError>{refused}</FormError>
        <div className="row"><button className="primary" disabled={busy}>{busy ? 'Adding…' : 'Add business and email the owner'}</button><Link className="btn" to="/console/businesses">Cancel</Link></div>
      </form>
    </>
  );
}
