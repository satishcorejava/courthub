import { useEffect, useState } from 'react';
import { money } from '../../lib.js';
import Icon from '../../components/Icon.jsx';

const blankGroup = kind => (kind === 'size'
  ? { name: 'Size', min: 1, max: 1, choices: [{ name: 'Regular', price: '0' }, { name: 'Large', price: '' }] }
  : { name: 'Extras', min: 0, max: 3, choices: [{ name: '', price: '' }] });

/** Turns the editor's rows into what the server stores. */
export function toBody(groups) {
  return groups.map(g => ({
    id: g.id, name: g.name.trim(), min: Number(g.min), max: Number(g.max),
    choices: g.choices.map(c => ({ id: c.id, name: c.name.trim(), priceCents: Math.round((parseFloat(c.price) || 0) * 100), isAvailable: c.isAvailable !== false })),
  }));
}

/** "Size: Regular, Large +₹50 · Extras: Cheese +₹20" — a short line for the menu list. */
export function optionsSummary(options, currency) {
  return (options || []).map(g => `${g.name}: ${g.choices.map(c => c.name + (c.priceCents ? ` +${money(c.priceCents, currency)}` : '')).join(', ')}`).join(' · ');
}

/** Sizes and add-ons of one item: groups such as "Size" (pick one) and "Extras" (pick up to 3), each with priced choices. */
export default function OptionsEditor({ item, currency, onClose, onSave }) {
  const [groups, setGroups] = useState(() => (item.options || []).map(g => ({
    id: g.id, name: g.name, min: g.min, max: g.max,
    choices: g.choices.map(c => ({ id: c.id, name: c.name, price: String(c.priceCents / 100), isAvailable: c.isAvailable })),
  })));
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const k = e => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);

  const [first] = useState(() => JSON.stringify(groups));
  const setG = (gi, patch) => setGroups(gs => gs.map((g, i) => (i === gi ? { ...g, ...patch } : g)));
  const setC = (gi, ci, patch) => setGroups(gs => gs.map((g, i) => (i !== gi ? g : { ...g, choices: g.choices.map((c, j) => (j === ci ? { ...c, ...patch } : c)) })));
  const move = (gi, d) => setGroups(gs => { const n = [...gs]; const j = gi + d; if (j < 0 || j >= n.length) return gs; [n[gi], n[j]] = [n[j], n[gi]]; return n; });
  const kind = g => (g.min >= 1 ? (g.max === 1 ? 'one' : 'some') : 'any');
  const setKind = (gi, g, k) => setG(gi, k === 'one' ? { min: 1, max: 1 } : k === 'some' ? { min: 1, max: Math.max(2, g.max) } : { min: 0, max: Math.max(1, g.max) });

  const save = async e => {
    e.preventDefault();
    setBusy(true);
    try { await onSave(toBody(groups)); } finally { setBusy(false); }
  };

  return (
    <div className="modal" data-unsaved={JSON.stringify(groups) !== first} onClick={e => e.target === e.currentTarget && onClose()}>
      <form className="card opt-edit" onSubmit={save}>
        <h3>Sizes and add-ons · {item.name}</h3>
        <p className="small muted">The price of each choice is added to {money(item.priceCents, currency)}. Customers pick them on every ordering screen,
          and the kitchen sees them on the ticket.</p>
        {groups.length === 0 && <p className="muted">No sizes or add-ons yet.</p>}
        {groups.map((g, gi) => (
          <fieldset key={g.id || `n${gi}`} className="opt-eg">
            <div className="row opt-eg-head">
              <input aria-label="Group name" placeholder="Group name, e.g. Size" required maxLength={40} value={g.name} onChange={e => setG(gi, { name: e.target.value })} />
              <select aria-label={`How many ${g.name || 'choices'}`} value={kind(g)} onChange={e => setKind(gi, g, e.target.value)}>
                <option value="one">Must pick one</option>
                <option value="some">Must pick at least {g.min > 1 ? g.min : 1}</option>
                <option value="any">Optional</option>
              </select>
              {g.max > 1 || kind(g) !== 'one' ? (
                <label className="small row">Up to
                  <input type="number" min={Math.max(1, g.min)} max="20" style={{ width: 64 }} value={g.max} aria-label="Most choices"
                    onChange={e => setG(gi, { max: Math.max(1, Math.min(20, Number(e.target.value) || 1)) })} /></label>
              ) : null}
              <span className="grow" />
              <button type="button" className="ghost sm" onClick={() => move(gi, -1)} disabled={gi === 0} aria-label="Move group up">↑</button>
              <button type="button" className="ghost sm" onClick={() => move(gi, 1)} disabled={gi === groups.length - 1} aria-label="Move group down">↓</button>
              <button type="button" className="ghost sm danger" onClick={() => setGroups(gs => gs.filter((_, i) => i !== gi))}>Remove group</button>
            </div>
            {g.choices.map((c, ci) => (
              <div key={c.id || `c${ci}`} className="row opt-ec">
                <input aria-label="Choice name" placeholder="Choice, e.g. Large" required maxLength={60} value={c.name} onChange={e => setC(gi, ci, { name: e.target.value })} />
                <label className="small row">+<input type="number" min="0" step="0.01" placeholder="0" style={{ width: 90 }} value={c.price} aria-label={`Extra price for ${c.name || 'this choice'}`}
                  onChange={e => setC(gi, ci, { price: e.target.value })} /></label>
                <label className="small row"><input type="checkbox" checked={c.isAvailable !== false} onChange={e => setC(gi, ci, { isAvailable: e.target.checked })} /> Available</label>
                <button type="button" className="ghost sm" disabled={g.choices.length === 1} aria-label={`Remove ${c.name || 'choice'}`}
                  onClick={() => setG(gi, { choices: g.choices.filter((_, j) => j !== ci) })}><Icon name="close" /></button>
              </div>
            ))}
            <button type="button" className="ghost sm" onClick={() => setG(gi, { choices: [...g.choices, { name: '', price: '' }] })}>+ Add a choice</button>
          </fieldset>
        ))}
        <div className="row">
          {!groups.some(g => g.min >= 1 && g.max === 1) && (
            <button type="button" className="sm" onClick={() => setGroups(gs => [blankGroup('size'), ...gs])}>+ Sizes</button>)}
          {groups.length < 10 && <button type="button" className="sm" onClick={() => setGroups(gs => [...gs, blankGroup('extras')])}>+ Add-ons</button>}
        </div>
        <div className="row between mt">
          <button type="button" className="ghost" onClick={onClose}>Cancel</button>
          <button className="primary" disabled={busy}>{busy ? 'Saving…' : 'Save options'}</button>
        </div>
      </form>
    </div>
  );
}
