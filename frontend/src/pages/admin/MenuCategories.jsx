import { useMemo, useState } from 'react';
import { useApp } from '../../app-context.jsx';
import { useAction, useData } from '../../hooks.js';
import { api, MENU_LANGS, money, terms } from '../../lib.js';
import { CATEGORY_CHANNELS, hoursText, moved } from '../../menuGroups.js';
import CategoryRules from './CategoryRules.jsx';
import CategoryTemplates from './CategoryTemplates.jsx';
import { Upsell } from '../../features.jsx';
import { ask, Wait } from '../../ui.jsx';

/**
 * The owner arranges the menu: categories (Starters, Mains…), their order, which items are in each and in what order.
 * Categories only decide how the menu is grouped; kitchen stations still decide which kitchen cooks an item.
 * Everything can be reordered by dragging or with the ↑ ↓ buttons (keyboard).
 */
export default function MenuCategories() {
  const { me, toast } = useApp();
  const T = terms(me.tenant.businessType);
  const cur = me.tenant.currency;
  const [d, reload, error, setD] = useData('/admin/categories');
  const [stallsD] = useData('/admin/stalls');
  const act = useAction();
  const [openId, setOpenId] = useState(null);
  const [picked, setPicked] = useState([]); // items ticked for "Move to…"
  const [editing, setEditing] = useState(null); // category being renamed
  const [newCat, setNewCat] = useState({ name: '', emoji: '', stallId: '' });
  const [drag, setDrag] = useState(null); // { kind: 'cat' | 'item', id }
  const [templates, setTemplates] = useState(false);

  const stalls = stallsD?.stalls || [];
  const stallName = id => stalls.find(s => s.id === id)?.name || '';
  const cats = d?.categories || [];
  const open = cats.find(c => c.id === openId) || cats[0];
  const counts = useMemo(() => {
    const m = {};
    for (const i of d?.items || []) m[i.categoryId] = (m[i.categoryId] || 0) + 1;
    return m;
  }, [d]);
  const inOpen = (d?.items || []).filter(i => open && i.categoryId === open.id).sort((a, b) => a.sort - b.sort);

  if (!d) return <Wait error={error} retry={reload} />;

  // Every change returns the whole arrangement, so the screen always shows what is saved.
  const send = act(async (path, method, body, msg) => {
    const r = await api(path, { method, body });
    setD(r);
    if (msg) toast(msg);
    return r;
  });
  // After a ↑/↓ move the row is re-placed, which drops keyboard focus; put it back on the same arrow
  // (or the other one, once the row reaches the top or bottom) so the key can be pressed again.
  const refocus = e => {
    const label = e?.currentTarget?.getAttribute('aria-label');
    if (!label) return;
    setTimeout(() => {
      const el = document.querySelector(`[aria-label="${CSS.escape(label)}"]`);
      const other = document.querySelector(`[aria-label="${CSS.escape(label.replace(/ (up|down)$/, m => (m === ' up' ? ' down' : ' up')))}"]`);
      (el && !el.disabled ? el : other)?.focus();
    }, 0);
  };
  const orderCats = (ids, e) => send('/admin/categories/order', 'PUT', { ids }).then(r => { refocus(e); return r; });
  const orderItems = (ids, e) => send(`/admin/categories/${open.id}/items/order`, 'PUT', { ids }).then(r => { refocus(e); return r; });
  const create = async e => {
    e.preventDefault();
    const r = await send('/admin/categories', 'POST', { name: newCat.name, emoji: newCat.emoji, stallId: d.perStall ? newCat.stallId || stalls[0]?.id : undefined },
      `Category “${newCat.name}” added`);
    if (r) { setNewCat({ name: '', emoji: '', stallId: newCat.stallId }); setOpenId(r.id); }
  };
  const remove = async c => {
    if (!await ask(`Delete the category “${c.name}”?`, 'Delete')) return;
    if (await send(`/admin/categories/${c.id}`, 'DELETE', undefined, `“${c.name}” deleted`)) setOpenId(null);
  };
  const moveTo = async catId => {
    const to = cats.find(c => c.id === catId);
    if (!to || !picked.length) return;
    if (await send(`/admin/categories/${catId}/items`, 'POST', { itemIds: picked }, `${picked.length} item${picked.length > 1 ? 's' : ''} moved to “${to.name}”`)) setPicked([]);
  };
  const onDrop = (kind, targetId) => {
    if (!drag || drag.kind !== kind || drag.id === targetId) return;
    if (kind === 'cat') { const ids = cats.map(c => c.id); orderCats(moved(ids, drag.id, 0, ids.indexOf(targetId))); }
    else { const ids = inOpen.map(i => i.id); orderItems(moved(ids, drag.id, 0, ids.indexOf(targetId))); }
    setDrag(null);
  };
  // A food court's item can only go into its own stall's categories.
  const targets = open ? cats.filter(c => c.id !== open.id && (!d.perStall || c.stallId === open.stallId)) : [];

  return (
    <div className="mc">
      <section className="card mc-cats" aria-labelledby="mc-cats-h">
        <div className="row between"><h3 id="mc-cats-h">Categories</h3><span className="small muted">{cats.length}</span></div>
        <p className="small muted">How guests and staff see your menu grouped. Drag to reorder. Kitchen {T.stalls} are not affected.</p>
        {d.smart ? (
          <PopularRow pop={d.popular} items={d.items}
            onToggle={on => send('/admin/categories/popular', 'PUT', { enabled: on }, on ? 'Popular section is on' : 'Popular section is off')} />
        ) : <Upsell feature="smart_menu" compact />}
        <ol className="mc-list">
          {cats.map((c, n) => (
            <li key={c.id} className={`mc-cat ${open?.id === c.id ? 'on' : ''} ${drag?.id === c.id ? 'dragging' : ''} ${c.isAvailable ? '' : 'off'}`}
              draggable onDragStart={() => setDrag({ kind: 'cat', id: c.id })} onDragEnd={() => setDrag(null)}
              onDragOver={e => drag?.kind === 'cat' && e.preventDefault()} onDrop={() => onDrop('cat', c.id)}>
              <span className="mc-grip" aria-hidden="true">⋮⋮</span>
              <button className="mc-pick" onClick={() => { setOpenId(c.id); setPicked([]); }} aria-current={open?.id === c.id ? 'true' : undefined}>
                <span className="mc-emoji" aria-hidden="true">{c.emoji || '🍽️'}</span>
                <span className="mc-name">{c.name}{d.perStall && <small>{stallName(c.stallId)}</small>}
                  {(c.hours || (c.channels && c.channels.length < CATEGORY_CHANNELS.length)) && (
                    <small className="mc-rules">{[c.hours && `Served ${hoursText(c.hours)}`,
                      c.channels?.length < CATEGORY_CHANNELS.length && CATEGORY_CHANNELS.filter(x => c.channels.includes(x[0])).map(x => x[1].split(' (')[0]).join(', ') + ' only']
                      .filter(Boolean).join(' · ')}</small>
                  )}</span>
                <span className="mc-count">{counts[c.id] || 0}<span className="sr-only"> items</span></span>
                {!c.isAvailable && <span className="pill bad">Sold out</span>}
              </button>
              <span className="mc-arrows">
                <button className="ghost sm" disabled={n === 0} onClick={e => orderCats(moved(cats.map(x => x.id), c.id, -1), { currentTarget: e.currentTarget })} aria-label={`Move ${c.name} up`}>↑</button>
                <button className="ghost sm" disabled={n === cats.length - 1} onClick={e => orderCats(moved(cats.map(x => x.id), c.id, 1), { currentTarget: e.currentTarget })} aria-label={`Move ${c.name} down`}>↓</button>
              </span>
            </li>
          ))}
        </ol>
        <form className="mc-add" onSubmit={create}>
          <input aria-label="Icon (an emoji)" placeholder="Icon" maxLength={4} value={newCat.emoji} onChange={e => setNewCat({ ...newCat, emoji: e.target.value })} className="mc-emoji-in" />
          <input aria-label="New category name" placeholder="New category, e.g. Starters" required maxLength={40} value={newCat.name}
            onChange={e => setNewCat({ ...newCat, name: e.target.value })} />
          {d.perStall && (
            <select aria-label={T.Stall} value={newCat.stallId || stalls[0]?.id || ''} onChange={e => setNewCat({ ...newCat, stallId: e.target.value })}>
              {stalls.map(s => <option key={s.id} value={s.id}>{s.emoji} {s.name}</option>)}
            </select>
          )}
          <button className="primary">Add</button>
        </form>
        {d.smart && <button className="ghost sm mc-tpl" onClick={() => setTemplates(true)}>From a template: tiffins, beverages, desserts…</button>}
      </section>

      {open && (
        <section className="card mc-items" aria-labelledby="mc-items-h">
          <div className="mc-head">
            <h3 id="mc-items-h"><span aria-hidden="true">{open.emoji}</span> {open.name}</h3>
            <div className="row">
              <label className="check" title="Turn off when the whole section is sold out for today">
                <input type="checkbox" checked={open.isAvailable}
                  onChange={e => send(`/admin/categories/${open.id}`, 'PATCH', { isAvailable: e.target.checked },
                    e.target.checked ? `“${open.name}” is back on the menu` : `Everything in “${open.name}” is sold out`)} />
                On the menu today</label>
              <button className="sm" onClick={() => setEditing({ ...open, translations: open.translations || {} })}>Rename</button>
              <button className="sm danger" onClick={() => remove(open)} disabled={(counts[open.id] || 0) > 0}
                title={(counts[open.id] || 0) > 0 ? 'Move its items to another category first' : undefined}>Delete</button>
            </div>
          </div>
          {!open.isAvailable && <div className="banner warn"><span>Sold out today: guests see these items as sold out and cannot order them.</span></div>}
          <details className="cr-details" open={!!(open.hours || open.imageUrl || open.color || (open.channels?.length < CATEGORY_CHANNELS.length)) || undefined}>
            <summary>When and where · tile</summary>
            {d.smart ? <CategoryRules key={open.id} cat={open} timeZone={d.timeZone} send={send} act={act} />
              : <Upsell feature="smart_menu" compact />}
          </details>

          {inOpen.length === 0 && <p className="muted">No items here yet. Tick items in another category and move them here, or choose this category when adding an item.</p>}
          <ol className="mc-list">
            {inOpen.map((i, n) => (
              <li key={i.id} className={`mc-item ${drag?.id === i.id ? 'dragging' : ''}`}
                draggable onDragStart={() => setDrag({ kind: 'item', id: i.id })} onDragEnd={() => setDrag(null)}
                onDragOver={e => drag?.kind === 'item' && e.preventDefault()} onDrop={() => onDrop('item', i.id)}>
                <span className="mc-grip" aria-hidden="true">⋮⋮</span>
                <label className="mc-item-main">
                  <input type="checkbox" checked={picked.includes(i.id)}
                    onChange={e => setPicked(p => (e.target.checked ? [...p, i.id] : p.filter(x => x !== i.id)))} />
                  {i.code != null && <span className="nt-code">{i.code}</span>}
                  <i className={`veg-dot ${i.isVeg ? 'veg' : 'nonveg'}`} aria-hidden="true" />
                  <span className="mc-iname">{i.name}{!d.perStall && stalls.length > 1 && <small>{stallName(i.stallId)}</small>}</span>
                  {!i.isAvailable && <span className="pill">sold out</span>}
                  <span className="num muted">{money(i.priceCents, cur)}</span>
                </label>
                <span className="mc-arrows">
                  <button className="ghost sm" disabled={n === 0} onClick={e => orderItems(moved(inOpen.map(x => x.id), i.id, -1), { currentTarget: e.currentTarget })} aria-label={`Move ${i.name} up`}>↑</button>
                  <button className="ghost sm" disabled={n === inOpen.length - 1} onClick={e => orderItems(moved(inOpen.map(x => x.id), i.id, 1), { currentTarget: e.currentTarget })} aria-label={`Move ${i.name} down`}>↓</button>
                </span>
              </li>
            ))}
          </ol>

          {inOpen.length > 0 && (
            <div className="mc-bulk" aria-live="polite">
              <button className="sm ghost" onClick={() => setPicked(picked.length === inOpen.length ? [] : inOpen.map(i => i.id))}>
                {picked.length === inOpen.length ? 'Clear' : 'Select all'}</button>
              <span className="small muted">{picked.length ? `${picked.length} selected` : 'Tick items to move them'}</span>
              <select aria-label="Move the selected items to" value="" disabled={!picked.length || !targets.length} onChange={e => moveTo(e.target.value)}>
                <option value="">Move to…</option>
                {targets.map(c => <option key={c.id} value={c.id}>{c.emoji} {c.name}</option>)}
              </select>
            </div>
          )}
        </section>
      )}

      {templates && (
        <CategoryTemplates stalls={stalls} perStall={d.perStall} currency={cur} T={T} send={send} onClose={() => setTemplates(false)}
          onMade={id => { setTemplates(false); setOpenId(id); }} />
      )}
      {editing && (
        <div className="modal" onClick={e => e.target === e.currentTarget && setEditing(null)}>
          <form className="card form" onSubmit={async e => {
            e.preventDefault();
            if (await send(`/admin/categories/${editing.id}`, 'PATCH', { name: editing.name, emoji: editing.emoji, translations: editing.translations }, 'Category saved')) setEditing(null);
          }}>
            <h3>Rename category</h3>
            <div className="row nowrap">
              <label style={{ flex: '0 0 76px' }}>Icon<input maxLength={4} value={editing.emoji} onChange={e => setEditing({ ...editing, emoji: e.target.value })} /></label>
              <label style={{ flex: 1 }}>Name<input required maxLength={40} value={editing.name} onChange={e => setEditing({ ...editing, name: e.target.value })} /></label>
            </div>
            {(me.tenant.menuLanguages || []).map(l => (
              <label key={l} lang={l}>{MENU_LANGS[l]?.name} <span className="muted">({MENU_LANGS[l]?.native})</span>
                <input maxLength={40} value={editing.translations[l]?.name || ''}
                  onChange={e => setEditing({ ...editing, translations: { ...editing.translations, [l]: { name: e.target.value } } })} /></label>
            ))}
            <div className="row"><button className="primary">Save</button><button type="button" onClick={() => setEditing(null)}>Cancel</button></div>
          </form>
        </div>
      )}
    </div>
  );
}

/** The automatic Popular section: on or off, and what it shows today. */
function PopularRow({ pop, items, onToggle }) {
  if (!pop) return null;
  const byId = new Map(items.map(i => [i.id, i]));
  const top = pop.itemIds.map(id => byId.get(id)).filter(Boolean);
  return (
    <div className={`mc-popular ${pop.enabled ? '' : 'off'}`}>
      <div className="row between nowrap">
        <span className="mc-pop-title"><span aria-hidden="true">🔥</span> <b>Popular</b> <span className="pill">Automatic</span></span>
        <label className="check"><input type="checkbox" checked={pop.enabled} onChange={e => onToggle(e.target.checked)} /> Show to guests</label>
      </div>
      <p className="small muted">
        {top.length
          ? <>Today: {top.slice(0, 5).map(i => i.name).join(', ')}{top.length > 5 ? ` and ${top.length - 5} more` : ''}. </>
          : <>Appears once at least {pop.min} items have sold more than once. </>}
        The top sellers of the last {pop.days} days, shown first on the ordering page, table QR page and kiosk. Worked out each morning.
      </p>
    </div>
  );
}
