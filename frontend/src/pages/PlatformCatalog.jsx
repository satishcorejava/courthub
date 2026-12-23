import { useEffect, useId, useRef, useState } from 'react';
import { useApp } from '../app-context.jsx';
import { useAction, useData } from '../hooks.js';
import { api, money } from '../lib.js';

const LIMITS = [['maxStalls', 'stalls', 'Stalls or stations'], ['maxStaff', 'staff', 'Staff accounts'], ['maxTables', 'tables', 'Tables'],
  ['maxItems', 'items', 'Menu items'], ['maxMessages', 'messages', 'SMS / WhatsApp a month']];
const lim = v => (v == null ? 'No limit' : Number(v).toLocaleString());

const FOR = { all: 'Everyone', restaurant: 'Restaurants', food_court: 'Food courts' };

/** Every plan side by side: price, limits and add-ons included. Plans are added, edited, taken off sale or deleted here. */
export function Plans() {
  const [d, , error, setD] = useData('/platform/catalog');
  const [plan, setPlan] = useState(null); // plan being edited, or { isNew }
  if (error) return <div className="card empty">{error.message}</div>;
  if (!d) return <div className="empty">Loading…</div>;
  const inr = c => money(Number(c), 'INR');
  return (
    <>
      <section className="card" aria-labelledby="cat-plans-h">
        <div className="row between"><div><h3 id="cat-plans-h">Compare plans</h3>
          <p className="small muted">Editing shows who is affected before anything is saved.</p></div>
          <button className="primary" onClick={() => setPlan({ isNew: true })}>New plan</button></div>
        <div className="tablewrap"><table className="cat-matrix">
          <thead>
            <tr><th scope="col"><span className="sr-only">What</span></th>
              {d.plans.map(p => (
                <th key={p.id} scope="col">
                  <div className="cat-plan-h"><b>{p.name}</b><span className="small muted">{inr(p.priceCents)}/mo</span>
                    <span className="small muted">{p.businesses} business{p.businesses === 1 ? '' : 'es'}</span>
                    <span className={`pill ${p.onSale ? 'ok' : 'warn'}`}>{p.onSale ? 'On sale' : 'Off sale'}</span>
                    <button className="sm" aria-label={`Edit the ${p.name} plan`} onClick={() => setPlan(p)}>Edit</button></div>
                </th>
              ))}</tr>
          </thead>
          <tbody>
            {LIMITS.map(([field, , label]) => (
              <tr key={field}><th scope="row">{label}</th>{d.plans.map(p => <td key={p.id} className="num">{lim(p[field])}</td>)}</tr>
            ))}
            <tr><th scope="row">Offered to</th>{d.plans.map(p => <td key={p.id}>{FOR[p.audience]}</td>)}</tr>
            <tr className="cat-group"><th scope="row" colSpan={d.plans.length + 1}>Add-ons included</th></tr>
            {d.features.map(f => (
              <tr key={f.key}><th scope="row"><span aria-hidden="true">{f.icon}</span> {f.name}</th>
                {d.plans.map(p => {
                  const yes = p.includes.includes(f.key);
                  return <td key={p.id} className={`cat-cell${yes ? ' yes' : ''}`}>{yes ? <><span aria-hidden="true">✓</span><span className="sr-only">Included</span></> : <span className="sr-only">Not included</span>}</td>;
                })}</tr>
            ))}
          </tbody>
        </table></div>
      </section>
      {plan && <PlanEditor plan={plan} d={d} onClose={() => setPlan(null)} onSaved={next => { setD(next); setPlan(null); }} />}
    </>
  );
}

