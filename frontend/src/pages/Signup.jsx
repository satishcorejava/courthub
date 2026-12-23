import { useEffect, useRef, useState } from 'react';
import { Navigate, useNavigate, useParams } from 'react-router';
import { useApp } from '../app-context.jsx';
import { api, money } from '../lib.js';

const DEFAULT_PLAN = { restaurant: 'solo', food_court: 'pro' };
const slugify = s => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);

/** Self-service sign-up: /signup, /signup/restaurant, /signup/food-court. */
export default function Signup() {
  const { kind } = useParams();
  const { me, site, refreshMe, toast } = useApp();
  const navigate = useNavigate();
  const [info, setInfo] = useState(null);
  const type0 = kind === 'food-court' ? 'food_court' : 'restaurant';
  const [f, setF] = useState({ businessType: type0, planId: DEFAULT_PLAN[type0], name: '', slug: '', location: '', ownerName: '', email: '', password: '', website: '' });
  const [slugTouched, setSlugTouched] = useState(false);
  const [slugStatus, setSlugStatus] = useState(null);
  const [busy, setBusy] = useState(false);
  const timer = useRef();

  useEffect(() => { api('/signup/plans').then(setInfo).catch(e => toast(e.message, true)); }, [toast]);
  useEffect(() => {
    clearTimeout(timer.current);
    if (f.slug.length < 3) { setSlugStatus(null); return undefined; }
    const s = f.slug;
    timer.current = setTimeout(() => api(`/signup/check?slug=${encodeURIComponent(s)}`).then(r => setSlugStatus({ s, ...r })).catch(() => {}), 350);
    return () => clearTimeout(timer.current);
  }, [f.slug]);

  if (site?.mode === 'tenant') return <div className="card empty">Page not found.</div>;
  if (me) return <Navigate to="/staff" replace />;
  if (!info) return <div className="empty">Loading…</div>;

  const isR = f.businessType === 'restaurant';
  const plans = info.plans.filter(p => p.audience === 'all' || p.audience === f.businessType);
  // The usual choice may have been taken off sale: then the first plan on offer.
  const planId = plans.some(p => p.id === f.planId) ? f.planId : plans[0]?.id;
  const set = patch => setF(x => ({ ...x, ...patch }));

  const submit = async e => {
    e.preventDefault();
    setBusy(true);
    try {
      await api('/signup', { method: 'POST', body: { ...f, planId } });
      await refreshMe();
      toast(`Welcome! Your ${info.trialDays}-day free trial has started.`);
      navigate('/staff/dash');
    } catch (err) {
      toast(err.message, true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <section className="hero"><h1>Start your free {info.trialDays}-day trial</h1>
        <p className="muted">Set up online ordering, kitchen screens and a pickup board in a few minutes. No card needed to start.</p></section>
      <form className="grid" style={{ maxWidth: 820 }} onSubmit={submit}>
        <div className="card form"><h3>1. Your business</h3>
          <div className="two">
            {[['restaurant', '🍔 Fast-food restaurant', 'One brand, your own logo and web address. Kitchen stations like Grill and Drinks.'],
              ['food_court', '🏬 Food court', 'Many stalls, one cart and one payment for customers. Each stall gets its own kitchen screen.']].map(([v, t, desc]) => (
              <label className="choice" key={v}>
                <input type="radio" name="businessType" checked={f.businessType === v} onChange={() => set({ businessType: v, planId: DEFAULT_PLAN[v] })} />
                <b>{t}</b><div className="small muted">{desc}</div>
              </label>
            ))}
          </div>
          <label>{isR ? 'Restaurant' : 'Food court'} name<input required maxLength={80} autoComplete="organization" value={f.name}
            onChange={e => set({ name: e.target.value, ...(slugTouched ? {} : { slug: slugify(e.target.value) }) })} /></label>
          <label>Web address<input required maxLength={40} autoComplete="off" pattern="[a-z0-9]+(-[a-z0-9]+)*" value={f.slug}
            onChange={e => { setSlugTouched(true); set({ slug: e.target.value.toLowerCase() }); }} />
            {slugStatus?.s === f.slug && (slugStatus.available
              ? <span className="small"><span className="pill ok">✓ Available</span> <span className="muted">{location.origin}/c/{f.slug}</span></span>
              : <span className="pill bad">{slugStatus.reason}</span>)}
          </label>
          <label>Location (optional)<input maxLength={120} placeholder="e.g. MG Road, Bengaluru" value={f.location} onChange={e => set({ location: e.target.value })} /></label>
        </div>
        <div className="card form"><h3>2. Choose a plan</h3>
          <div className="grid g-kpi">
            {plans.map(p => (
              <label className="choice" key={p.id}>
                <input type="radio" name="planId" checked={planId === p.id} onChange={() => set({ planId: p.id })} />
                <b>{p.name}</b> · {money(p.priceCents, p.currency)}/month
                <ul className="small">{p.features.map(x => <li key={x}>{x}</li>)}</ul>
              </label>
            ))}
          </div>
          <p className="small muted">Free for {info.trialDays} days. You can change plan any time.</p>
        </div>
        <div className="card form"><h3>3. Your account</h3>
          <label>Your name<input required maxLength={80} autoComplete="name" value={f.ownerName} onChange={e => set({ ownerName: e.target.value })} /></label>
          <label>Email<input type="email" required autoComplete="email" value={f.email} onChange={e => set({ email: e.target.value })} /></label>
          <label>Password (at least 8 characters)<input type="password" minLength={8} required autoComplete="new-password" value={f.password} onChange={e => set({ password: e.target.value })} /></label>
          <div className="sr-trap" aria-hidden="true"><label>Website<input tabIndex={-1} autoComplete="off" value={f.website} onChange={e => set({ website: e.target.value })} /></label></div>
          <button className="primary" type="submit" disabled={busy}>{busy ? 'Creating…' : `Create my ${isR ? 'restaurant' : 'food court'}`}</button>
          <p className="small muted">Already have an account? <a href="/login">Sign in</a></p>
        </div>
      </form>
    </>
  );
}
