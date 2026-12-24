import { useState } from 'react';
import { Link } from 'react-router';
import { useApp } from '../../app-context.jsx';
import { useAction, useData, useSubmit } from '../../hooks.js';
import { api, terms } from '../../lib.js';
import TableWrap from '../../components/TableWrap.jsx';
import { ask, FormError, Wait } from '../../ui.jsx';

export default function Stalls() {
  const { me, toast } = useApp();
  const T = terms(me.tenant.businessType);
  const [d, reload, error] = useData('/admin/stalls');
  const act = useAction();
  const [form, setForm] = useState({ emoji: '🌮', name: '', cuisine: '' });
  const [numbering, setNumbering] = useState(null); // the stall whose number series is being edited
  const [add, refused, adding] = useSubmit(async () => {
    await api('/admin/stalls', { method: 'POST', body: form });
    setForm({ emoji: '🌮', name: '', cuisine: '' });
    toast(`${T.Stall} added`);
    reload();
  });
  if (!d) return <Wait error={error} retry={reload} />;
  const full = d.stalls.length >= d.maxStalls;

  const toggle = act(async s => {
    if (s.isOpen && !await ask(`Close ${s.name}? Customers can't order from it until you open it again.`, `Close ${T.stall}`)) return;
    await api(`/admin/stalls/${s.id}`, { method: 'PATCH', body: { isOpen: !s.isOpen } });
    reload();
  });
  const remove = act(async s => {
    if (!await ask(`Remove ${s.name}? Its menu is hidden and its staff accounts are deactivated. Past orders stay in reports.`, 'Remove')) return;
    await api(`/admin/stalls/${s.id}`, { method: 'DELETE' });
    toast(`${T.Stall} removed`);
    reload();
  });
  const saveSeries = act(async (s, body) => {
    const r = await api(`/admin/stalls/${s.id}`, { method: 'PATCH', body });
    toast(r.renumbered != null ? `${s.name}: ${r.renumbered} item${r.renumbered === 1 ? '' : 's'} renumbered` : `${s.name}: numbers saved`);
    setNumbering(null);
    reload();
    return true;
  });

  return (
    <div className="card">
      <div className="row between"><h3>Your {T.stalls}</h3>
        <span className="pill info">{d.stalls.length} of {d.maxStalls >= 999 ? 'unlimited' : d.maxStalls} on {d.planName} plan</span></div>
      <TableWrap><table>
        <thead><tr><th>{T.Stall}</th><th>{T.place === 'food court' ? 'Cuisine' : 'Section'}</th><th className="num">Items</th>
          <th title="Item numbers for the counter keypad">Item numbers</th><th>Status</th><th><span className="sr-only">Actions</span></th></tr></thead>
        <tbody>
          {d.stalls.map(s => (
            <tr key={s.id}>
              <td>{s.emoji} {s.name}</td><td>{s.cuisine}</td><td className="num">{s.itemCount}</td>
              <td>
                <button type="button" className="link-btn" title="Change these item numbers" onClick={() => setNumbering(s)}>
                  {s.series ? `${s.series.from}–${s.series.to}` : '—'}
                </button>
                {s.series && !s.series.custom && <span className="small muted"> default</span>}
                {s.itemCount > 0 && s.minCode != null && (
                  <div className="small muted">in use: {s.minCode === s.maxCode ? s.minCode : `${s.minCode}–${s.maxCode}`}</div>
                )}
              </td>
              <td><span className={`pill ${s.isOpen ? 'ok' : ''}`}>{s.isOpen ? 'Open' : 'Closed'}</span></td>
              <td className="acts"><button className="sm" onClick={() => toggle(s)}>{s.isOpen ? 'Close' : 'Open'}</button>
                <button className="sm" onClick={() => setNumbering(s)}>Numbers</button>
                <button className="sm danger" onClick={() => remove(s)}>Remove</button></td>
            </tr>
          ))}
        </tbody>
      </table></TableWrap>
      <h3 className="mt">Add a {T.stall}</h3>
      {full ? <div className="banner warn"><span>You have reached the {T.stall} limit of your plan.</span><Link className="btn sm" to="/staff/billing">See plans</Link></div> : (
        <form className="inline-form" onSubmit={add}>
          <label className="f-s">Icon<input value={form.emoji} onChange={e => setForm({ ...form, emoji: e.target.value })} /></label>
          <label>{T.Stall} name<input required maxLength={60} value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} /></label>
          <label>{T.place === 'food court' ? 'Cuisine' : 'Section'}<input placeholder={T.place === 'food court' ? 'e.g. South Indian' : 'e.g. Burgers'} maxLength={60} value={form.cuisine} onChange={e => setForm({ ...form, cuisine: e.target.value })} /></label>
          <button className="primary" disabled={adding}>Add {T.stall}</button>
          <FormError>{refused}</FormError>
        </form>
      )}
      {numbering && <NumberSeries stall={numbering} T={T} onClose={() => setNumbering(null)} onSave={body => saveSeries(numbering, body)} />}
    </div>
  );
}

