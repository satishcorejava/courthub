import { useEffect, useId, useRef, useState } from 'react';
import Icon from '../components/Icon.jsx';
import { useApp } from '../app-context.jsx';
import { useAction, useData } from '../hooks.js';
import { api, ago, money } from '../lib.js';
import { ask, Wait } from '../ui.jsx';

const day = iso => (iso ? new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '');
const isoDay = d => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
const addMonths = (d, n) => { const x = new Date(d); x.setMonth(x.getMonth() + n); return x; };

const SOURCE = {
  plan: ['In plan', ''], paid: ['Paid', 'ok'], free: ['Free', 'info'], legacy: ['Kept free', 'info'], trial: ['Trial', 'info'], none: ['Off', 'warn'],
};

/** Open add-on requests from businesses, shown on the platform overview. */
export function RequestsCard({ requests, onOpen }) {
  if (!requests?.length) return null;
  return (
    <section className="card mt pf-requests" aria-labelledby="pf-req-h">
      <div className="row between"><h3 id="pf-req-h">Add-on requests</h3><span className="pill warn">{requests.length} waiting</span></div>
      <ul>
        {requests.map(r => (
          <li key={`${r.tenantId}-${r.feature}`} className="row between">
            <span><b>{r.tenantName}</b> asked for <b>{r.featureName}</b>
              <span className="small muted"> · {money(Number(r.priceCents), 'INR')}/mo · {ago(r.createdAt)}</span></span>
            <button className="sm primary" onClick={() => onOpen(r.tenantId, r.feature)}>Review</button>
          </li>
        ))}
      </ul>
    </section>
  );
}

/**
 * One business's entitlements and limits: where each feature comes from, and switching add-ons on (paid or free) and off.
 * {focus} brings one feature into view; with {edit} its Enable form is open. {onLoad} hears the loaded data.
 */
export function FeaturesPanel({ tenantId, focus, edit, onChanged, onLoad }) {
  const [d, reload, error, setD] = useData(`/platform/tenants/${tenantId}/features`);
  const [editing, setEditing] = useState((edit && focus) || null); // feature key whose Enable form is open
  const [stopping, setStopping] = useState(null);
  const [history, setHistory] = useState(null);
  const loaded = !!d;
  useEffect(() => { if (focus && loaded) document.getElementById(`pf-${focus}`)?.scrollIntoView({ block: 'center' }); }, [focus, loaded]);
  useEffect(() => { if (d) onLoad?.(d); }, [d, onLoad]);
  const done = next => { setD(next); setEditing(null); setStopping(null); onChanged(); };
  const cur = d?.tenant.currency || 'INR';
  if (!d) return <Wait error={error} retry={reload} />;
  return (
    <>
      <UsageLimits d={d} onChange={usage => { setD({ ...d, usage }); onChanged(); }} />
      <ul className="pf-list">
        {d.features.map(f => {
          const [label, pill] = SOURCE[f.source];
          return (
            <li key={f.key} id={`pf-${f.key}`} className={`pf-row ${f.on ? 'on' : ''} ${editing === f.key ? 'open' : ''}`}>
              <div className="pf-head">
                <span className="pf-icon" aria-hidden="true">{f.icon}</span>
                <div className="grow">
                  <b>{f.name}</b>
                  <div className="small muted">
                    {f.source === 'plan' ? `Part of ${d.tenant.plan.name}`
                      : f.paidFrom ? <>{f.note || 'Free'} to {day(f.paidFrom)}, then paid until {day(f.until)}</>
                      : f.on ? <>{f.grace ? `Ran out ${day(f.until)} · on till ${day(f.graceUntil)}` : f.until ? `Until ${day(f.until)}` : 'No end date'}{f.note ? ` · ${f.note}` : ''}{f.reference ? ` · ${f.reference}` : ''}</>
                        : `${money(f.priceCents, cur)}/mo`}
                    {f.requestedAt && <span className="pill warn pf-asked">Asked {ago(f.requestedAt)}</span>}
                  </div>
                </div>
                <span className={`pill ${pill}`}>{label}</span>
                {f.source !== 'plan' && (
                  <div className="row nowrap pf-actions">
                    {f.history?.length > 0 && (
                      <button className="sm ghost" aria-label={`History of ${f.name}`} aria-expanded={history === f.key} onClick={() => setHistory(history === f.key ? null : f.key)}>History</button>
                    )}
                    {f.on && <button className="sm" aria-label={`Stop ${f.name}`} onClick={() => { setStopping(f.key); setEditing(null); }}>Stop</button>}
                    <button className={`sm ${f.on ? '' : 'primary'}`} aria-label={`${f.on ? 'Extend' : 'Enable'} ${f.name}`} aria-expanded={editing === f.key}
                      onClick={() => { setEditing(editing === f.key ? null : f.key); setStopping(null); }}>{f.on ? 'Extend' : 'Enable'}</button>
                  </div>
                )}
              </div>
              <WaitingLinks d={d} f={f} onDone={done} />
              {editing === f.key && <EnableForm d={d} tenant={d.tenant} f={f} onDone={done} onCancel={() => setEditing(null)} />}
              {stopping === f.key && <StopForm tenant={d.tenant} f={f} onDone={done} onCancel={() => setStopping(null)} />}
              {history === f.key && <History list={f.history} cur={cur} />}
            </li>
          );
        })}
      </ul>
    </>
  );
}