/** Each add-on: name, description, price and whether it is on sale. */
export function AddOns() {
  const [d, , error, setD] = useData('/platform/catalog');
  const [feature, setFeature] = useState(null); // add-on key being edited
  if (error) return <div className="card empty">{error.message}</div>;
  if (!d) return <div className="empty">Loading…</div>;
  const inr = c => money(Number(c), 'INR');
  return (
      <section className="card" aria-labelledby="cat-addons-h">
        <h3 id="cat-addons-h" className="sr-only">Add-ons</h3>
        <p className="small muted">A new price applies to new trials, payments and links. Time already paid for is not changed. Taking an add-on off sale hides it from businesses that don't have it; those that do keep it and can renew.</p>
        <ul className="cat-addons">
          {d.features.map(f => (
            <li key={f.key} className={feature === f.key ? 'open' : ''}>
              <div className="cat-addon-row">
                <span className="pf-icon" aria-hidden="true">{f.icon}</span>
                <div className="grow"><b>{f.name}</b>
                  <div className="small muted">{inr(f.priceCents)}/mo · {f.paying} paying · {f.trying} on trial</div></div>
                {!f.onSale && <span className="pill warn">Off sale</span>}
                <button className="sm" aria-expanded={feature === f.key} aria-label={`Edit ${f.name}`} onClick={() => setFeature(feature === f.key ? null : f.key)}>Edit</button>
              </div>
              {feature === f.key && <FeatureForm f={f} onDone={next => { setD(next); setFeature(null); }} onCancel={() => setFeature(null)} />}
            </li>
          ))}
        </ul>
      </section>
  );
}

function FeatureForm({ f, onDone, onCancel }) {
  const { toast } = useApp();
  const act = useAction();
  const [v, setV] = useState({ name: f.name, blurb: f.blurb, icon: f.icon, price: Number(f.priceCents) / 100, onSale: f.onSale });
  const [busy, setBusy] = useState(false);
  const save = act(async e => {
    e.preventDefault();
    setBusy(true);
    try {
      const next = await api(`/platform/features/${f.key}`, { method: 'PUT',
        body: { name: v.name.trim(), blurb: v.blurb.trim(), icon: v.icon.trim(), priceCents: Math.round(Number(v.price) * 100), onSale: v.onSale } });
      toast(`${v.name} saved`);
      onDone(next);
    } finally {
      setBusy(false);
    }
  });
  return (
    <form className="pf-form" onSubmit={save}>
      <div className="pf-fields">
        <label>Name<input required maxLength={40} value={v.name} onChange={e => setV({ ...v, name: e.target.value })} /></label>
        <label>Monthly price (INR)<input required inputMode="decimal" value={v.price} onChange={e => setV({ ...v, price: e.target.value })} /></label>
        <label>Icon<input maxLength={8} value={v.icon} onChange={e => setV({ ...v, icon: e.target.value })} /></label>
        <label className="check pf-forever"><input type="checkbox" checked={v.onSale} onChange={e => setV({ ...v, onSale: e.target.checked })} /> On sale</label>
        <label className="wide">What it does (owners see this)<textarea required maxLength={200} rows={2} value={v.blurb} onChange={e => setV({ ...v, blurb: e.target.value })} /></label>
      </div>
      {f.onSale && !v.onSale && <p className="small banner warn">Nobody new can try or buy {f.name}. The {f.paying + f.trying} business{f.paying + f.trying === 1 ? '' : 'es'} using it keep it.</p>}
      <div className="row"><button className="primary" disabled={busy}>{busy ? 'Saving…' : 'Save add-on'}</button><button type="button" onClick={onCancel}>Cancel</button></div>
    </form>
  );
}

