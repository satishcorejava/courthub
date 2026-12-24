import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate, useParams } from 'react-router';
import { useApp, usePageBrand } from '../app-context.jsx';
import { unreachable, useCartCheck, useStale, useWakeLock } from '../hooks.js';
import Icon from '../components/Icon.jsx';
import { api, dishEmoji, hueOf, itemText, MENU_LANGS, money, store } from '../lib.js';
import { billLabels, errorText, optionLabels, translator } from '../i18n.js';
import { cartKey, hasOptions, OptionPicker, orderLine, resolveLine } from '../options.jsx';
import { BillRows, cartBill } from '../bill.jsx';
import { categoryName } from '../menuGroups.js';
import { ask } from '../ui.jsx';

const IDLE_SECONDS = 60; // no touch for this long → "Are you still there?"
const WARN_SECONDS = 15; // …then start over
const DONE_SECONDS = 25; // the token screen goes back to the start by itself
const MAX_QTY = 20;

/**
 * Self-order kiosk: a touch screen at the business where customers order for themselves and pay at the counter.
 * Orders are held from the kitchens until the cashier takes the money (they show on the Counter under
 * "Unpaid orders"). Welcome → menu → review → token number, starting over by itself when left alone.
 */
export default function SelfKiosk({ slug: siteSlug }) {
  const slug = useParams().slug || siteSlug;
  const navigate = useNavigate();
  const { me, signOut } = useApp();
  const stale = useStale();
  useWakeLock();
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [step, setStep] = useState('welcome'); // welcome | menu | review | done
  const [lang, setLang] = useState('en');
  const [stall, setStall] = useState('all');
  const [cart, setCart] = useState({});
  const [picking, setPicking] = useState(null); // item whose size and add-ons are being chosen
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [placed, setPlaced] = useState(null); // the order just placed
  const [problem, setProblem] = useState('');
  const [idle, setIdle] = useState(0); // seconds since the last touch
  const holdTimer = useRef(null);
  const printSlip = store.get('ch.kiosk.print', false);

  const load = useCallback(() => api(`/public/courts/${encodeURIComponent(slug)}?channel=kiosk`)
    .then(d => { setData(d); setError(null); stale(false); })
    .catch(e => { setError(e); if (unreachable(e)) stale(true); }), [slug, stale]);
  useEffect(() => { load(); }, [load]);
  // Keep sold-out items and open stalls current while the screen waits.
  useEffect(() => { const id = setInterval(() => { if (step === 'welcome') load(); }, 60000); return () => clearInterval(id); }, [load, step]);

  const c = data?.court;
  usePageBrand(c && { slug: c.slug, name: c.name, logo: c.logo, color: c.color, whiteLabel: c.whiteLabel });

  // Full-screen look: no site header.
  useEffect(() => {
    document.body.classList.add('kiosk-on');
    const noMenu = e => e.preventDefault();
    document.addEventListener('contextmenu', noMenu);
    return () => {
      document.body.classList.remove('kiosk-on');
      document.removeEventListener('contextmenu', noMenu);
    };
  }, []);

  const startOver = useCallback(() => {
    setCart({}); setPicking(null); setName(''); setStall('all'); setPlaced(null); setProblem(''); setStep('welcome'); setLang('en'); setIdle(0);
    window.scrollTo(0, 0);
  }, []);

  // Left alone: ask, then start over, so the next customer never sees someone else's order.
  useEffect(() => {
    if (step === 'welcome') return undefined;
    const touched = () => setIdle(0);
    const events = ['pointerdown', 'keydown', 'scroll', 'touchstart'];
    events.forEach(e => window.addEventListener(e, touched, { passive: true, capture: true }));
    const id = setInterval(() => setIdle(s => s + 1), 1000);
    return () => { clearInterval(id); events.forEach(e => window.removeEventListener(e, touched, { capture: true })); };
  }, [step]);
  useEffect(() => {
    if (step === 'done' ? idle >= DONE_SECONDS : idle >= IDLE_SECONDS + WARN_SECONDS) startOver();
  }, [idle, step, startOver]);

  const itemById = useMemo(() => new Map((data?.items || []).map(i => [i.id, i])), [data]);
  const [gone, seen] = useCartCheck(!!data, cart, itemById, setCart, resolveLine);
  const stallById = useMemo(() => new Map((data?.stalls || []).map(s => [s.id, s])), [data]);

  if (error && !data) return <div className="sk sk-center"><div className="sk-error" role="alert"><p>{error.message}</p><button onClick={load}>Try again</button></div></div>;
  if (!data) return <div className="sk sk-center"><div className="sk-spinner" aria-label="Loading" /></div>;

  const t = translator(lang);
  const langs = ['en', ...(c.menuLanguages || [])];
  // A restaurant's rail lists its menu categories; a food court's rail lists its stalls.
  const byCategory = data.court.businessType === 'restaurant';
  const cats = byCategory ? (data.categories || []).filter(c => !c.auto && data.items.some(i => i.categoryId === c.id)) : [];
  const pop = (data.categories || []).find(c => c.auto); // the automatic Popular section: top sellers
  const multi = (byCategory ? cats.length > 1 : data.stalls.length > 1) || !!pop;
  const paused = c.acceptingOrders === false || c.kiosk === false;
  const lines = Object.entries(cart).map(([k, qty]) => resolveLine(k, qty, itemById)).filter(l => l && l.ok);
  const inCart = id => lines.reduce((a, l) => a + (l.item.id === id ? l.qty : 0), 0);
  const count = lines.reduce((a, l) => a + l.qty, 0);
  const bill = cartBill(c, lines);
  const total = bill.totalCents;
  const cur = c.currency;
  const sellable = i => !paused && i.isAvailable && stallById.get(i.stallId)?.isOpen;
  const add = id => setCart(x => ({ ...x, [id]: Math.min((x[id] || 0) + 1, MAX_QTY) }));
  const dec = id => setCart(x => { const n = { ...x, [id]: (x[id] || 0) - 1 }; if (n[id] <= 0) delete n[id]; return n; });
  const shown = stall === 'popular' && pop ? pop.itemIds.map(id => itemById.get(id)).filter(Boolean)
    : data.items.filter(i => stall === 'all' || (byCategory ? i.categoryId === stall : i.stallId === stall));

  const place = async () => {
    if (!lines.length || busy) return;
    setBusy(true);
    setProblem('');
    seen();
    try {
      const r = await api(`/public/courts/${encodeURIComponent(slug)}/orders`, {
        method: 'POST',
        body: { channel: 'kiosk', customerName: name.trim(), notifyChannel: 'none', items: lines.map(orderLine) },
      });
      setPlaced(r.order);
      setCart({});
      setStep('done');
      setIdle(0);
      if (printSlip) setTimeout(() => window.print(), 80);
    } catch (e) {
      setProblem(errorText(t, e));
      if (e.code === 'ITEM_UNAVAILABLE') load();
    } finally {
      setBusy(false);
    }
  };

  // Hidden way out for staff: hold the logo for three seconds. If this browser is signed in it is signed out, so a customer
  // who finds this never lands in the business's own screens.
  const holdStart = () => {
    holdTimer.current = setTimeout(async () => {
      if (await ask(`Close the self-order kiosk on this screen?${me ? ' You will be signed out, and need your password to get back in.' : ''}`, 'Close kiosk')) {
        if (me && !await signOut()) return;
        if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
        navigate(me ? '/login' : '/');
      }
    }, 3000);
  };
  const holdEnd = () => clearTimeout(holdTimer.current);
  const logo = (
    <span className="sk-logo" onPointerDown={holdStart} onPointerUp={holdEnd} onPointerLeave={holdEnd}>
      {c.logo ? <img src={c.logo} alt="" draggable="false" /> : <span className="logo-mark">{c.name[0]}</span>}
    </span>
  );
  const langSwitch = langs.length > 1 && (
    <div className="sk-langs" role="group" aria-label={t('language')}>
      {langs.map(l => (
        <button key={l} lang={l} className={lang === l ? 'on' : ''} aria-pressed={lang === l} onClick={() => setLang(l)}>{MENU_LANGS[l].native}</button>
      ))}
    </div>
  );

  if (step === 'welcome') {
    return (
      <div className="sk sk-welcome" lang={lang} onClick={e => { if (!paused && !e.target.closest('.sk-langs')) { setStep('menu'); setIdle(0); } }}>
        <div className="sk-hero">
          {logo}
          <h1>{c.name}</h1>
          <p className="sk-sub">{t('kWelcome')}</p>
          {paused ? (
            <div className="sk-paused"><b>{t('kPaused')}</b><span>{t('pausedHint')}</span></div>
          ) : (
            <>
              <button className="sk-tap" onClick={() => setStep('menu')}>{t('kTap')}</button>
              <p className="sk-how">{t('kHow')}</p>
            </>
          )}
        </div>
        {langSwitch && <div className="sk-welcome-langs"><span>{t('kChooseLang')}</span>{langSwitch}</div>}
        <div className="sk-float" aria-hidden="true">
          {data.items.slice(0, 10).map((i, n) => <span key={i.id} style={{ '--n': n, top: `${8 + ((n * 37) % 80)}%` }}>{dishEmoji(i.name, stallById.get(i.stallId)?.emoji)}</span>)}
        </div>
      </div>
    );
  }

  const top = (
    <header className="sk-top">
      {logo}
      <h1 className="sk-name">{c.name}</h1>
      <span className="grow" />
      {langSwitch}
      <button className="sk-ghost" onClick={startOver}><Icon name="close" />{t('kStartOver')}</button>
    </header>
  );

  const idleWarn = step !== 'done' && idle >= IDLE_SECONDS && (
    <div className="modal sk-modal" onPointerDown={() => setIdle(0)} onKeyDown={() => setIdle(0)}>
      <div className="card" role="alertdialog">
        <h2>{t('kStill')}</h2>
        <p>{t('kStillHint', { n: Math.max(0, IDLE_SECONDS + WARN_SECONDS - idle) })}</p>
        <button className="primary sk-big" onClick={() => setIdle(0)}>{t('kContinue')}</button>
      </div>
    </div>
  );

  if (step === 'done' && placed) {
    return (
      <div className="sk sk-done" lang={lang}>
        <div className="sk-done-card">
          <div className="sk-check" aria-hidden="true"><Icon name="check" /></div>
          <span className="sk-token-label">{t('kToken')}</span>
          <b className="sk-token">#{placed.number}</b>
          <p className="sk-pay">{t('kPayNow', { amount: money(placed.totalCents, cur) })}</p>
          <p className="sk-how">{t('kCalled')}</p>
          <button className="primary sk-big" onClick={startOver}>{t('kDone')}</button>
          <div className="sk-countdown" style={{ '--s': `${DONE_SECONDS}s` }} aria-hidden="true" />
        </div>
        {printSlip && createPortal(
          <div className="print-only"><div className="receipt">
            <div className="r-center"><b className="r-biz">{c.name}</b></div>
            <div className="r-token">TOKEN #{placed.number}</div>
            <div className="r-rule" />
            {placed.tickets.flatMap(tk => tk.lines).map((l, n) => <div className="r-row" key={n}><span>{l.qty} × {l.name}{l.options ? ` (${l.options})` : ''}</span><span>{money(l.qty * l.unitPriceCents, cur)}</span></div>)}
            <div className="r-rule" />
            <div className="r-row r-total"><span>TO PAY</span><span>{money(placed.totalCents, cur)}</span></div>
            <div className="r-center">Please pay at the counter.<br />Your order is made once paid.</div>
          </div></div>, document.body)}
      </div>
    );
  }

  if (step === 'review') {
    return (
      <div className="sk sk-review" lang={lang}>
        {top}
        <div className="sk-review-body">
          <h2>{t('yourOrder')}</h2>
          {lines.length === 0 ? <p className="sk-how">{t(c.businessType === 'restaurant' ? 'emptyRestaurant' : 'emptyCourt')}</p> : lines.map(l => {
            const tx = itemText(l.item, lang);
            return (
              <div className="sk-line" key={l.key}>
                <span className="sk-line-pic" style={{ '--h': hueOf(l.item.stallId) }}>
                  {l.item.imageUrl ? <img src={l.item.imageUrl} alt="" /> : dishEmoji(l.item.name, stallById.get(l.item.stallId)?.emoji)}
                </span>
                <span className="sk-line-name"><b lang={tx.translated ? lang : 'en'}>{tx.name}</b>{l.options && <em className="bl-opts">{l.options}</em>}<small>{money(l.unitPriceCents, cur)}</small></span>
                <span className="sk-stepper">
                  <button onClick={() => dec(l.key)} aria-label={t('removeOne', { name: tx.name })}>−</button><b>{l.qty}</b>
                  <button onClick={() => add(l.key)} aria-label={t('addOne', { name: tx.name })} disabled={!sellable(l.item)}>+</button>
                </span>
                <b className="sk-line-amt">{money(l.unitPriceCents * l.qty, cur)}</b>
              </div>
            );
          })}
          <div className="sk-totals">
            <BillRows b={bill} labels={billLabels(t)}
              row={(l, v, k) => <div className={k === 'k-total' ? 'sk-total' : ''}><span>{l}</span><span>{money(v, cur)}</span></div>} />
          </div>
          <label className="sk-name-field">{t('kName')}
            <input value={name} maxLength={40} onChange={e => setName(e.target.value)} autoComplete="off" enterKeyHint="done" /></label>
          {gone && <div className="sk-problem" role="alert">{t('cartGone')}</div>}
          {problem && <div className="sk-problem" role="alert">{problem}</div>}
        </div>
        <footer className="sk-bar">
          <button className="sk-ghost sk-big" onClick={() => setStep('menu')}>{t('kAddMore')}</button>
          <button className="primary sk-big sk-go" disabled={!lines.length || busy || paused} onClick={place}>
            {busy ? t('placing') : t('kPlace', { amount: money(total, cur) })}
          </button>
        </footer>
        {idleWarn}
      </div>
    );
  }

  return (
    <div className="sk sk-menu" lang={lang}>
      {top}
      <div className={`sk-main ${multi ? '' : 'one'}`}>
        {multi && (
          <nav className="sk-cats">
            <button aria-pressed={stall === 'all'} className={stall === 'all' ? 'on' : ''} onClick={() => setStall('all')}><span aria-hidden="true">🍽️</span>{t('fullMenu')}</button>
            {pop && (
              <button aria-pressed={stall === 'popular'} className={`${stall === 'popular' ? 'on' : ''} popular`} onClick={() => setStall('popular')}>
                <span aria-hidden="true">🔥</span>{t('popular')}
              </button>
            )}
            {cats.map(c => (
              <button aria-pressed={stall === c.id} key={c.id} className={`${stall === c.id ? 'on' : ''} ${c.imageUrl ? 'pic' : ''} ${c.color ? 'tinted' : ''}`}
                style={{ '--h': hueOf(c.id), ...(c.color ? { '--c': c.color } : {}) }} onClick={() => setStall(c.id)}>
                {c.imageUrl ? <img src={c.imageUrl} alt="" /> : <span aria-hidden="true">{c.emoji || '🍽️'}</span>}
                {categoryName(c, lang, t)}{!c.isAvailable && <small>{t('soldOut')}</small>}
              </button>
            ))}
            {!byCategory && data.stalls.map(s => (
              <button aria-pressed={stall === s.id} key={s.id} className={stall === s.id ? 'on' : ''} style={{ '--h': hueOf(s.id) }} onClick={() => setStall(s.id)}>
                <span aria-hidden="true">{s.emoji}</span>{s.name}{!s.isOpen && <small>{t('closedSuffix')}</small>}
              </button>
            ))}
          </nav>
        )}
        <div className="sk-grid">
          {shown.map(i => {
            const tx = itemText(i, lang);
            const ok = sellable(i);
            const q = inCart(i.id);
            const pick = hasOptions(i);
            const s = stallById.get(i.stallId);
            return (
              <div key={i.id} className={`sk-card ${q ? 'in' : ''} ${ok ? '' : 'off'}`}>
                <button className="sk-card-tap" disabled={!ok} onClick={() => (pick ? setPicking(i) : add(i.id))} aria-label={t('addItem', { name: tx.name })}>
                  <span className="sk-pic" style={{ '--h': hueOf(i.stallId) }}>
                    {i.imageUrl ? <img src={i.imageUrl} alt="" loading="lazy" draggable="false" /> : <span className="sk-emoji" aria-hidden="true">{dishEmoji(i.name, s?.emoji)}</span>}
                    <span className={`veg-mark ${i.isVeg ? '' : 'nonveg'}`} aria-label={i.isVeg ? t('veg') : t('nonVeg')} />
                    {!ok && <span className="sk-off">{!s?.isOpen ? t('stallClosed') : t('soldOut')}</span>}
                  </span>
                  <span className="sk-card-body">
                    <b lang={tx.translated ? lang : 'en'}>{tx.name}</b>
                    {tx.description && <small lang={tx.translated ? lang : 'en'}>{tx.description}</small>}
                    <span className="sk-price">{money(i.priceCents, cur)}</span>
                  </span>
                </button>
                {q > 0 && pick ? <b className="sk-card-step sk-in-cart">{q}</b> : q > 0 ? (
                  <span className="sk-stepper sk-card-step">
                    <button onClick={() => dec(i.id)} aria-label={t('removeOne', { name: tx.name })}>−</button><b>{q}</b>
                    <button onClick={() => add(i.id)} aria-label={t('addOne', { name: tx.name })}>+</button>
                  </span>
                ) : ok && <span className="sk-plus" aria-hidden="true">+</span>}
              </div>
            );
          })}
        </div>
      </div>
      <footer className={`sk-bar ${count ? 'has' : ''}`}>
        <span className="sk-bar-sum"><Icon name="cart" /><b>{count === 1 ? t('oneItem') : t('itemsCount', { n: count })}</b><span>{money(total, cur)}</span></span>
        <button className="primary sk-big sk-go" disabled={!count} onClick={() => setStep('review')}>{t('kReview')} →</button>
      </footer>
      {picking && <OptionPicker item={picking} cur={cur} labels={optionLabels(t)} name={itemText(picking, lang).name}
        onClose={() => setPicking(null)}
        onAdd={(ids, n) => { const k = cartKey(picking.id, ids); setCart(x => ({ ...x, [k]: Math.min((x[k] || 0) + n, MAX_QTY) })); setPicking(null); }} />}
      {idleWarn}
    </div>
  );
}
