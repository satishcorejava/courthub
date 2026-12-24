// Building blocks of the customer ordering page (pages/Customer.jsx). Styles: "Customer store" in styles.css.
import { useEffect, useRef } from 'react';
import { dishEmoji, itemText, MENU_LANGS, money } from '../lib.js';
import { hasOptions } from '../options.jsx';
import Icon from './Icon.jsx';

/** The top of the page: the business's cover photo, or a panel in its brand colour when it has none. */
export function StoreHero({ name, tagline, location, logo, coverUrl, children, as: Title = 'h1' }) {
  return (
    <div className={`st-hero ${coverUrl ? 'has-cover' : ''}`}>
      {coverUrl && <img className="st-hero-img" src={coverUrl} alt="" />}
      {children && <div className="st-hero-top">{children}</div>}
      <div className="st-hero-id">
        {logo && <img className="st-logo" src={logo} alt="" />}
        <div>
          <Title className="st-name">{name}</Title>
          {tagline && <p>{tagline}</p>}
          {location && <p className="st-loc"><Icon name="pin" /> {location}</p>}
        </div>
      </div>
    </div>
  );
}

/** The page could not load: say why, and offer to try again. */
export function StoreProblem({ message, retry, t }) {
  return <div className="card empty" role="alert"><h2>{message}</h2><button onClick={retry}>{t('retry')}</button></div>;
}

/** Menu language, shown in its own script. */
export function LangSelect({ langs, lang, onChange, label }) {
  return (
    <label className="st-lang">
      <Icon name="globe" /><span className="sr-only">{label}</span>
      <select value={lang} onChange={e => onChange(e.target.value)}>
        {langs.map(l => <option key={l} value={l} lang={l}>{MENU_LANGS[l].native}</option>)}
      </select>
    </label>
  );
}

/** Add, or − n + once it is in the cart. Items with sizes or add-ons always open the picker. */
function AddControl({ item, name, qty, off, offText, onAdd, onDec, onPick, t }) {
  if (off) return offText ? <span className="st-off">{offText}</span> : null;
  if (hasOptions(item)) {
    return <button className="st-add" onClick={() => onPick(item)} aria-label={t('addItem', { name })}>{t('add')}{qty ? ` · ${qty}` : ''}</button>;
  }
  if (!qty) return <button className="st-add" onClick={() => onAdd(item.id)} aria-label={t('addItem', { name })}>{t('add')}</button>;
  return (
    <span className="st-step">
      <button onClick={() => onDec(item.id)} aria-label={t('removeOne', { name })}>−</button><b>{qty}</b>
      <button onClick={() => onAdd(item.id)} aria-label={t('addOne', { name })}>+</button>
    </span>
  );
}

/** One dish. `tile` is the compact upright version used in the Popular row. */
export function StoreItem({ item, stall, showStall, lang, currency, tile = false, ...ctl }) {
  const { t, off } = ctl;
  const tx = itemText(item, lang);
  const desc = [showStall ? stall.name : '', tile ? '' : tx.description].filter(Boolean).join(' · ');
  return (
    <article className={`${tile ? 'st-tile' : 'st-item'} ${off && ctl.offText ? 'off' : ''}`}>
      <div className="st-text">
        <h3 lang={tx.translated ? lang : 'en'}>
          <span className={`veg-mark ${item.isVeg ? '' : 'nonveg'}`} role="img" aria-label={item.isVeg ? t('veg') : t('nonVeg')} />
          <span>{tx.name}</span>
        </h3>
        {tx.translated && <div className="st-en" lang="en">{item.name}</div>}
        <div className="st-price">{money(item.priceCents, currency)}</div>
        {desc && <p className="st-desc">{desc}</p>}
      </div>
      <div className="st-side">
        <div className="st-pic" aria-hidden="true">
          {item.imageUrl ? <img src={item.imageUrl} alt="" loading="lazy" /> : dishEmoji(item.name, stall.emoji)}
        </div>
        <AddControl item={item} name={tx.name} {...ctl} />
      </div>
    </article>
  );
}

