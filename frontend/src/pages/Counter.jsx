import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import QRCode from 'qrcode';
import { useNavigate } from 'react-router';
import { useApp, usePageBrand } from '../app-context.jsx';
import { useAction, useData, useWakeLock } from '../hooks.js';
import { ago, api, dishEmoji, draft, hueOf, money, store, terms } from '../lib.js';
import Icon from '../components/Icon.jsx';
import { BillHead, BillRows, cartBill } from '../bill.jsx';
import { cartKey, hasOptions, OptionPicker, orderLine, resolveLine } from '../options.jsx';
import { DrawerButton, DrawerPanel, ShiftHistory } from './CashDrawer.jsx';
import UpiQrSale from './UpiQrSale.jsx';
import { keyFromKeyboard, MAX_QTY, parseEntry, pressKey } from '../counterEntry.js';
import { hoursText } from '../menuGroups.js';
import { ask, FormError, Wait } from '../ui.jsx';

const METHODS = [['cash', 'Cash'], ['upi', 'UPI'], ['card', 'Card']];
const toCents = v => Math.round(parseFloat(String(v).replace(/,/g, '')) * 100);
const todayLocal = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);

/** Counter billing: bill walk-in customers, take payment for phone orders, print receipts, close the day. */
export default function Counter({ kiosk = false }) {
  return <Billing kiosk={kiosk} />;
}

