import { useState } from 'react';
import { TEMPLATES } from '../../menuKinds.js';

/**
 * Adds a whole category from a template: the owner picks one (South Indian tiffins, Beverages…), keeps or removes
 * its common items, sets their prices, and chooses the kitchen station that makes them. Everything is made in one go.
 */
export default function CategoryTemplates({ stalls, perStall, currency, T, send, onClose, onMade }) {
  const [tpl, setTpl] = useState(null);
  const [form, setForm] = useState(null);
  const inr = currency === 'INR';

  const pick = t => {
    setTpl(t);
    setForm({ name: t.name, emoji: t.emoji, stallId: stalls[0]?.id || '', items: t.items.map(i => ({ ...i, keep: true, price: '' })) });
  };
  const setItem = (n, patch) => setForm(f => ({ ...f, items: f.items.map((i, k) => (k === n ? { ...i, ...patch } : i)) }));
  const kept = form?.items.filter(i => i.keep && i.name.trim()) || [];
  const missing = kept.filter(i => i.price === '' || Number.isNaN(Number(i.price)));

  const submit = async e => {
    e.preventDefault();
    const r = await send('/admin/categories/template', 'POST', {
      name: form.name, emoji: form.emoji, stallId: form.stallId,
      items: kept.map(i => ({ name: i.name.trim(), isVeg: i.isVeg, priceCents: Math.round(Number(i.price) * 100) })),
    }, `“${form.name}” added with ${kept.length} item${kept.length === 1 ? '' : 's'}`);
    if (r) onMade(r.id);
  };

  return (
    <div className="modal" data-unsaved={!!tpl} onClick={e => e.target === e.currentTarget && onClose()}>
      <div className="card tpl-box">
        {!tpl ? (
          <>
            <h3>Add a category from a template</h3>
            <p className="small muted">A section with its common items. You choose the prices and remove what you don't serve.</p>
            <div className="tpl-grid">
              {TEMPLATES.map(t => (
                <button key={t.key} className="tpl-card" onClick={() => pick(t)}>
                  <span className="tpl-emoji" aria-hidden="true">{t.emoji}</span>
                  <b>{t.name}</b>
                  <span className="small muted">{t.items.slice(0, 3).map(i => i.name).join(', ')}…</span>
                </button>
              ))}
            </div>
            <div className="row"><button onClick={onClose}>Cancel</button></div>
          </>
        ) : (
          <form className="form" onSubmit={submit}>
            <h3>{tpl.emoji} {tpl.name}</h3>
            <div className="row nowrap">
              <label style={{ flex: '0 0 76px' }}>Icon<input maxLength={4} value={form.emoji} onChange={e => setForm({ ...form, emoji: e.target.value })} /></label>
              <label style={{ flex: 1 }}>Category name<input required maxLength={40} value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} /></label>
            </div>
            <label>{perStall ? `${T.Stall} (the category and its items belong to it)` : `Kitchen ${T.stall} that makes these items`}
              <select value={form.stallId} onChange={e => setForm({ ...form, stallId: e.target.value })}>
                {stalls.map(s => <option key={s.id} value={s.id}>{s.emoji} {s.name}</option>)}
              </select>
            </label>
            <div className="row between">
              <b className="small">Items ({kept.length})</b>
              {inr && (
                <button type="button" className="ghost sm" onClick={() => setForm(f => ({ ...f, items: f.items.map(i => ({ ...i, price: i.price === '' ? String(i.typical) : i.price })) }))}>
                  Fill typical prices</button>
              )}
            </div>
            <ul className="tpl-items">
              {form.items.map((i, n) => (
                <li key={n} className={i.keep ? '' : 'off'}>
                  <input type="checkbox" checked={i.keep} onChange={e => setItem(n, { keep: e.target.checked })} aria-label={`Keep ${i.name || 'this item'}`} />
                  <input className="tpl-name" value={i.name} maxLength={80} onChange={e => setItem(n, { name: e.target.value })} aria-label="Item name" disabled={!i.keep} />
                  <button type="button" className={`sm ${i.isVeg ? '' : 'nv'}`} onClick={() => setItem(n, { isVeg: !i.isVeg })} disabled={!i.keep}
                    aria-label={`${i.name}: ${i.isVeg ? 'veg' : 'non-veg'}; change`}>
                    <i className={`veg-dot ${i.isVeg ? 'veg' : 'nonveg'}`} aria-hidden="true" />{i.isVeg ? 'Veg' : 'Non-veg'}</button>
                  <input className="tpl-price" type="number" min="0" step="0.01" value={i.price} required={i.keep} disabled={!i.keep}
                    placeholder={inr ? `₹${i.typical}` : 'Price'} aria-label={`Price of ${i.name}`} onChange={e => setItem(n, { price: e.target.value })} />
                </li>
              ))}
            </ul>
            <button type="button" className="ghost sm" style={{ justifySelf: 'start' }}
              onClick={() => setForm(f => ({ ...f, items: [...f.items, { name: '', isVeg: true, keep: true, price: '', typical: 0 }] }))}>+ Another item</button>
            {inr && <p className="small muted">Grey prices are typical ones, as a hint. Your own prices are what guests pay.</p>}
            <div className="row">
              <button className="primary" disabled={!kept.length || missing.length > 0 || !form.stallId}>
                Add category{kept.length ? ` with ${kept.length} item${kept.length === 1 ? '' : 's'}` : ''}</button>
              <button type="button" onClick={() => setTpl(null)}>Back</button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
