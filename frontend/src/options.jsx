import { useEffect, useMemo, useState } from 'react';
import { money } from './lib.js';

export { cartKey, hasOptions, orderLine, parseKey, resolveLine } from './cartLines.js';

const EN = {
  choose: 'Choose one', chooseN: 'Choose {n}', upTo: 'Up to {n}', optional: 'Optional', required: 'Required', add: 'Add', soldOut: 'sold out',
};

/** Picks an item's size and add-ons, then adds it. labels: translated texts (see i18n billLabels / optionLabels). */
export function OptionPicker({ item, cur, onAdd, onClose, labels = {}, name, qtyStep = true }) {
  const L = { ...EN, ...labels };
  const fill = (s, n) => s.replace('{n}', n);
  const [sel, setSel] = useState(() => {
    // Start with the first available choice of each pick-one group that must be answered (usually the size).
    const s = {};
    for (const g of item.options) {
      s[g.id] = g.min >= 1 && g.max === 1 ? [g.choices.find(c => c.isAvailable)?.id].filter(Boolean) : [];
    }
    return s;
  });
  const [qty, setQty] = useState(1);
  useEffect(() => {
    const k = e => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);

  const ids = Object.values(sel).flat();
  const extra = item.options.flatMap(g => g.choices).filter(c => ids.includes(c.id)).reduce((a, c) => a + c.priceCents, 0);
  const missing = useMemo(() => item.options.filter(g => (sel[g.id] || []).length < g.min), [item, sel]);
  const toggle = (g, c) => setSel(s => {
    const cur2 = s[g.id] || [];
    if (g.max === 1) return { ...s, [g.id]: cur2.includes(c.id) && g.min === 0 ? [] : [c.id] };
    if (cur2.includes(c.id)) return { ...s, [g.id]: cur2.filter(x => x !== c.id) };
    if (cur2.length >= g.max) return s;
    return { ...s, [g.id]: [...cur2, c.id] };
  });
  const rule = g => (g.min === 1 && g.max === 1 ? L.choose : g.min > 0 ? fill(L.chooseN, g.min) + (g.max > g.min ? ` – ${g.max}` : '')
    : g.max > 1 ? fill(L.upTo, g.max) : L.optional);

  return (
    <div className="modal" onClick={e => e.target === e.currentTarget && onClose()}>
      <form className="card opt-pick" onSubmit={e => { e.preventDefault(); if (!missing.length) onAdd(ids, qty); }}>
        <h3>{name || item.name}</h3>
        {item.options.map(g => (
          <fieldset key={g.id} className="opt-group">
            <legend><b>{g.name}</b> <span className={`small ${g.min > 0 ? 'opt-req' : 'muted'}`}>{rule(g)}{g.min > 0 && ` · ${L.required}`}</span></legend>
            {g.choices.map(c => {
              const on = (sel[g.id] || []).includes(c.id);
              const full = !on && g.max > 1 && (sel[g.id] || []).length >= g.max;
              return (
                <label key={c.id} className={`opt-choice ${on ? 'on' : ''} ${!c.isAvailable ? 'off' : ''}`}>
                  <input type={g.max === 1 ? 'radio' : 'checkbox'} name={g.id} checked={on} disabled={!c.isAvailable || full}
                    onChange={() => toggle(g, c)} />
                  <span>{c.name}{!c.isAvailable && ` (${L.soldOut})`}</span>
                  {c.priceCents > 0 && <span className="opt-price">+{money(c.priceCents, cur)}</span>}
                </label>
              );
            })}
          </fieldset>
        ))}
        <div className="row between opt-foot">
          {qtyStep ? (
            <span className="stepper">
              <button type="button" onClick={() => setQty(q => Math.max(1, q - 1))} aria-label="One less">−</button><b>{qty}</b>
              <button type="button" onClick={() => setQty(q => Math.min(20, q + 1))} aria-label="One more">+</button>
            </span>
          ) : <span />}
          <button className="primary" disabled={missing.length > 0} autoFocus>
            {L.add} · {money((item.priceCents + extra) * qty, cur)}</button>
        </div>
        {missing.length > 0 && <p className="small muted">{missing.map(g => g.name).join(', ')}: {L.required.toLowerCase()}</p>}
      </form>
    </div>
  );
}
