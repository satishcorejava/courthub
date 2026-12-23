import { useEffect, useRef, useState } from 'react';
import { Link, Navigate, useNavigate, useParams } from 'react-router';
import { useApp } from '../app-context.jsx';
import Icon from '../components/Icon.jsx';
import { api, money } from '../lib.js';

const DEFAULT_PLAN = { restaurant: 'solo', food_court: 'pro' };
const TYPES = [
  ['restaurant', 'kitchen', 'Restaurant', 'One brand, with kitchen stations such as Grill and Drinks.'],
  ['food_court', 'stalls', 'Food court', 'Many stalls, with one cart and one payment for customers.'],
];
const GET = {
  restaurant: ['Your own ordering page and QR codes', 'A live screen for every kitchen station', 'A pickup board for your TV'],
  food_court: ['One ordering page and QR code for every stall', 'A live kitchen screen for each stall', 'A pickup board for your TV'],
};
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
  const [show, setShow] = useState(false);
  const [err, setErr] = useState('');
  const [failed, setFailed] = useState('');
  const timer = useRef();

  useEffect(() => { api('/signup/plans').then(setInfo).catch(e => setFailed(e.message)); }, []);
  useEffect(() => {
    clearTimeout(timer.current);
    if (f.slug.length < 3) { setSlugStatus(null); return undefined; }
    const s = f.slug;
    timer.current = setTimeout(() => api(`/signup/check?slug=${encodeURIComponent(s)}`).then(r => setSlugStatus({ s, ...r })).catch(() => {}), 350);
    return () => clearTimeout(timer.current);
  }, [f.slug]);

  if (site?.mode === 'tenant') return <div className="card empty">Page not found.</div>;
  if (me) return <Navigate to="/staff" replace />;
  if (failed) return <div className="card empty">{failed} <Link to="/">Go home</Link></div>;
  if (!info) return <div className="empty">Loading…</div>;

  const isR = f.businessType === 'restaurant';
  const plans = info.plans.filter(p => p.audience === 'all' || p.audience === f.businessType);
  // The usual choice may have been taken off sale: then the first plan on offer.
  const planId = plans.some(p => p.id === f.planId) ? f.planId : plans[0]?.id;
  const plan = plans.find(p => p.id === planId);
  const trialEnds = new Date(Date.now() + info.trialDays * 864e5).toLocaleDateString(undefined, { day: 'numeric', month: 'long' });
  const slugTaken = slugStatus?.s === f.slug && !slugStatus.available;
  const pickType = v => { set({ businessType: v, planId: DEFAULT_PLAN[v] }); navigate(`/signup/${v === 'food_court' ? 'food-court' : 'restaurant'}`, { replace: true }); };
  const set = patch => setF(x => ({ ...x, ...patch }));

  const submit = async e => {
    e.preventDefault();
    setErr('');
    setBusy(true);
    try {
      await api('/signup', { method: 'POST', body: { ...f, planId } });
      await refreshMe();
      toast(`Welcome! Your ${info.trialDays}-day free trial has started.`);
      navigate('/staff/dash');
    } catch (ex) {
      setErr(ex.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="su">
      <div className="su-head">
        <h1>Open your {isR ? 'restaurant' : 'food court'} online</h1>
        <p>Free for {info.trialDays} days. No card needed.</p>
      </div>
      <form className="su-grid" onSubmit={submit}>
        <div className="su-main">
          <fieldset className="card su-sec"><legend>Your business</legend>
            <div className="su-types">
              {TYPES.map(([v, icon, t, desc]) => (
                <label className="su-opt su-type" key={v}>
                  <input type="radio" name="businessType" checked={f.businessType === v} onChange={() => pickType(v)} />
                  <span className="su-ic"><Icon name={icon} /></span>
                  <span><b>{t}</b><span className="su-desc">{desc}</span></span>
                </label>
              ))}
            </div>
            <div className="form su-two">
              <label>{isR ? 'Restaurant' : 'Food court'} name<input required maxLength={80} autoComplete="organization" value={f.name}
                onChange={e => set({ name: e.target.value, ...(slugTouched ? {} : { slug: slugify(e.target.value) }) })} /></label>
              <label><span>City or area <span className="muted">(optional)</span></span><input maxLength={120} placeholder="MG Road, Bengaluru" value={f.location} onChange={e => set({ location: e.target.value })} /></label>
              <div className="su-wide su-field"><label htmlFor="su-slug">Web address</label>
                <span className={`su-slug${slugTaken ? ' bad' : ''}`}><span aria-hidden="true">{location.host}/c/</span>
                  <input id="su-slug" required minLength={3} maxLength={40} autoComplete="off" autoCapitalize="none" spellCheck={false} pattern="[a-z0-9]+(-[a-z0-9]+)*"
                    title="Small letters, numbers and single dashes" aria-describedby="su-slug-note" aria-invalid={slugTaken || undefined} value={f.slug}
                    onChange={e => { setSlugTouched(true); set({ slug: e.target.value.toLowerCase() }); }} /></span>
                <span id="su-slug-note" className="su-note" role="status">
                  {slugStatus?.s === f.slug ? (slugStatus.available ? <span className="su-ok"><Icon name="check" /> Available</span> : <span className="su-bad">{slugStatus.reason}</span>)
                    : 'Printed in your QR codes, so choose one you will keep.'}
                </span></div>
            </div>
          </fieldset>

          <fieldset className="card su-sec"><legend>Plan</legend>
            <div className="su-plans">
              {plans.map(p => (
                <label className="su-opt su-plan" key={p.id}>
                  <input type="radio" name="planId" checked={planId === p.id} onChange={() => set({ planId: p.id })} />
                  <b>{p.name}</b>
                  <span className="su-price">{money(p.priceCents, p.currency)}<small> a month</small></span>
                  <ul>{p.features.map(x => <li key={x}><Icon name="check" />{x}</li>)}</ul>
                </label>
              ))}
              {!plans.length && <p className="muted">No plans are on offer right now. Please contact us.</p>}
            </div>
          </fieldset>

          <fieldset className="card su-sec"><legend>Your account</legend>
            <div className="form su-two">
              <label>Your name<input required maxLength={80} autoComplete="name" value={f.ownerName} onChange={e => set({ ownerName: e.target.value })} /></label>
              <label>Email<input type="email" required autoComplete="email" value={f.email} onChange={e => set({ email: e.target.value })} /></label>
              <div className="su-wide su-field"><label htmlFor="su-pass">Password</label>
                <span className="con-pw"><input id="su-pass" type={show ? 'text' : 'password'} minLength={8} required autoComplete="new-password" aria-describedby="su-pass-note" value={f.password} onChange={e => set({ password: e.target.value })} />
                  <button type="button" className="link-btn" aria-pressed={show} aria-label={show ? 'Hide password' : 'Show password'} onClick={() => setShow(!show)}>{show ? 'Hide' : 'Show'}</button></span>
                <span id="su-pass-note" className="su-note">At least 8 characters</span></div>
            </div>
            <div className="sr-trap" aria-hidden="true"><label>Website<input tabIndex={-1} autoComplete="off" value={f.website} onChange={e => set({ website: e.target.value })} /></label></div>
          </fieldset>
        </div>

        <aside className="card su-sum" aria-label="Summary">
          <h2>{f.name.trim() || `Your ${isR ? 'restaurant' : 'food court'}`}</h2>
          <ul className="su-get">{GET[f.businessType].map(x => <li key={x}><Icon name="check" />{x}</li>)}</ul>
          {plan && <dl>
            <div><dt>{plan.name} plan</dt><dd>{money(plan.priceCents, plan.currency)} a month</dd></div>
            <div className="su-today"><dt>To pay today</dt><dd>{money(0, plan.currency)}</dd></div>
          </dl>}
          <p className="su-note">Your trial runs until {trialEnds}. You can change plan at any time.</p>
          {err && <p className="pf-err" role="alert">{err}</p>}
          <button className="primary lg" type="submit" disabled={busy || !plan}>{busy ? 'Creating…' : 'Start free trial'}</button>
          <p className="su-in">Already have an account? <Link to="/login">Sign in</Link></p>
        </aside>
      </form>
    </div>
  );
}