/** The same in a side panel, for one business. */
export default function BusinessFeatures({ tenantId, focus, edit, onClose, onChanged }) {
  const [d, setD] = useState(null);
  const closeRef = useRef(null);
  useEffect(() => { closeRef.current?.focus(); }, []);
  useEffect(() => {
    const onKey = e => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  const paid = d?.features.filter(f => f.source === 'paid').length || 0;
  return (
    <div className="modal drawer" onClick={e => e.target === e.currentTarget && onClose()}>
      <div className="card pf-drawer" role="dialog" aria-modal="true" aria-labelledby="pf-h">
        <div className="row between nowrap">
          <div>
            <h2 id="pf-h">{d ? d.tenant.name : 'Entitlements'}</h2>
            {d && <p className="small muted">{d.tenant.plan.name} · {money(d.tenant.plan.priceCents, d.tenant.currency)}/mo{paid > 0 && ` · ${paid} paid add-on${paid > 1 ? 's' : ''}`}</p>}
          </div>
          <button ref={closeRef} className="sm" onClick={onClose} aria-label="Close"><Icon name="close" /></button>
        </div>
        <FeaturesPanel tenantId={tenantId} focus={focus} edit={edit} onChanged={onChanged} onLoad={setD} />
      </div>
    </div>
  );
}

/** This business's usage against its limits, and setting its own limit (more, less or none) instead of the plan's. */
function UsageLimits({ d, onChange }) {
  const [editing, setEditing] = useState(null);
  if (!d.usage) return null;
  return (
    <section className="pf-usage" aria-label="Usage limits">
      <h3 className="small">Usage limits</h3>
      <ul>
        {d.usage.map(u => (
          <li key={u.key}>
            <div className="pf-usage-row">
              <span className="grow">{u.label}</span>
              <Meter u={u} />
              {u.custom && <span className="pill info" title={u.note || ''}>Own limit</span>}
              <button className="sm ghost" aria-expanded={editing === u.key} aria-label={`Change the ${u.label.toLowerCase()} limit`}
                onClick={() => setEditing(editing === u.key ? null : u.key)}>Change</button>
            </div>
            {editing === u.key && <LimitForm tenant={d.tenant} u={u} onDone={usage => { onChange(usage); setEditing(null); }} onCancel={() => setEditing(null)} />}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** "12 / 50" with a bar; amber near the limit, red at it. */
export function Meter({ u }) {
  const pct = u.limit == null ? 0 : u.limit === 0 ? 100 : Math.min(100, Math.round((u.used / u.limit) * 100));
  const tone = u.limit == null ? '' : pct >= 100 ? 'bad' : pct >= 80 ? 'warn' : 'ok';
  return (
    <span className="meter-wrap">
      <span className="small"><b>{u.used.toLocaleString()}</b>{u.limit == null ? ' · no limit' : ` / ${u.limit.toLocaleString()}`}</span>
      {u.limit != null && <span className={`meter ${tone}`} role="meter" aria-valuemin={0} aria-valuemax={u.limit} aria-valuenow={u.used}
        aria-label={`${u.label}: ${u.used} of ${u.limit}`}><span style={{ width: `${pct}%` }} /></span>}
    </span>
  );
}

function LimitForm({ tenant, u, onDone, onCancel }) {
  const { toast } = useApp();
  const act = useAction();
  const [value, setValue] = useState(u.limit == null ? '' : String(u.limit));
  const [none, setNone] = useState(u.custom && u.limit == null);
  const [note, setNote] = useState(u.note || '');
  const send = act(async body => {
    const usage = await api(`/platform/tenants/${tenant.id}/limits/${u.key}`, { method: 'PUT', body });
    toast(body.reset ? `${u.label}: back to the plan's limit` : `${u.label} limit saved for ${tenant.name}`);
    onDone(usage);
  });
  const submit = e => {
    e.preventDefault();
    send(none ? { unlimited: true, note } : { value: Number(value), note });
  };
  return (
    <form className="pf-form" onSubmit={submit}>
      <p className="small muted">Plan's limit: {u.planLimit == null ? 'no limit' : u.planLimit}. This business's own limit replaces it until you reset it.</p>
      <div className="pf-fields">
        <label>Limit<input inputMode="numeric" required={!none} disabled={none} value={value} onChange={e => setValue(e.target.value.replace(/\D/g, ''))} /></label>
        <label className="check pf-forever"><input type="checkbox" checked={none} onChange={e => setNone(e.target.checked)} /> No limit</label>
        <label className="wide">Why (optional)<input maxLength={120} placeholder="Second branch opening" value={note} onChange={e => setNote(e.target.value)} /></label>
      </div>
      <div className="row">
        <button className="primary">Save limit</button>
        {u.custom && <button type="button" onClick={() => send({ reset: true })}>Back to the plan's limit</button>}
        <button type="button" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}

/** Payment links sent for this add-on that the owner has not paid yet. */
function WaitingLinks({ d, f, onDone }) {
  const { toast } = useApp();
  const act = useAction();
  const links = (d.payments || []).filter(p => p.feature === f.key && p.status === 'pending' && p.via === 'link');
  if (!links.length) return null;
  const copy = act(async url => {
    await navigator.clipboard.writeText(url);
    toast('Payment link copied');
  });
  const cancel = act(async p => {
    if (!await ask(`Cancel the ${money(Number(p.amountCents), p.currency)} payment link for ${f.name}? The owner can no longer pay it.`, 'Cancel link', { cancel: 'Keep it' })) return;
    onDone(await api(`/platform/tenants/${d.tenant.id}/addon-payments/${p.id}/cancel`, { method: 'POST' }));
    toast('Payment link cancelled');
  });
  return (
    <div className="pf-links">
      {links.map(p => (
        <div key={p.id} className="pf-link">
          <span className="grow"><b>Link sent</b> · {money(Number(p.amountCents), p.currency)} for {p.months} month{p.months > 1 ? 's' : ''}
            <span className="muted"> · {ago(p.createdAt)} · open until {day(p.expiresAt)}</span></span>
          <button className="sm ghost" aria-label={`Copy the payment link for ${f.name}`} onClick={() => copy(p.linkUrl)}>Copy link</button>
          <button className="sm" aria-label={`Cancel the payment link for ${f.name}`} onClick={() => cancel(p)}>Cancel link</button>
        </div>
      ))}
    </div>
  );
}

/**
 * Switch an add-on on: payment received (amount, months, reference), free for a while (until, reason), or send the
 * owner a payment link that switches it on when paid.
 */
function EnableForm({ d, tenant, f, onDone, onCancel }) {
  const { toast } = useApp();
  const act = useAction();
  const id = useId();
  const [kind, setKind] = useState(f.source === 'free' || f.source === 'legacy' ? 'free' : 'paid');
  const [months, setMonths] = useState(1);
  const [amount, setAmount] = useState(null); // null: price × months
  const [reference, setReference] = useState('');
  const [note, setNote] = useState('');
  const [forever, setForever] = useState(false);
  const [until, setUntil] = useState(isoDay(new Date(Date.now() + 30 * 86400000)));
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const cur = tenant.currency;
  const payFor = m => (kind === 'link' ? d.terms?.find(t => t.months === m)?.payFor ?? m : m);
  const total = amount ?? (f.priceCents * payFor(months)) / 100;
  const linkWaiting = (d.payments || []).some(p => p.feature === f.key && p.status === 'pending' && p.via === 'link');
  // Paid time bought early starts when the current paid time ends.
  const from = f.on && !f.grace && f.until && ['paid', 'trial', 'free'].includes(f.source) && new Date(f.until) > new Date() ? new Date(f.until) : new Date();
  const runsTo = addMonths(from, months);

  const submit = act(async e => {
    e.preventDefault();
    setErr('');
    if (kind === 'paid' && reference.trim().length < 3) return setErr('Enter the payment reference (UPI, bank or receipt number)');
    if (kind === 'paid' && !(Number(total) >= 0)) return setErr('Enter the amount received');
    if (kind === 'free' && !note.trim()) return setErr('Say why it is free, for example a pilot or goodwill');
    if (kind === 'link' && !(Number(total) >= 1)) return setErr('Enter the amount to ask for');
    if (kind === 'link' && linkWaiting) return setErr('A link for this add-on is already waiting. Cancel it first.');
    const body = kind === 'paid'
      ? { kind, months, amountCents: Math.round(Number(total) * 100), reference: reference.trim(), note: note.trim() }
      : kind === 'link' ? { months, amountCents: Math.round(Number(total) * 100), note: note.trim() }
        : { kind, note: note.trim(), ...(forever ? {} : { until }) };
    setBusy(true);
    try {
      const next = await api(`/platform/tenants/${tenant.id}/features/${f.key}${kind === 'link' ? '/link' : ''}`, { method: 'POST', body });
      toast(kind === 'link' ? `Payment link emailed to the owner of ${tenant.name}. ${f.name} switches on when it is paid.`
        : `${f.name} is on for ${tenant.name}. The owner has been emailed.`);
      onDone(next);
    } finally {
      setBusy(false);
    }
  });

  return (
    <form className="pf-form" onSubmit={submit} noValidate>
      <fieldset className="pf-kind">
        <legend className="sr-only">How it is paid</legend>
        <label className={kind === 'paid' ? 'on' : ''}><input type="radio" name={`${id}-k`} checked={kind === 'paid'} onChange={() => setKind('paid')} />
          <span><b>Payment received</b><span className="small muted">UPI, bank transfer or cash</span></span></label>
        <label className={kind === 'free' ? 'on' : ''}><input type="radio" name={`${id}-k`} checked={kind === 'free'} onChange={() => setKind('free')} />
          <span><b>Free for a while</b><span className="small muted">Pilot, goodwill, a trial</span></span></label>
        {d.canSendLinks && (
          <label className={kind === 'link' ? 'on' : ''}><input type="radio" name={`${id}-k`} checked={kind === 'link'} onChange={() => { setKind('link'); setAmount(null); }} />
            <span><b>Send a payment link</b><span className="small muted">Owner pays online; it switches on by itself</span></span></label>
        )}
      </fieldset>
      {kind === 'link' ? (
        <div className="pf-fields">
          <label>Months
            <select value={months} onChange={e => { setMonths(Number(e.target.value)); setAmount(null); }}>
              {[1, 2, 3, 6, 12].map(m => <option key={m} value={m}>{m} month{m > 1 ? 's' : ''}</option>)}
            </select></label>
          <label>Amount to ask ({cur})
            <input inputMode="decimal" value={total} onChange={e => setAmount(e.target.value)} /></label>
          <label className="wide">Note for the owner (optional)
            <input maxLength={200} placeholder="Yearly price, 2 months free" value={note} onChange={e => setNote(e.target.value)} /></label>
          <p className="small muted wide">The owner gets an email with the link; it is also waiting on their Billing page for 7 days.
            When paid it runs until about <b>{day(runsTo)}</b>{amount === null && months === 12 ? ' · a year is charged as 10 months' : ''}.</p>
        </div>
      ) : kind === 'paid' ? (
        <div className="pf-fields">
          <label>Months
            <select value={months} onChange={e => { setMonths(Number(e.target.value)); setAmount(null); }}>
              {[1, 2, 3, 6, 12].map(m => <option key={m} value={m}>{m} month{m > 1 ? 's' : ''}</option>)}
            </select></label>
          <label>Amount received ({cur})
            <input inputMode="decimal" value={total} onChange={e => setAmount(e.target.value)} /></label>
          <label className="wide">Payment reference
            <input required maxLength={80} placeholder="UPI 4512 7789 0021" value={reference} onChange={e => { setReference(e.target.value); setErr(''); }} /></label>
          <p className="small muted wide">Runs {f.source === 'paid' ? `after the current paid time, ` : ''}until <b>{day(runsTo)}</b>
            {amount === null && ` · ${money(f.priceCents, cur)} × ${months}`}.</p>
        </div>
      ) : (
        <div className="pf-fields">
          <label>Free until
            <input type="date" disabled={forever} min={isoDay(new Date(Date.now() + 86400000))} value={until} onChange={e => setUntil(e.target.value)} /></label>
          <label className="check pf-forever"><input type="checkbox" checked={forever} onChange={e => setForever(e.target.checked)} /> No end date</label>
          <label className="wide">Why it is free
            <input required maxLength={200} placeholder="Pilot partner" value={note} onChange={e => { setNote(e.target.value); setErr(''); }} /></label>
        </div>
      )}
      {err && <p className="pf-err" role="alert">{err}</p>}
      <div className="row">
        <button className="primary" disabled={busy}>{busy ? 'Saving…' : kind === 'link' ? 'Email the payment link' : f.on ? 'Save and email the owner' : 'Switch on and email the owner'}</button>
        <button type="button" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}

function StopForm({ tenant, f, onDone, onCancel }) {
  const { toast } = useApp();
  const act = useAction();
  const [reason, setReason] = useState('');
  const submit = act(async e => {
    e.preventDefault();
    const next = await api(`/platform/tenants/${tenant.id}/features/${f.key}/stop`, { method: 'POST', body: { reason } });
    toast(`${f.name} is off for ${tenant.name}`);
    onDone(next);
  });
  return (
    <form className="pf-form" onSubmit={submit}>
      <p className="small"><b>{f.name} switches off straight away.</b> Nothing is deleted; switching it on again brings everything back.</p>
      <label>Reason (optional)<input maxLength={200} placeholder="Refunded" value={reason} onChange={e => setReason(e.target.value)} /></label>
      <div className="row"><button className="danger">Stop now</button><button type="button" onClick={onCancel}>Keep it on</button></div>
    </form>
  );
}

function History({ list, cur }) {
  return (
    <div className="tablewrap pf-history"><table>
      <thead><tr><th>Made</th><th>Kind</th><th>Runs</th><th className="num">Amount</th><th>Note</th></tr></thead>
      <tbody>
        {list.map(g => (
          <tr key={g.id}>
            <td className="small">{day(g.createdAt)}<div className="muted">{g.createdBy}</div></td>
            <td>{g.kind}{g.endedAt && <div className="small muted">Stopped {day(g.endedAt)}{g.endedReason ? `: ${g.endedReason}` : ''}</div>}</td>
            <td className="small">{day(g.startsAt)} → {g.endsAt ? day(g.endsAt) : 'no end'}</td>
            <td className="num">{g.amountCents != null ? money(Number(g.amountCents), cur) : '—'}</td>
            <td className="small">{[g.reference, g.note].filter(Boolean).join(' · ')}</td>
          </tr>
        ))}
      </tbody>
    </table></div>
  );
}