function Billing({ kiosk }) {
  const { toast, me } = useApp();
  const act = useAction();
  const navigate = useNavigate();
  const [d, reload, error] = useData('/counter');
  const [view, setView] = useState('bill'); // 'bill' or 'report'
  const [drawer, setDrawer] = useState(null); // 'waiting', 'recent' or null
  const [paying, setPaying] = useState(false);
  const [stall, setStall] = useState('all');
  const [q, setQ] = useState('');
  const cartKeep = `ch.bill.${me.user.id}`;
  const [cart, setCart] = useState(() => draft.get(cartKeep, {}));
  useEffect(() => draft.set(cartKeep, cart), [cartKeep, cart]);
  const [refused, setRefused] = useState(''); // why the payment could not be recorded
  const [last, setLast] = useState(null); // the line added most recently
  const [name, setName] = useState('');
  const [method, setMethod] = useState('cash');
  const [given, setGiven] = useState('');
  const [ref, setRef] = useState('');
  const [busy, setBusy] = useState(false);
  const [receipt, setReceipt] = useState(null); // { order, changeCents }
  const [autoPrint, setAutoPrint] = useState(() => store.get('ch.autoprint', false));
  const [mode, setMode] = useState(() => store.get('ch.posmode', 'classic')); // 'classic' (numbers + keypad) or 'pictures'
  const [entry, setEntry] = useState('');
  const [parcel, setParcel] = useState(false);
  const [picking, setPicking] = useState(null); // { item, n }: choosing size and add-ons
  const [shift, reloadShift] = useData('/counter/shift');
  const [shiftPanel, setShiftPanel] = useState(false);
  const [qrSale, setQrSale] = useState(null); // { order, upi }: waiting for a UPI QR payment
  const [ownUpi, setOwnUpi] = useState(false); // UPI to the business's own ID, confirmed by staff
  const [flash, setFlash] = useState(null);
  const [billView, setBillView] = useState(false); // phones show the items or the bill, not both
  const search = useRef(null);
  const lastLine = useRef(null);
  const keyHandler = useRef(null);
  const chooseMode = m => { setMode(m); store.set('ch.posmode', m); };

  // Phone orders waiting for payment arrive while the counter is open: refresh every 10 seconds.
  useEffect(() => { const id = setInterval(reload, 10000); return () => clearInterval(id); }, [reload]);
  // The keyboard drives the counter (number keys, F9 to pay…).
  useEffect(() => {
    const onKey = e => keyHandler.current?.(e);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  // Don't lose a half-made bill to an accidental reload or closed tab.
  const open = Object.keys(cart).length > 0;
  useEffect(() => {
    if (!open) return undefined;
    const warn = e => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [open]);
  useEffect(() => { lastLine.current?.scrollIntoView({ block: 'nearest' }); }, [last, cart]);

  const items = d?.items || [];
  const byId = useMemo(() => new Map(items.map(i => [i.id, i])), [items]);
  const stallById = useMemo(() => new Map((d?.stalls || []).map(s => [s.id, s])), [d]);
  const byCode = useMemo(() => new Map(items.filter(i => i.code != null).map(i => [String(i.code), i])), [items]);
  if (!d) return <Wait error={error} retry={reload} />;

  const biz = d.business;
  const cur = biz.currency;
  const T = terms(biz.businessType);
  const numeric = /^\d+$/.test(q.trim());
  const shown = items.filter(i => (stall === 'all' || i.categoryId === stall || i.stallId === stall)
    && (!q || (numeric ? String(i.code ?? '').startsWith(q.trim()) : i.name.toLowerCase().includes(q.toLowerCase()))));
  const sellable = i => i.isAvailable && stallById.get(i.stallId)?.isOpen;
  const lines = Object.entries(cart).map(([k, qty]) => resolveLine(k, qty, byId)).filter(Boolean);
  const inCart = id => lines.reduce((a, l) => a + (l.item.id === id ? l.qty : 0), 0);
  const count = lines.reduce((a, l) => a + l.qty, 0);
  const bill = cartBill(biz, lines, { parcel });
  const total = bill.totalCents;
  const hasPackaging = items.some(i => i.packagingCents > 0);
  const givenCents = given === '' ? null : toCents(given);
  const change = givenCents != null && !Number.isNaN(givenCents) ? givenCents - total : null;
  // The rail lists the menu's categories (a food court's show their stall); older menus without any list the stalls.
  const railCats = (d.categories || []).filter(c => items.some(i => i.categoryId === c.id));
  const catById = new Map((d.categories || []).map(c => [c.id, c]));
  const multiStall = railCats.length ? railCats.length > 1 : d.stalls.length > 1;

  const addKey = (k, n = 1) => {
    setCart(c => ({ ...c, [k]: Math.min((c[k] || 0) + n, MAX_QTY) }));
    setLast(k);
  };
  // A section outside its serving hours (Breakfast after 11): hidden from guests, still sellable here on request.
  const offHours = i => catById.get(i.categoryId)?.openNow === false;
  const add = (i, n = 1) => {
    if (!sellable(i)) return;
    if (offHours(i)) {
      const c = catById.get(i.categoryId);
      toast(`${c.name} is served ${hoursText(c.hours)}. Added on request.`);
    }
    if (hasOptions(i)) { setPicking({ item: i, n }); return; }
    addKey(i.id, n);
  };
  const dec = id => setCart(c => { const n = { ...c, [id]: c[id] - 1 }; if (n[id] <= 0) delete n[id]; return n; });
  const drop = id => setCart(c => { const n = { ...c }; delete n[id]; return n; });
  const clear = () => { setCart({}); setName(''); setGiven(''); setRef(''); setMethod('cash'); setLast(null); setEntry(''); setParcel(false); setBillView(false); };
  const openPay = () => { if (lines.length) { setGiven(''); setRefused(''); setPaying(true); } };

  // Keypad: "105" + Add puts one item 105 on the bill; "3 × 105" + Add puts three.
  const typed = parseEntry(entry);
  const typedItem = typed.code ? byCode.get(typed.code) : null;
  const addTyped = () => {
    if (!typed.code) return;
    const i = byCode.get(typed.code);
    if (!i) return toast(`No item number ${typed.code}`, true);
    if (!sellable(i)) return toast(`${i.name} is ${stallById.get(i.stallId)?.isOpen ? 'sold out' : 'not available (closed)'}`, true);
    add(i, typed.qty);
    setFlash(i.id);
    setTimeout(() => setFlash(f => (f === i.id ? null : f)), 700);
    setEntry('');
  };
  const key = k => (k === 'enter' ? addTyped() : setEntry(e => pressKey(e, k)));

  const newSale = () => { setReceipt(null); if (mode === 'pictures') search.current?.focus(); };
  keyHandler.current = e => {
    if (view !== 'bill' || picking || shiftPanel || qrSale) return;
    if (receipt) { if (e.key === 'Enter' && !e.target.closest?.('button')) { e.preventDefault(); newSale(); } return; }
    if (paying && e.key === 'Enter' && !e.target.closest?.('.pay-sheet')) { e.preventDefault(); charge(); return; }
    if (paying || drawer) { if (e.key === 'Escape') { e.preventDefault(); setPaying(false); setDrawer(null); } return; }
    const k = keyFromKeyboard(e);
    if (k === 'pay') { e.preventDefault(); openPay(); return; }
    if (e.target.closest?.('input, textarea, select, [contenteditable]')) {
      if (e.key === 'Escape' && e.target === search.current) { setQ(''); search.current.blur(); }
      return;
    }
    if (k === 'search') { e.preventDefault(); search.current?.focus(); return; }
    if (!k || mode !== 'classic') return;
    e.preventDefault();
    key(k);
  };

  const showReceipt = r => {
    setReceipt(r);
    if (autoPrint) setTimeout(() => window.print(), 50);
  };

  const byQr = method === 'upi' && biz.upiQr && !ownUpi;
  const charge = async () => {
    if (!lines.length || busy) return;
    if (method === 'cash' && change != null && change < 0) { setRefused('Cash received is less than the total'); return; }
    setBusy(true);
    setRefused('');
    try {
      const r = await api('/counter/orders', {
        method: 'POST',
        body: { items: lines.map(orderLine), customerName: name, paymentMethod: method, parcel, upiQr: byQr || undefined,
          cashTenderedCents: method === 'cash' && givenCents != null ? givenCents : undefined, paymentRef: method === 'cash' || byQr ? '' : ref },
      });
      setPaying(false);
      if (r.upi) { setQrSale(r); return; } // the bill stays until the QR is paid
      clear();
      showReceipt(r);
      reload();
    } catch (e) {
      if (e.code === 'ITEM_UNAVAILABLE') { toast(e.message, true); setPaying(false); reload(); } else setRefused(e.message);
    } finally {
      setBusy(false);
    }
  };

  const takePayment = act(async (o, m) => {
    const how = m === 'cash' ? 'in cash' : `by ${m === 'upi' ? 'UPI' : 'card'}`;
    if (!await ask(`Received ${money(o.totalCents, cur)} ${how} for order #${o.number}?`, 'Yes, received', { danger: false })) return;
    const r = await api(`/counter/orders/${o.id}/paid`, { method: 'PATCH', body: { paymentMethod: m } });
    toast(`Order #${o.number} paid by ${m.toUpperCase()}`);
    reload();
    setDrawer(null);
    showReceipt({ order: r.order, changeCents: null });
  });

  // Notes a customer is likely to hand over: the next round amounts above the total.
  const quickCash = [...new Set([total, ...[10, 50, 100, 200, 500, 2000].map(n => Math.ceil(total / (n * 100)) * n * 100)])]
    .filter(v => v >= total).sort((a, b) => a - b).slice(0, 5);

  const enterKiosk = () => {
    document.documentElement.requestFullscreen?.().catch(() => {});
    navigate('/staff/kiosk');
  };
  const exitKiosk = () => {
    if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
    navigate(me.user.role === 'cashier' ? '/staff' : '/staff/counter');
  };

  const bar = (
    <div className="cbar">
      <h1 className="sr-only">Counter</h1>
      {kiosk && (
        <div className="cbar-biz">
          {biz.logo ? <img src={biz.logo} alt="" /> : <span className="logo-mark">{biz.name[0]}</span>}
          <span><b>{biz.name}</b><small>{me.user.name}</small></span>
        </div>
      )}
      <div className="cbar-seg" role="group" aria-label="Counter">
        <button aria-pressed={view === 'bill'} className={view === 'bill' ? 'on' : ''} onClick={() => setView('bill')}>Billing</button>
        <button aria-pressed={view === 'report'} className={view === 'report' ? 'on' : ''} onClick={() => setView('report')}><span className="cbar-long">Closing report</span><span className="cbar-short">Report</span></button>
      </div>
      <span className="grow" />
      {view === 'bill' && (
        <>
          {shift?.available !== false && <DrawerButton state={shift} onOpen={() => { reloadShift(); setShiftPanel(true); }} />}
          <button className={`cbar-btn ${d.waiting.length ? 'alert' : ''}`} onClick={() => setDrawer('waiting')}>
            <Icon name="phone" />Unpaid<span className="cbar-long"> orders</span> {d.waiting.length > 0 && <b className="cbar-count">{d.waiting.length}</b>}
          </button>
          <button className="cbar-btn" onClick={() => setDrawer('recent')}><Icon name="orders" />Recent<span className="cbar-long"> sales</span></button>
          <div className="cbar-seg" role="group" aria-label="Item view">
            <button aria-pressed={mode === 'classic'} className={mode === 'classic' ? 'on' : ''} onClick={() => chooseMode('classic')} title="Numbered items and keypad">Classic</button>
            <button aria-pressed={mode === 'pictures'} className={mode === 'pictures' ? 'on' : ''} onClick={() => chooseMode('pictures')} title="Large pictures, for touch screens">Pictures</button>
          </div>
        </>
      )}
      {kiosk ? <KioskControls onExit={exitKiosk} /> : (
        <button className="cbar-btn kiosk-btn" onClick={enterKiosk} title="The counter alone on the screen, without menus; keeps the screen awake"><Icon name="expand" />Full screen</button>
      )}
    </div>
  );

  if (view === 'report') return <div className="counter-app">{bar}<ClosingReport />{me.user.role === 'court_admin' && shift?.available !== false && <ShiftHistory cur={cur} biz={biz} />}</div>;

  return (
    <div className="counter-app">
      {bar}
      <div className={`terminal ${multiStall ? '' : 'no-rail'} ${mode} ${billView ? 'on-bill' : ''}`}>
        {multiStall && (
          <nav className="cat-rail" aria-label={railCats.length ? 'Menu categories' : T.Stalls}>
            <button aria-pressed={stall === 'all'} className={stall === 'all' ? 'on' : ''} onClick={() => setStall('all')}>
              <span className="cr-emoji" aria-hidden="true">🍽️</span><span className="cr-name">All items</span><em>{items.length}</em>
            </button>
            {railCats.map(c => (
              <button aria-pressed={stall === c.id} key={c.id} className={`${stall === c.id ? 'on' : ''} ${c.openNow === false ? 'later' : ''}`}
                style={{ '--h': hueOf(c.stallId || c.id) }} onClick={() => setStall(c.id)}
                title={c.openNow === false ? `Served ${hoursText(c.hours)}; guests don't see it now` : undefined}>
                <span className="cr-emoji" aria-hidden="true">{c.emoji || '🍽️'}</span>
                <span className="cr-name">{c.name}{c.stallId && d.stalls.length > 1 && <small className="cr-sub">{stallById.get(c.stallId)?.name}</small>}
                  {!c.isAvailable && <small>Sold out</small>}
                  {c.openNow === false && <small className="cr-sub">Served {hoursText(c.hours)}</small>}</span>
                <em>{items.filter(i => i.categoryId === c.id).length}</em>
              </button>
            ))}
            {!railCats.length && d.stalls.map(s => (
              <button aria-pressed={stall === s.id} key={s.id} className={stall === s.id ? 'on' : ''} style={{ '--h': hueOf(s.id) }} onClick={() => setStall(s.id)}>
                <span className="cr-emoji" aria-hidden="true">{s.emoji}</span>
                <span className="cr-name">{s.name}{!s.isOpen && <small>Closed</small>}</span>
                <em>{items.filter(i => i.stallId === s.id).length}</em>
              </button>
            ))}
          </nav>
        )}

        <section className="items-pane">
          <div className="items-search">
            <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
            <input ref={search} placeholder="Search by name or number" value={q} aria-label="Search items"
              onChange={e => setQ(e.target.value)}
              onKeyDown={e => {
                if (e.key !== 'Enter') return;
                const exact = numeric ? byCode.get(q.trim()) : null;
                const first = exact && sellable(exact) ? exact : shown.find(sellable);
                if (first) { add(first); setQ(''); }
              }} />
            {q ? <button className="ghost sm" onClick={() => setQ('')} aria-label="Clear search"><Icon name="close" /></button> : <kbd title="Press / to search">/</kbd>}
          </div>
          <div className={mode === 'classic' ? 'num-grid' : 'pos-grid'}>
            {shown.length === 0 && <div className="empty">No items match.</div>}
            {shown.map(i => {
              const ok = sellable(i);
              const st = stallById.get(i.stallId);
              const why = !st?.isOpen ? `${T.Stall} closed` : 'Sold out';
              const later = ok && offHours(i);
              const label = ok ? `Add ${i.code ?? ''} ${i.name}, ${money(i.priceCents, cur)}${later ? ', outside its serving hours' : ''}` : `${i.name}: ${why}`;
              const pic = i.imageUrl ? <img src={i.imageUrl} alt="" loading="lazy" /> : dishEmoji(i.name, st?.emoji);
              if (mode === 'classic') return (
                <button key={i.id} className={`num-tile ${inCart(i.id) ? 'in' : ''} ${flash === i.id ? 'flash' : ''} ${later ? 'later' : ''}`} style={{ '--h': hueOf(i.stallId) }}
                  disabled={!ok} onClick={() => add(i)} aria-label={label}>
                  <span className="nt-top">
                    <b className="nt-code">{i.code ?? '—'}</b>
                    <span className="nt-pic" aria-hidden="true">{pic}</span>
                  </span>
                  <span className="nt-name"><span className={`veg-dot ${i.isVeg ? '' : 'nonveg'}`} aria-hidden="true" />{i.name}</span>
                  <span className="nt-price">{ok ? money(i.priceCents, cur) : why}</span>
                  {inCart(i.id) > 0 && <b className="nt-qty">{inCart(i.id)}</b>}
                </button>
              );
              return (
                <button key={i.id} className={`pos-item ${inCart(i.id) ? 'in' : ''} ${later ? 'later' : ''}`} disabled={!ok} onClick={() => add(i)} aria-label={label}>
                  <span className="pos-media" style={{ '--h': hueOf(i.stallId) }}>
                    {i.imageUrl ? pic : <span className="pos-emoji" aria-hidden="true">{pic}</span>}
                    <span className={`veg-mark ${i.isVeg ? '' : 'nonveg'}`} aria-hidden="true" />
                    {inCart(i.id) > 0 && <b className="pos-qty">{inCart(i.id)}</b>}
                    {!ok && <span className="pos-off">{why}</span>}
                  </span>
                  <span className="pos-body">
                    <span className="pos-name">{i.code != null && <b className="nt-code sm">{i.code}</b>} {i.name}</span>
                    <span className="pos-price">{money(i.priceCents, cur)}</span>
                  </span>
                </button>
              );
            })}
          </div>
        </section>

        <aside className="bill" aria-label="Bill">
          <div className="bill-head">
            <button className="bill-back" onClick={() => setBillView(false)}>← Items</button>
            <b>New sale</b>
            {count > 0 && <span className="pill">{count} item{count === 1 ? '' : 's'}</span>}
            <span className="grow" />
            {lines.length > 0 && <button className="ghost sm" onClick={async () => { if (count < 2 || await ask(`Clear this bill? It has ${count} items.`, 'Clear bill')) clear(); }}>Clear bill</button>}
          </div>
          <div className="bill-cols" aria-hidden="true"><span>No.</span><span>Item</span><span>Qty</span><span>Amount</span></div>
          <div className="bill-lines">
            {lines.length === 0 ? (
              <div className="bill-empty"><Icon name="orders" />
                <p>{mode === 'classic' ? 'Type an item number on the keypad, or tap an item.' : 'Tap items to start a sale.'}</p></div>
            ) : lines.map(l => (
              <div key={l.key} ref={last === l.key ? lastLine : null} className={`bill-line ${last === l.key ? 'last' : ''}`}>
                <span className="bl-code">{l.item.code ?? '—'}</span>
                <span className="bl-name">{l.item.name}
                  {l.options && <em className="bl-opts">{l.options}</em>}
                  <small>{money(l.unitPriceCents, cur)}{multiStall && ` · ${stallById.get(l.item.stallId)?.name}`}</small></span>
                <span className="stepper sm">
                  <button onClick={() => dec(l.key)} aria-label={`Remove one ${l.item.name}`}>−</button><b>{l.qty}</b>
                  <button onClick={() => sellable(l.item) && addKey(l.key)} aria-label={`Add one ${l.item.name}`}>+</button>
                </span>
                <span className="bl-amt">{money(l.unitPriceCents * l.qty, cur)}
                  <button className="bl-x" onClick={() => drop(l.key)} aria-label={`Remove ${l.item.name} from the bill`}><Icon name="close" /></button></span>
              </div>
            ))}
          </div>
          <div className="bill-totals">
            {hasPackaging && (
              <label className="check bt-parcel"><input type="checkbox" checked={parcel} onChange={e => setParcel(e.target.checked)} />
                Parcel (adds packaging)</label>
            )}
            <BillRows b={bill} cur={cur} row={(l, c, k) => <div className={k === 'k-total' ? 'bt-total' : k === 'k-incl' ? 'muted small' : ''}>
              <span>{l}</span><span>{money(c, cur)}</span></div>} />
          </div>
          {mode === 'classic' && <Keypad entry={entry} typed={typed} typedItem={typedItem} cur={cur} onKey={key} onAdd={addTyped} />}
          <button className="primary pay-btn" disabled={!lines.length} onClick={openPay}>
            <span>Pay {money(total, cur)}</span><kbd>F9</kbd>
          </button>
        </aside>
        {!billView && (count > 0 || mode === 'classic') && (
          <button className={`to-bill ${count ? 'primary' : ''}`} onClick={() => { setBillView(true); window.scrollTo(0, 0); }}>
            {count ? <><span>{count} item{count === 1 ? '' : 's'}</span><b>View bill · {money(total, cur)}</b></> : <span>Open the bill and keypad</span>}
          </button>
        )}
      </div>

      {qrSale && (
        <UpiQrSale sale={qrSale} cur={cur} toast={toast}
          onPaid={o => { setQrSale(null); clear(); toast(`Order #${o.number}: UPI received`); showReceipt({ order: o, changeCents: null }); reload(); }}
          onCancelled={() => { setQrSale(null); setPaying(true); toast('QR cancelled. Choose another way to pay.'); }} />
      )}
      {shiftPanel && shift?.available && (
        <DrawerPanel state={shift} cur={cur} biz={biz} onChanged={reloadShift} onClose={() => setShiftPanel(false)} />
      )}
      {picking && (
        <OptionPicker item={picking.item} cur={cur} name={`${picking.item.code ?? ''} ${picking.item.name}`.trim()}
          onAdd={(ids, qty) => { addKey(cartKey(picking.item.id, ids), qty * picking.n); setPicking(null); }} onClose={() => setPicking(null)} />
      )}
      {paying && (
        <div className="modal" onClick={e => e.target === e.currentTarget && setPaying(false)}>
          <form className="card pay-sheet" onSubmit={e => { e.preventDefault(); charge(); }}
            onKeyDown={e => {
              const m = { F1: 'cash', F2: 'upi', F3: 'card' }[e.key];
              if (m) { e.preventDefault(); setMethod(m); return; }
              // Enter takes the payment even while a method button has focus (it would otherwise just press that button).
              if (e.key === 'Enter' && e.target.closest?.('.pay-methods')) { e.preventDefault(); charge(); }
            }}>
            <div className="pay-total"><span>Amount to pay · {count} item{count === 1 ? '' : 's'}</span><b>{money(total, cur)}</b></div>
            <div className="pay-methods" role="group" aria-label="Payment method">
              {[['cash', 'cash', 'Cash', 'F1'], ['upi', 'phone', 'UPI', 'F2'], ['card', 'payments', 'Card', 'F3']].map(([k, ic, l, f]) => (
                <button key={k} type="button" aria-pressed={method === k} className={method === k ? 'on' : ''} onClick={() => setMethod(k)}>
                  <Icon name={ic} />{l}<kbd>{f}</kbd>
                </button>
              ))}
            </div>
            {method === 'cash' && (
              <>
                <label className="pay-cash">Cash received
                  <input inputMode="decimal" autoFocus value={given} onChange={e => setGiven(e.target.value.replace(/[^\d.]/g, ''))} placeholder={(total / 100).toFixed(2)} />
                </label>
                <div className="pay-quick">
                  {quickCash.map(v => <button key={v} type="button" onClick={() => setGiven((v / 100).toString())}>{v === total ? 'Exact' : money(v, cur)}</button>)}
                </div>
                <div className={`change big ${change != null && change < 0 ? 'bad' : ''}`}>
                  {change == null ? <>Exact amount, no change</> : change < 0 ? <>Short by <b>{money(-change, cur)}</b></> : <>Give change <b>{money(change, cur)}</b></>}
                </div>
              </>
            )}
            {method === 'upi' && byQr && (
              <p className="small upi-auto">A QR for exactly {money(total, cur)} appears next. The sale confirms itself when the customer pays
                {biz.upiQr === 'test' && <b> (test mode: no money moves)</b>}.{' '}
                <button type="button" className="link-btn small" onClick={() => setOwnUpi(true)}>Customer paid to our own UPI ID instead</button></p>
            )}
            {method === 'upi' && !byQr && <UpiQr upiId={biz.upiId} name={biz.name} amountCents={total} currency={cur} />}
            {method === 'upi' && !byQr && biz.upiQr && (
              <button type="button" className="link-btn small" onClick={() => setOwnUpi(false)}>Show a QR that confirms itself instead</button>)}
            {method !== 'cash' && !byQr && (
              <label>{method === 'upi' ? 'UPI transaction ID' : 'Card slip / approval no.'} <span className="muted small">(optional)</span>
                <input value={ref} maxLength={60} autoFocus={method === 'card'} onChange={e => setRef(e.target.value)} /></label>
            )}
            <label>Customer name <span className="muted small">(optional, called out at pickup)</span>
              <input value={name} maxLength={60} onChange={e => setName(e.target.value)} placeholder="Counter" /></label>
            <label className="check"><input type="checkbox" checked={autoPrint}
              onChange={e => { setAutoPrint(e.target.checked); store.set('ch.autoprint', e.target.checked); }} /> Print the receipt automatically</label>
            <FormError>{refused}</FormError>
            <div className="pay-actions">
              <button type="button" onClick={() => setPaying(false)}>Back <kbd>Esc</kbd></button>
              <button type="submit" className="primary" disabled={busy || (method === 'cash' && change != null && change < 0)}>
                {busy ? 'Saving…' : byQr ? `Show UPI QR · ${money(total, cur)}` : `${method === 'cash' ? 'Cash' : method === 'upi' ? 'UPI' : 'Card'} received · ${money(total, cur)}`} <kbd>Enter</kbd>
              </button>
            </div>
          </form>
        </div>
      )}

      {drawer && (
        <div className="modal drawer" onClick={e => e.target === e.currentTarget && setDrawer(null)}>
          <div className="card">
            <div className="row between">
              <h3>{drawer === 'waiting' ? 'Unpaid orders' : 'Recent counter sales'}</h3>
              <button className="ghost sm" onClick={() => setDrawer(null)} aria-label="Close"><Icon name="close" /></button>
            </div>
            {drawer === 'waiting' && (d.waiting.length === 0 ? <p className="small muted">Phone orders marked "pay at counter" and self-order kiosk orders appear here. Kiosk orders go to the kitchen once paid.</p> : d.waiting.map(o => (
              <div key={o.id} className="waiting">
                <div className="row between"><b>#{o.number} · {o.customerName} {o.source === 'kiosk' ? <span className="pill info">Kiosk</span> : <span className="pill">Phone</span>}
                  {o.paymentStatus === 'expired' && <span className="pill bad">timed out</span>}</b><b>{money(o.totalCents, cur)}</b></div>
                <div className="small muted">{o.tickets.map(t => `${t.stallEmoji} ${t.lines.map(l => `${l.qty}× ${l.name}${l.options ? ` (${l.options})` : ''}`).join(', ')}`).join(' · ')} · {ago(o.createdAt)}</div>
                <div className="row mt" style={{ gap: 6 }}>
                  {METHODS.map(([k, l]) => <button key={k} className="sm" onClick={() => takePayment(o, k)}>{l} received</button>)}
                </div>
              </div>
            )))}
            {drawer === 'recent' && (d.recent.length === 0 ? <p className="small muted">None yet today.</p> : d.recent.map(o => (
              <div key={o.id} className="row between recent-row">
                <span><b>#{o.number}</b> {o.paymentMethod.toUpperCase()} · {money(o.totalCents, cur)}
                  {o.paymentStatus === 'refunded' && <span className="pill bad"> refunded</span>}
                  <span className="muted small"> · {ago(o.createdAt)}</span></span>
                <button className="sm" onClick={() => { setDrawer(null); setReceipt({ order: o, changeCents: o.cashTenderedCents != null ? o.cashTenderedCents - o.totalCents : null }); }}>Receipt</button>
              </div>
            )))}
          </div>
        </div>
      )}

      {receipt && (
        <div className="modal" onClick={e => e.target === e.currentTarget && newSale()}>
          <div className="card" style={{ maxWidth: 380 }}>
            <h3>Order #{receipt.order.number} {receipt.order.paymentStatus === 'paid' ? 'paid' : receipt.order.paymentStatus}</h3>
            {receipt.changeCents > 0 && <div className="change big">Give change <b>{money(receipt.changeCents, cur)}</b></div>}
            <div className="receipt-preview"><Receipt order={receipt.order} biz={biz} changeCents={receipt.changeCents} /></div>
            <div className="row mt">
              <button className="primary" onClick={() => window.print()}><Icon name="orders" /> Print receipt</button>
              <button onClick={newSale}>New sale <kbd>Enter</kbd></button>
            </div>
          </div>
          <PrintArea><Receipt order={receipt.order} biz={biz} changeCents={receipt.changeCents} /></PrintArea>
        </div>
      )}
    </div>
  );
}

function Keypad({ entry, typed, typedItem, cur, onKey, onAdd }) {
  return (
    <div className="keypad" aria-label="Keypad">
      <div className={`kp-display ${typed.code && !typedItem ? 'bad' : ''}`} aria-live="polite">
        <span className="kp-entry">{typed.qtyTyped ? <><b>{typed.qty}</b> × </> : null}{typed.code || <span className="kp-ph">{typed.qtyTyped ? 'item no.' : 'Item no.'}</span>}</span>
        <span className="kp-item">{typed.code ? (typedItem ? `${typedItem.name} · ${money(typedItem.priceCents * typed.qty, cur)}` : 'No such item') : 'Number, or qty × number'}</span>
      </div>
      <div className="kp-keys">
        {['7', '8', '9', 'back', '4', '5', '6', '*', '1', '2', '3', 'clear'].map(k => {
          if (k === 'back') return <button key={k} className="kp-fn" onClick={() => onKey('back')} aria-label="Delete last digit">⌫</button>;
          if (k === 'clear') return <button key={k} className="kp-fn" onClick={() => onKey('clear')} aria-label="Clear">C</button>;
          if (k === '*') return <button key={k} className="kp-fn" onClick={() => onKey('*')} disabled={!/^\d+$/.test(entry)} title="Quantity: type it, press ×, then the item number" aria-label="Times (quantity)">×</button>;
          return <button key={k} onClick={() => onKey(k)}>{k}</button>;
        })}
        <button className="kp-zero" onClick={() => onKey('0')}>0</button>
        <button className="kp-add" onClick={onAdd} disabled={!typedItem}>Add ⏎</button>
      </div>
    </div>
  );
}

function Clock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => { const id = setInterval(() => setNow(new Date()), 10000); return () => clearInterval(id); }, []);
  return <span className="cbar-clock">{now.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}</span>;
}

/** Clock, connection, full-screen and exit buttons shown in kiosk mode. */
function KioskControls({ onExit }) {
  const [full, setFull] = useState(() => !!document.fullscreenElement);
  const [online, setOnline] = useState(() => navigator.onLine);
  useEffect(() => {
    const f = () => setFull(!!document.fullscreenElement);
    const on = () => setOnline(navigator.onLine);
    document.addEventListener('fullscreenchange', f);
    window.addEventListener('online', on);
    window.addEventListener('offline', on);
    return () => { document.removeEventListener('fullscreenchange', f); window.removeEventListener('online', on); window.removeEventListener('offline', on); };
  }, []);
  return (
    <>
      {!online && <span className="pill bad">Offline</span>}
      <Clock />
      <button className="cbar-btn" aria-label={full ? 'Exit full screen' : 'Full screen'} onClick={() => (full ? document.exitFullscreen() : document.documentElement.requestFullscreen?.()).catch?.(() => {})}>
        <Icon name="expand" /><span className="cbar-long">{full ? 'Exit full screen' : 'Full screen'}</span>
      </button>
      <button className="cbar-btn" onClick={onExit}>Exit</button>
    </>
  );
}

/**
 * Kiosk mode: the counter alone on a dedicated screen — no menus or header, full screen, the display kept awake,
 * large touch targets. Bookmark /staff/kiosk on the counter PC to open it straight away.
 */
export function Kiosk() {
  const { me } = useApp();
  const t = me.tenant;
  usePageBrand({ slug: t.slug, name: t.name, logo: t.logo, color: t.brandColor });
  useEffect(() => {
    document.body.classList.add('kiosk-on');
    return () => document.body.classList.remove('kiosk-on');
  }, []);
  useWakeLock();
  return <div className="kiosk"><Counter kiosk /></div>;
}

/** QR code that pays the business's own UPI ID the exact amount (any UPI app can scan it). */
export function UpiQr({ upiId, name, amountCents, currency }) {
  const [src, setSrc] = useState('');
  const link = upiId && currency === 'INR'
    ? `upi://pay?pa=${encodeURIComponent(upiId)}&pn=${encodeURIComponent(name)}&am=${(amountCents / 100).toFixed(2)}&cu=INR`
    : '';
  useEffect(() => {
    let live = true;
    if (link) QRCode.toDataURL(link, { margin: 1, width: 220 }).then(u => live && setSrc(u)).catch(() => setSrc(''));
    else setSrc('');
    return () => { live = false; };
  }, [link]);
  if (!upiId) return <p className="small muted">Customer pays with the business's own UPI QR. Add the UPI ID in Settings to show a QR with the exact amount here.</p>;
  return (
    <div className="upi-qr">
      {src && <img src={src} width={180} height={180} alt={`UPI QR code for ${money(amountCents, currency)}`} />}
      <div className="small"><b>{money(amountCents, currency)}</b> to <code>{upiId}</code><br />
        <span className="muted">Check the payment on the business's phone before pressing "UPI received".</span></div>
    </div>
  );
}

/** Renders its children only when printing (into <body>, so the rest of the page can be hidden). */
export function PrintArea({ children, top }) {
  // top: print this instead of any other print area on the page (a Z-report over the day report).
  return createPortal(<div className={`print-only ${top ? 'print-top' : ''}`}>{children}</div>, document.body);
}

/** An 80 mm thermal-printer receipt. */
export function Receipt({ order: o, biz, changeCents }) {
  const cur = biz.currency;
  const multi = o.tickets.length > 1;
  const when = new Date(o.paidAt || o.createdAt);
  return (
    <div className="receipt">
      <BillHead biz={biz} taxes={o.taxes} />
      <div className="r-token">TOKEN #{o.number}</div>
      {o.parcel && <div className="r-center"><b>PARCEL</b></div>}
      <div className="r-row"><span>{when.toLocaleDateString('en-IN')} {when.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}</span><span>{o.customerName}</span></div>
      <div className="r-rule" />
      {o.tickets.map(t => (
        <div key={t.id}>
          {multi && <div className="r-stall">{t.stallName}</div>}
          {t.lines.map((l, i) => (
            <div key={i}>
              <div className="r-row"><span>{l.qty} × {l.name}</span><span>{money(l.qty * l.unitPriceCents, cur)}</span></div>
              {l.options && <div className="r-opt">{l.options}</div>}
            </div>
          ))}
        </div>
      ))}
      <div className="r-rule" />
      <BillRows b={o} cur={cur} labels={{ total: 'TOTAL' }}
        row={(l, c, k) => <div className={`r-row ${k === 'k-total' ? 'r-total' : ''}`}><span>{l}</span><span>{money(c, cur)}</span></div>} />
      <div className="r-row"><span>Paid by {o.paymentMethod.toUpperCase()}{o.paymentStatus !== 'paid' ? ` (${o.paymentStatus})` : ''}</span>
        {o.paymentRef && <span>Ref {o.paymentRef}</span>}</div>
      {o.cashTenderedCents != null && (
        <>
          <div className="r-row"><span>Cash</span><span>{money(o.cashTenderedCents, cur)}</span></div>
          <div className="r-row"><span>Change</span><span>{money(changeCents ?? o.cashTenderedCents - o.totalCents, cur)}</span></div>
        </>
      )}
      <div className="r-rule" />
      <div className="r-center">{multi ? 'Collect each part from its counter when your token is called.' : 'Please collect when your token is called.'}<br />Thank you!</div>
    </div>
  );
}

function ClosingReport() {
  const [date, setDate] = useState(todayLocal);
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Kolkata';
  const [r, reload, error] = useData(`/counter/report?date=${date}&tz=${encodeURIComponent(tz)}`);
  if (error && !r) return <Wait error={error} retry={reload} />;
  const body = r && <ReportBody r={r} />;
  return (
    <div className="card">
      <div className="row between">
        <h3>Closing report</h3>
        <div className="row">
          <input type="date" value={date} max={todayLocal()} onChange={e => setDate(e.target.value)} aria-label="Day" />
          <button onClick={reload}>Refresh</button>
          <button className="primary" onClick={() => window.print()} disabled={!r}>Print</button>
        </div>
      </div>
      {!r ? <Wait /> : body}
      {r && <PrintArea><div className="receipt">{body}</div></PrintArea>}
    </div>
  );
}

export function ReportBody({ r, shift }) {
  const cur = r.currency;
  const label = { cash: 'Cash', upi: 'UPI', card: 'Card' };
  if (r.cashHidden) {
    return (
      <div className="report">
        {!shift && <p className="small muted">{r.business} · {r.date} ({r.timeZone})</p>}
        <p><b>{r.totals.orders} order{r.totals.orders === 1 ? '' : 's'}</b> so far.</p>
        <p className="banner info"><span>The money figures appear after you count the drawer and close your shift, so the count is your own.</span></p>
        {r.taken.length > 0 && <table><tbody>{r.taken.map((t, i) => <tr key={i}><td>{label[t.method] || t.method}</td><td className="num">{t.orders}</td><td className="num">{money(t.totalCents, cur)}</td></tr>)}</tbody></table>}
      </div>
    );
  }
  const src = { counter: 'counter', online: 'phone orders', kiosk: 'self-order kiosk' };
  return (
    <div className="report">
      {!shift && <p className="small muted">{r.business} · {r.date} ({r.timeZone})</p>}
      <div className="stats">
        {!shift && <div><span className="small muted">Cash taken less cash refunds</span><b>{money(r.totals.cashInDrawerCents, cur)}</b></div>}
        <div><span className="small muted">Total taken</span><b>{money(r.totals.takenCents, cur)}</b><span className="small muted">{r.totals.orders} orders</span></div>
        <div><span className="small muted">Refunds</span><b>{money(r.totals.refundedCents, cur)}</b></div>
        <div><span className="small muted">Net</span><b>{money(r.totals.netCents, cur)}</b><span className="small muted">incl. tax {money(r.totals.taxCents, cur)}</span></div>
      </div>
      <h4>By payment method</h4>
      <table><tbody>
        {r.taken.length === 0 && <tr><td className="muted">Nothing taken on this day.</td></tr>}
        {r.taken.map((t, i) => (
          <tr key={i}><td>{label[t.method] || t.method} <span className="muted small">({src[t.source]})</span></td><td className="num">{t.orders}</td><td className="num">{money(t.totalCents, cur)}</td></tr>
        ))}
      </tbody></table>
      {r.refunds.length > 0 && (<>
        <h4>Refunds</h4>
        <table><tbody>{r.refunds.map((t, i) => <tr key={i}><td>{label[t.method] || t.method}</td><td className="num">{t.orders}</td><td className="num">−{money(t.totalCents, cur)}</td></tr>)}</tbody></table>
      </>)}
      {r.taxByRate?.length > 0 && (<>
        <h4>{r.tax?.taxMode === 'gst' ? 'GST' : 'Tax'} by rate</h4>
        <table>
          <thead><tr><th>Rate</th><th className="num">Taxable</th>
            {r.tax?.taxMode === 'gst' ? <><th className="num">CGST</th><th className="num">SGST</th></> : <th className="num">Tax</th>}</tr></thead>
          <tbody>{r.taxByRate.map((t, i) => (
            <tr key={i}><td>{t.rateBp == null ? 'Older bills' : `${t.rateBp / 100}%`}</td><td className="num">{money(t.taxableCents, cur)}</td>
              {r.tax?.taxMode === 'gst'
                ? <><td className="num">{money(Math.floor(t.taxCents / 2), cur)}</td><td className="num">{money(t.taxCents - Math.floor(t.taxCents / 2), cur)}</td></>
                : <td className="num">{money(t.taxCents, cur)}</td>}</tr>
          ))}</tbody>
        </table>
        {(r.charges?.discountCents > 0 || r.charges?.serviceChargeCents > 0 || r.charges?.packagingCents > 0) && (
          <p className="small muted">Discounts {money(r.charges.discountCents, cur)} · Service charge {money(r.charges.serviceChargeCents, cur)} ·
            Packaging {money(r.charges.packagingCents, cur)} · Round-off {money(r.charges.roundOffCents, cur)}</p>
        )}
      </>)}
      {r.byPerson.length > 0 && (<>
        <h4>Taken at the counter, by person</h4>
        <table><tbody>{r.byPerson.map((t, i) => <tr key={i}><td>{t.name}</td><td>{label[t.method] || t.method}</td><td className="num">{t.orders}</td><td className="num">{money(t.totalCents, cur)}</td></tr>)}</tbody></table>
      </>)}
      <p className="small muted mt">
        Online UPI/card payments go straight to the business's Razorpay account and are included above as "phone orders".
        {r.unpaid.orders > 0 && <> <b>{r.unpaid.orders} phone order{r.unpaid.orders > 1 ? 's' : ''} ({money(r.unpaid.totalCents, cur)}) placed this day are still unpaid.</b></>}
      </p>
    </div>
  );
}