const MAX = 99999;

/** A stall's custom item number series (e.g. 1001–1099); new items take the next free number in it. */
function NumberSeries({ stall, T, onClose, onSave }) {
  const s = stall.series || { from: '', to: '', custom: false };
  const [from, setFrom] = useState(String(s.from));
  const [to, setTo] = useState(String(s.to));
  const [renumber, setRenumber] = useState(false);
  const [saving, setSaving] = useState(false);
  const f = Number(from), t = Number(to);
  const whole = n => Number.isInteger(n) && n >= 1 && n <= MAX;
  const problem = !whole(f) || !whole(t) ? `Use whole numbers from 1 to ${MAX}.`
    : t < f ? 'The last number must not be below the first.'
    : t - f + 1 < stall.itemCount && renumber ? `${t - f + 1} numbers are not enough for ${stall.itemCount} items.` : '';
  const changed = !s.custom || f !== s.from || t !== s.to;
  const run = async body => { setSaving(true); try { await onSave(body); } finally { setSaving(false); } };
  const submit = e => {
    e.preventDefault();
    if (problem) return;
    const body = changed ? { codeFrom: f, codeTo: t } : {};
    if (renumber) body.renumber = true;
    if (!Object.keys(body).length) { onClose(); return; }
    run(body);
  };
  return (
    <div className="modal" onClick={e => e.target === e.currentTarget && onClose()} onKeyDown={e => e.key === 'Escape' && onClose()}>
      <form className="card form" onSubmit={submit}>
        <h3>Item numbers · {stall.emoji} {stall.name}</h3>
        <p className="small muted">New items in this {T.stall} get the next free number in this range, so staff can tell the {T.stall} from the number on the counter keypad.
          {!s.custom && ` It now uses the default range ${s.from}–${s.to}.`}</p>
        <div className="row" style={{ gap: 12 }}>
          <label style={{ flex: 1 }}>From
            <input type="number" min="1" max={MAX} step="1" required autoFocus value={from} aria-invalid={!!problem && !whole(f)} onChange={e => setFrom(e.target.value)} />
          </label>
          <label style={{ flex: 1 }}>To
            <input type="number" min="1" max={MAX} step="1" required value={to} aria-invalid={!!problem && (!whole(t) || t < f)} onChange={e => setTo(e.target.value)} />
          </label>
        </div>
        {problem && <p className="small bad-text">{problem}</p>}
        {stall.itemCount > 0 && (
          <label className="check"><input type="checkbox" checked={renumber} onChange={e => setRenumber(e.target.checked)} />
            Renumber this {T.stall}'s {stall.itemCount} item{stall.itemCount === 1 ? '' : 's'} into the range (keeps their order)</label>
        )}
        {renumber && <p className="small muted">Staff who know the old numbers will need the new ones. Numbers used by other {T.stalls} are skipped.</p>}
        <div className="row">
          <button className="primary" disabled={saving || !!problem}>{saving ? 'Saving…' : 'Save'}</button>
          <button type="button" onClick={onClose}>Cancel</button>
          {s.custom && (
            <button type="button" className="ghost" disabled={saving} style={{ marginLeft: 'auto' }}
              onClick={() => run(renumber ? { codeFrom: null, codeTo: null, renumber: true } : { codeFrom: null, codeTo: null })}>
              Use default
            </button>
          )}
        </div>
      </form>
    </div>
  );
}