/** Edit a plan in a side panel, then review exactly what will change before saving. */
function PlanEditor({ plan: given, d, onClose, onSaved }) {
  const { toast } = useApp();
  const isNew = !!given.isNew;
  const plan = isNew ? { name: '', priceCents: 0, bullets: [], includes: [], audience: 'all', onSale: false } : given;
  const id = useId();
  const [v, setV] = useState(() => ({
    name: plan.name, price: isNew ? '' : Number(plan.priceCents) / 100, onSale: plan.onSale, audience: plan.audience, bullets: (plan.bullets || []).join('\n'), includes: [...plan.includes],
    ...Object.fromEntries(LIMITS.map(([field]) => [field, plan[field] == null ? '' : String(plan[field])])),
  }));
  const [keep, setKeep] = useState(true);
  const [review, setReview] = useState(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const closeRef = useRef(null);
  useEffect(() => { closeRef.current?.focus(); }, []);
  useEffect(() => {
    const onKey = e => e.key === 'Escape' && !busy && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, onClose]);

  const set = patch => { setV({ ...v, ...patch }); setReview(null); setErr(''); };
  const removed = plan.includes.filter(k => !v.includes.includes(k));
  const body = () => ({
    name: v.name.trim(), priceCents: Math.round(Number(v.price) * 100), bullets: v.bullets.split('\n').map(s => s.trim()).filter(Boolean),
    includes: v.includes, keepForExisting: keep, onSale: v.onSale, audience: v.audience,
    ...Object.fromEntries(LIMITS.map(([field]) => [field, v[field] === '' ? null : Number(v[field])])),
  });
  const run = async (path, method) => {
    setErr('');
    if (!v.name.trim()) return setErr('Enter the plan name');
    if (String(v.price).trim() === '' || !(Number(v.price) >= 0)) return setErr('Enter a price');
    setBusy(true);
    try {
      const r = await api(isNew ? '/platform/plans' : `/platform/plans/${plan.id}${path}`, { method, body: body() });
      if (path) setReview(r);
      else { toast(`${v.name} saved`); onSaved(r); }
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  };
  const startFrom = id => {
    const p = d.plans.find(x => x.id === id);
    if (p) set({ price: Number(p.priceCents) / 100, bullets: (p.bullets || []).join('\n'), includes: [...p.includes], audience: p.audience,
      ...Object.fromEntries(LIMITS.map(([field]) => [field, p[field] == null ? '' : String(p[field])])) });
  };
  const remove = async () => {
    if (!window.confirm(`Delete the ${plan.name} plan? This cannot be undone.`)) return;
    setBusy(true);
    try {
      const next = await api(`/platform/plans/${plan.id}`, { method: 'DELETE' });
      toast(`${plan.name} deleted`);
      onSaved(next);
    } catch (e) { setErr(e.message); } finally { setBusy(false); }
  };
  const nameOf = key => d.features.find(f => f.key === key);

  return (
    <div className="modal drawer" onClick={e => e.target === e.currentTarget && !busy && onClose()}>
      <div className="card pf-drawer cat-editor" role="dialog" aria-modal="true" aria-labelledby={`${id}-h`}>
        <div className="row between nowrap">
          <div><h2 id={`${id}-h`}>{isNew ? 'New plan' : `Edit ${plan.name}`}</h2>
            <p className="small muted">{isNew ? 'It stays off sale until you switch it on.' : <>{plan.businesses} business{plan.businesses === 1 ? '' : 'es'} on this plan{plan.subscribed ? ` · ${plan.subscribed} paying by subscription` : ''}</>}</p></div>
          <button ref={closeRef} className="sm" onClick={onClose} aria-label="Close">✕</button>
        </div>

        {isNew && <label>Start from<select defaultValue="" onChange={e => startFrom(e.target.value)}><option value="">An empty plan</option>
          {d.plans.map(p => <option key={p.id} value={p.id}>A copy of {p.name}</option>)}</select></label>}
        <div className="pf-fields">
          <label>Plan name<input maxLength={40} value={v.name} onChange={e => set({ name: e.target.value })} /></label>
          <label>Price a month (INR)<input inputMode="decimal" value={v.price} onChange={e => set({ price: e.target.value })} /></label>
        </div>

        <div className="pf-fields">
          <label>Offered to at sign-up<select value={v.audience} onChange={e => set({ audience: e.target.value })}>
            {Object.entries(FOR).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
          <label className="check pf-forever"><input type="checkbox" checked={v.onSale} onChange={e => set({ onSale: e.target.checked })} /> On sale</label>
        </div>
        {plan.onSale && !v.onSale && <p className="small banner warn">Nobody new can choose {plan.name}. Businesses already on it stay on it and pay the same.</p>}

        <fieldset className="cat-fieldset">
          <legend>Limits</legend>
          <p className="small muted">Leave empty for no limit. Lower limits stop adding more; nothing that exists is removed.</p>
          <div className="pf-fields">
            {LIMITS.map(([field, , label]) => (
              <label key={field}>{label}
                <input inputMode="numeric" placeholder="No limit" value={v[field]} onChange={e => set({ [field]: e.target.value.replace(/\D/g, '') })} /></label>
            ))}
          </div>
        </fieldset>

        <fieldset className="cat-fieldset">
          <legend>Add-ons included</legend>
          <ul className="cat-includes">
            {d.features.map(f => (
              <li key={f.key}><label className="check">
                <input type="checkbox" checked={v.includes.includes(f.key)}
                  onChange={e => set({ includes: e.target.checked ? [...v.includes, f.key] : v.includes.filter(k => k !== f.key) })} />
                <span><span aria-hidden="true">{f.icon}</span> {f.name}<span className="small muted"> · {money(Number(f.priceCents), 'INR')}/mo on its own</span></span>
              </label></li>
            ))}
          </ul>
          {removed.length > 0 && (
            <label className="check cat-keep"><input type="checkbox" checked={keep} onChange={e => { setKeep(e.target.checked); setReview(null); }} />
              <span>Businesses on {plan.name} keep {removed.map(k => nameOf(k)?.name).join(', ')} free <span className="small muted">(recommended; nobody loses something they use)</span></span></label>
          )}
        </fieldset>

        <label>Plan card lines (one per line; shown at sign-up and on Billing)
          <textarea rows={4} value={v.bullets} onChange={e => set({ bullets: e.target.value })} /></label>

        {review && <Review r={review} plan={plan} />}
        {err && <p className="pf-err" role="alert">{err}</p>}
        <div className="row">
          {isNew ? <button className="primary" disabled={busy} onClick={() => run('', 'POST')}>{busy ? 'Creating…' : 'Create plan'}</button>
            : review ? <button className="primary" disabled={busy} onClick={() => run('', 'PUT')}>{busy ? 'Saving…' : 'Save plan'}</button>
            : <button className="primary" disabled={busy} onClick={() => run('/preview', 'POST')}>{busy ? 'Checking…' : 'Review changes'}</button>}
          <button disabled={busy} onClick={onClose}>Cancel</button>
          {!isNew && plan.businesses === 0 && <button className="danger" disabled={busy} onClick={remove}>Delete plan</button>}
        </div>
      </div>
    </div>
  );
}

/** What saving will do, in plain words. */
function Review({ r, plan }) {
  const items = [];
  if (r.price.from !== r.price.to) {
    items.push(<>Price {money(r.price.from, 'INR')} → <b>{money(r.price.to, 'INR')}</b> a month for new subscriptions and plan changes.
      {r.price.subscribed > 0 && ` ${r.price.subscribed} business${r.price.subscribed === 1 ? '' : 'es'} paying by subscription keep the old price until their plan changes.`}</>);
  }
  if (r.gaining.length) items.push(<>{r.businesses} business{r.businesses === 1 ? '' : 'es'} get <b>{r.gaining.join(', ')}</b>.</>);
  if (r.losing.length) {
    items.push(r.keep ? <>{r.losing.join(', ')} leave{r.losing.length === 1 ? 's' : ''} the plan; businesses on it now keep {r.losing.length === 1 ? 'it' : 'them'} free.</>
      : <><b>{r.businesses} business{r.businesses === 1 ? '' : 'es'} lose {r.losing.join(', ')}</b> straight away (unless they pay for it separately).</>);
  }
  return (
    <div className={`cat-review banner ${(!r.keep && r.losing.length) || r.over.length ? 'warn' : 'info'}`} role="status">
      <b>Review before saving</b>
      {items.length === 0 && r.over.length === 0 ? <p className="small">Only names, limits, card text or who it is offered to change for {plan.name}.</p> : <ul>{items.map((x, i) => <li key={i}>{x}</li>)}</ul>}
      {r.over.length > 0 && (
        <>
          <p className="small"><b>Over the new limits</b> (they keep everything but cannot add more):</p>
          <ul className="small">{r.over.slice(0, 8).map((o, i) => <li key={i}>{o.business}: {o.used} {o.label.toLowerCase()}, limit {o.limit}</li>)}
            {r.over.length > 8 && <li>and {r.over.length - 8} more</li>}</ul>
        </>
      )}
    </div>
  );
}
