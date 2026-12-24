// The menu and the cart lines, shared by the ordering page (pages/Customer.jsx) and the table QR page (pages/TableGuest.jsx).
import { useRef, useState } from 'react';
import { itemText, money } from '../lib.js';
import { groupByCategory, matchesMenu } from '../menuGroups.js';
import CategoryChips, { SectionHead } from './CategoryChips.jsx';
import Icon from './Icon.jsx';
import { StoreItem } from './StoreParts.jsx';

const SMALL_MENU = 8; // up to this many dishes, search and a Popular row would only repeat what is on screen

/** Search, Veg only, tabs and dishes. data: { court, stalls, items, categories }; cart: { qtyOf, onAdd, onDec, onPick }. */
export default function StoreMenu({ data, lang, t, paused, cart }) {
  const [filter, setFilter] = useState('all');
  const [query, setQuery] = useState('');
  const [vegOnly, setVegOnly] = useState(false);
  const top = useRef(null);
  const c = data.court;
  const isRestaurant = c.businessType === 'restaurant';
  const multi = data.stalls.length > 1;
  const stallById = new Map(data.stalls.map(s => [s.id, s]));
  const small = data.items.length <= SMALL_MENU;
  const mixed = data.items.some(i => i.isVeg) && data.items.some(i => !i.isVeg);
  const narrowed = !!query.trim() || (mixed && vegOnly);
  const items = data.items.filter(i => (filter === 'all' || i.stallId === filter) && (!mixed || !vegOnly || i.isVeg)
    && matchesMenu(i, query, lang, isRestaurant ? '' : stallById.get(i.stallId)?.name));
  // The menu in the owner's categories; a restaurant's tabs jump to them, a food court's tabs pick a stall.
  const groups = groupByCategory(items, data.categories).filter(g => !g.auto || (!small && !narrowed));
  const pickStall = id => {
    setFilter(id);
    if (top.current?.getBoundingClientRect().top < 0) top.current.scrollIntoView();
  };
  const secId = g => `menu-${g.id}`;
  const itemProps = (i, g) => {
    const s = stallById.get(i.stallId);
    return {
      item: i, stall: s, showStall: !isRestaurant && multi && filter === 'all' && s.name !== g.name, lang, currency: c.currency, t, qty: cart.qtyOf(i.id),
      off: paused || !s.isOpen || !i.isAvailable,
      offText: paused ? '' : !s.isOpen ? t(isRestaurant ? 'notAvailableNow' : 'stallClosed') : t('soldOut'),
      onAdd: cart.onAdd, onDec: cart.onDec, onPick: cart.onPick,
    };
  };

  return (
    <div className="st-menu" ref={top}>
      {(!small || mixed) && (
        <div className="st-tools">
          {!small && (
            <label className="st-search"><Icon name="search" /><span className="sr-only">{t('searchMenu')}</span>
              <input type="search" value={query} placeholder={t('searchMenu')} maxLength={60} enterKeyHint="search" autoComplete="off"
                onChange={e => setQuery(e.target.value)} /></label>
          )}
          {mixed && (
            <button className={`st-veg ${vegOnly ? 'on' : ''}`} aria-pressed={vegOnly} onClick={() => setVegOnly(v => !v)}>
              <span className="veg-mark" aria-hidden="true" />{t('vegOnly')}</button>
          )}
        </div>
      )}
      {isRestaurant && groups.length > 1 && <CategoryChips groups={groups} secId={secId} lang={lang} t={t} />}
      {!isRestaurant && multi && (
        <div className="chips menu-chips">
          <button aria-pressed={filter === 'all'} className={`tab sm ${filter === 'all' ? 'on' : ''}`} onClick={() => pickStall('all')}>{t('allStalls')}</button>
          {data.stalls.map(s => (
            <button aria-pressed={filter === s.id} key={s.id} className={`tab sm ${filter === s.id ? 'on' : ''}`} onClick={() => pickStall(s.id)}>
              {s.emoji} {s.name}{s.isOpen ? '' : ` ${t('closedSuffix')}`}
            </button>
          ))}
        </div>
      )}
      {items.length === 0 && (narrowed
        ? <div className="empty"><p>{t('noMatch')}</p><button onClick={() => { setQuery(''); setVegOnly(false); }}>{t('clearFilters')}</button></div>
        : <div className="empty">{t('noItems')}</div>)}
      {groups.map(g => (
        <section key={g.id} id={secId(g)} className="menu-sec" aria-labelledby={`${secId(g)}-h`}>
          {(groups.length > 1 || g.id !== 'more') && <SectionHead g={g} id={`${secId(g)}-h`} lang={lang} t={t} />}
          <div className={g.auto ? 'st-rail' : 'st-list'}>
            {g.items.map(i => <StoreItem key={i.id} tile={!!g.auto} {...itemProps(i, g)} />)}
          </div>
        </section>
      ))}
    </div>
  );
}

/** What is in the cart, each line with − n +; a food court's lines are grouped under their stall. */
export function CartLines({ lines, data, lang, t, onAdd, onDec }) {
  const { court } = data;
  const byStall = {};
  lines.forEach(l => (byStall[court.businessType === 'restaurant' ? 'all' : l.item.stallId] ||= []).push(l));
  return Object.entries(byStall).map(([sid, ls]) => (
    <div key={sid} className="st-lines">
      {sid !== 'all' && <div className="small muted">{data.stalls.find(s => s.id === sid)?.name}</div>}
      {ls.map(l => {
        const tx = itemText(l.item, lang);
        return (
          <div className="st-line" key={l.key}>
            <span lang={tx.translated ? lang : 'en'}>{tx.name}{l.options && <em className="bl-opts">{l.options}</em>}</span>
            <span className="st-step">
              <button onClick={() => onDec(l.key)} aria-label={t('removeOne', { name: tx.name })}>−</button><b>{l.qty}</b>
              <button onClick={() => onAdd(l.key)} aria-label={t('addOne', { name: tx.name })}>+</button>
            </span>
            <b className="st-line-p">{money(l.unitPriceCents * l.qty, court.currency)}</b>
          </div>
        );
      })}
    </div>
  ));
}