const STEPS = ['new', 'preparing', 'ready'];

/** Orders being made right now, each with how far it has got. */
export function OrderStatus({ orders, currency, t, onPay }) {
  if (!orders.length) return null;
  const word = s => t(`status_${s}`);
  return (
    <section className="st-orders" aria-label={t('myOrders')}>
      {orders.map(o => {
        const step = STEPS.indexOf(o.status);
        const unpaid = ['awaiting_payment', 'expired'].includes(o.status);
        return (
          <div className={`st-order ${o.status === 'ready' ? 'ready' : ''}`} key={o.id}>
            <b className="st-order-n">#{o.number}</b>
            <div className="st-order-main">
              <b className="st-order-s">{word(o.status)}</b>
              {step >= 0 && <span className="st-steps" aria-hidden="true">{STEPS.map((s, i) => <i key={s} className={i <= step ? 'on' : ''} />)}</span>}
              {unpaid && <span className="small muted">{t('notSent')}</span>}
              {!unpaid && o.tickets.length > 1 && (
                <span className="small muted">{o.tickets.map(tk => `${tk.stallName}: ${word(tk.status)}`).join(' · ')}</span>
              )}
              {!unpaid && o.paymentStatus === 'pending' && <span className="small muted">{t('payWhenCollect')}</span>}
            </div>
            {unpaid && <button className="primary" onClick={() => onPay(o)}>{t('payNow', { amount: money(o.totalCents, currency) })}</button>}
          </div>
        );
      })}
    </section>
  );
}

/**
 * The order: a panel beside the menu on wide screens, a sheet that slides up on phones (open = the sheet is showing).
 * While it is a sheet it behaves as a dialog: focus stays inside, Escape and the backdrop close it.
 */
export function OrderPanel({ open, onClose, label, closeLabel, children }) {
  const panel = useRef(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    if (!open) return undefined;
    const back = document.activeElement;
    const wide = matchMedia('(min-width: 901px)');
    const shut = () => close.current();
    const onKey = e => {
      if (document.querySelector('.modal')) return; // a window on top of the sheet handles its own keys
      if (e.key === 'Escape') return shut();
      if (e.key !== 'Tab') return;
      const f = [...panel.current.querySelectorAll('button, input, select, a[href]')].filter(x => !x.disabled && x.offsetParent);
      if (!f.length) return;
      const first = f[0], last = f[f.length - 1], at = document.activeElement;
      if (e.shiftKey && (at === first || at === panel.current)) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && at === last) { e.preventDefault(); first.focus(); }
    };
    document.body.style.overflow = 'hidden';
    panel.current?.focus({ preventScroll: true });
    window.addEventListener('keydown', onKey);
    wide.addEventListener('change', shut);
    return () => {
      document.body.style.overflow = '';
      window.removeEventListener('keydown', onKey);
      wide.removeEventListener('change', shut);
      if (back?.isConnected) back.focus({ preventScroll: true });
    };
  }, [open]);
  return (
    <aside className={`st-cart ${open ? 'open' : ''}`} onClick={e => e.target === e.currentTarget && onClose()}>
      <div className="st-panel" ref={panel} tabIndex={-1} role={open ? 'dialog' : undefined} aria-modal={open || undefined} aria-label={label}>
        <div className="st-panel-h"><h2>{label}</h2>
          <button className="st-close" onClick={onClose} aria-label={closeLabel}><Icon name="close" /></button></div>
        {children}
      </div>
    </aside>
  );
}

/** Grey shapes in place of the menu while it loads. */
export function StoreSkeleton() {
  return (
    <div className="store st-skel" role="status" aria-label="Loading">
      <div className="st-hero" />
      <div className="layout"><div className="st-list">{[1, 2, 3, 4, 5, 6].map(i => <div className="st-item" key={i}><div className="st-text"><i /><i /><i /></div><div className="st-side"><div className="st-pic" /></div></div>)}</div></div>
    </div>
  );
}
