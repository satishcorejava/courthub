import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router';
import { useApp } from '../app-context.jsx';
import { useAction, useData, useSubmit } from '../hooks.js';
import { api, dishEmoji, draft as keep, money } from '../lib.js';
import { PrintArea, UpiQr } from './Counter.jsx';
import TableUpiQrWait from './TableUpiQrWait.jsx';
import { BillHead, BillRows } from '../bill.jsx';
import { hoursText } from '../menuGroups.js';
import { cartKey, hasOptions, OptionPicker, orderLine, resolveLine } from '../options.jsx';
import Icon from '../components/Icon.jsx';
import { ask, FormError, Problem, Wait } from '../ui.jsx';

const hm = (iso, timeZone) => new Intl.DateTimeFormat('en-IN', { timeZone, hour: 'numeric', minute: '2-digit' }).format(new Date(iso));

const STATUS = {
  free: ['Free', 'free'], seated: ['Seated', 'seated'], ordered: ['In the kitchen', 'ordered'],
  ready: ['Food ready', 'ready'], served: ['Served', 'served'],
};

const minutes = iso => Math.max(0, Math.floor((Date.now() - new Date(iso)) / 60000));
const since = iso => { const m = minutes(iso); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`; };
const toCents = v => Math.round(parseFloat(String(v).replace(',', '.')) * 100);
const fromCents = c => (c / 100).toFixed(2);

/** The floor: every table at a glance, live. Tap a table to seat guests, order, serve and settle. */
export default function Floor() {
  const [d, reload, err] = useData('/tables/floor');
  const [menu, reloadMenu, menuError] = useData(d ? '/tables/menu' : null);
  const [openId, setOpenId] = useState(null);
  const [area, setArea] = useState('all');
  const [, setTick] = useState(0);

  useEffect(() => {
    const i = setInterval(() => { reload(); setTick(x => x + 1); }, 5000);
    return () => clearInterval(i);
  }, [reload]);

  const areas = useMemo(() => [...new Set((d?.tables || []).map(t => t.area || 'Tables'))], [d]);
  const attention = useMemo(() => (d?.tables || [])
    .filter(t => t.callKind || t.heldRounds > 0 || t.status === 'ready')
    .sort((a, b) => String(a.callAt || a.openedAt).localeCompare(String(b.callAt || b.openedAt))), [d]);

  const [seatBooking, setSeatBooking] = useState(null);
  const act = useAction();
  const { toast } = useApp();
  const seatArrival = act(async (b, tableId) => {
    const r = await api(`/reservations/${b.id}/seat`, { method: 'POST', body: tableId ? { tableId } : {} });
    setSeatBooking(null);
    toast(`${b.guestName} seated`);
    await reload();
    setOpenId(r.tableId);
  });
  const arrived = b => (b.tableId ? seatArrival(b) : setSeatBooking(b));

  if (!d) return <Wait error={err} retry={reload} />;
  const tz = d.business.timeZone;
  const dueSoon = (d.arrivals || []).filter(b => new Date(b.startsAt) - Date.now() < 45 * 60000);
  if (!d.tables.length) {
    return <><h1 className="pg-title">Floor</h1><div className="card empty"><h2>No tables yet</h2>{d.role === 'court_admin' ? <Link className="btn primary" to="/staff/tables">Add tables</Link> : <p>Ask the owner to add them.</p>}</div></>;
  }
  const open = d.tables.find(t => t.id === openId);
  const shown = d.tables.filter(t => area === 'all' || (t.area || 'Tables') === area);
  const count = s => d.tables.filter(t => t.status === s).length;
  const busy = d.tables.length - count('free');

  return (
    <div className="floor">
      <div className="floor-bar">
        <h1>Floor</h1>
        <span className="pill">{busy} of {d.tables.length} occupied</span>
        <div className="chips" role="group" aria-label="Areas">
          {areas.length > 1 && ['all', ...areas].map(a => (
            <button key={a} aria-pressed={area === a} className={`tab sm ${area === a ? 'on' : ''}`} onClick={() => setArea(a)}>
              {a === 'all' ? 'All areas' : a}</button>
          ))}
        </div>
        <div className="legend small" aria-hidden="true">
          {Object.entries(STATUS).map(([k, [l, c]]) => <span key={k}><i className={`dot ${c}`} />{l}</span>)}
        </div>
      </div>

      {dueSoon.length > 0 && (
        <div className="arrivals" aria-live="polite">
          <span className="small muted"><Icon name="bookings" /> Arriving</span>
          {dueSoon.map(b => {
            const late = new Date(b.startsAt) < Date.now() - 5 * 60000;
            return (
              <div key={b.id} className={`arr ${late ? 'late' : ''}`}>
                <span><b>{hm(b.startsAt, tz)}</b> {b.guestName} · {b.party} guests · {b.tableLabel || 'no table'}{late && ' · late'}</span>
                <button className="primary sm" onClick={() => arrived(b)}>Arrived</button>
              </div>
            );
          })}
        </div>
      )}

      {attention.length > 0 && (
        <div className="attention" aria-live="polite">
          {attention.map(t => (
            <button key={t.id} className="att" onClick={() => setOpenId(t.id)}>
              <b>{t.label}</b>
              {t.callKind === 'waiter' && <span><Icon name="bell" />Calling the waiter</span>}
              {t.callKind === 'bill' && <span><Icon name="orders" />Wants the bill</span>}
              {t.heldRounds > 0 && <span><Icon name="phone" />Guest order to confirm</span>}
              {t.status === 'ready' && <span><Icon name="check" />Food ready to serve</span>}
            </button>
          ))}
        </div>
      )}

      {(area === 'all' ? areas : [area]).map(a => (
        <section key={a}>
          {areas.length > 1 && area === 'all' && <h4 className="area-title">{a}</h4>}
          <div className="table-grid">
            {shown.filter(t => (t.area || 'Tables') === a).map(t => (
              <button key={t.id} className={`tcard ${STATUS[t.status][1]}`} onClick={() => setOpenId(t.id)}
                aria-label={`Table ${t.label}, ${STATUS[t.status][0]}${t.callKind === 'bill' ? ', asking for the bill' : t.callKind ? ', calling the waiter' : ''}${t.heldRounds > 0 ? ', guest order waiting for OK' : ''}${t.orderId ? `, bill ${money(t.totalCents, d.business.currency)}` : ''}`}>
                <div className="tc-top"><b className="tc-label">{t.label}</b>
                  {(t.callKind || t.heldRounds > 0) && <span className="tc-alert" aria-hidden="true"><Icon name={t.callKind === 'bill' ? 'orders' : t.heldRounds > 0 ? 'phone' : 'bell'} /></span>}</div>
                <div className="tc-status">{STATUS[t.status][0]}</div>
                {t.orderId ? (
                  <>
                    <div className="tc-meta">{t.guests ? `${t.guests} guest${t.guests === 1 ? '' : 's'}` : `${t.seats} seats`} · {since(t.openedAt)}</div>
                    <div className="tc-meta"><b>{money(t.totalCents, d.business.currency)}</b>{t.billPrintedAt && ' · bill given'}</div>
                    {t.waiterName && <div className="tc-meta muted">{t.waiterName}</div>}
                  </>
                ) : <div className="tc-meta muted">{t.seats} seats</div>}
                {t.booking && (
                  <div className={`tc-book ${t.orderId ? 'clash' : ''}`}><Icon name="bookings" />{hm(t.booking.startsAt, tz)} {t.booking.guestName} · {t.booking.party}</div>
                )}
              </button>
            ))}
          </div>
        </section>
      ))}

      {seatBooking && (
        <PickTable title={`Seat ${seatBooking.guestName} (${seatBooking.party} guests)`} note="Choose the table they are sitting at."
          tables={d.tables.filter(t => t.status === 'free' && t.seats >= seatBooking.party)} empty="No free table seats this many guests."
          onPick={t => seatArrival(seatBooking, t.id)} onClose={() => setSeatBooking(null)} />
      )}
      {open && <TablePanel key={open.id} table={open} floor={d} menu={menu} menuError={menuError} retryMenu={reloadMenu} onClose={() => setOpenId(null)} onChanged={reload} />}
    </div>
  );
}

/** One table: seat, order rounds, confirm guest orders, serve, and settle the bill. */
function TablePanel({ table, floor, menu, menuError, retryMenu, onClose, onChanged }) {
  const { toast } = useApp();
  const act = useAction();
  const biz = floor.business;
  const cur = biz.currency;
  const [order, setOrder] = useState(null);
  const [qrInfo, setQrInfo] = useState({}); // { upiQr: a QR on screen, upiReceivedCents: UPI received by QR }
  const [qrWait, setQrWait] = useState(null); // the UPI QR being paid
  const draftKeep = `ch.round.${table.id}.${table.orderId || 'new'}`; // a round belongs to these guests, not to the table
  const [loadError, setLoadError] = useState(null);
  const [draft, setDraft] = useState(() => keep.get(draftKeep, {}));
  useEffect(() => keep.set(draftKeep, Object.fromEntries(Object.entries(draft).filter(([, n]) => n > 0))), [draftKeep, draft]); // cart key (item, options) → qty for the round being taken
  const [picking, setPicking] = useState(null); // item whose size and add-ons are being chosen
  const [q, setQ] = useState('');
  const [stall, setStall] = useState('all');
  const [view, setView] = useState(table.orderId ? 'bill' : 'order');
  const [sheet, setSheet] = useState(null); // 'settle' | 'move' | 'merge' | 'discount'
  const [guests, setGuests] = useState(2);
  const [printing, setPrinting] = useState(null); // { order, payments, changeCents }
  const [done, setDone] = useState(null); // settled: receipt
  const search = useRef(null);

  const load = useCallback(async () => {
    if (!table.orderId) { setOrder(null); return; }
    try {
      const r = await api(`/tables/seatings/${table.orderId}`);
      setOrder(r.order);
      setLoadError(null);
      setQrInfo({ upiQr: r.upiQr, upiReceivedCents: r.upiReceivedCents || 0 });
    } catch (e) { setLoadError(e); }
  }, [table.orderId]);
  // Reload the bill when anything at the table changes on the floor.
  useEffect(() => { load(); }, [load, table.tickets, table.heldRounds, table.totalCents, table.ready, table.cooking]);

  useEffect(() => {
    const onKey = e => { if (e.key === 'Escape' && !sheet && !printing && !picking && !qrWait) onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, sheet, printing, picking, qrWait]);

  useEffect(() => {
    if (!printing) return undefined;
    const t = setTimeout(() => window.print(), 300);
    const after = () => setPrinting(null);
    window.addEventListener('afterprint', after);
    return () => { clearTimeout(t); window.removeEventListener('afterprint', after); };
  }, [printing]);

  const items = menu?.items || [];
  // Sections outside their serving hours: guests can't order them; staff still can, on request.
  const offHours = i => (menu?.categories || []).find(c => c.id === i.categoryId)?.openNow === false;
  const byId = useMemo(() => Object.fromEntries(items.map(i => [i.id, i])), [items]);
  const found = useMemo(() => {
    const s = q.trim().toLowerCase();
    return items.filter(i => (stall === 'all' || i.categoryId === stall || i.stallId === stall)
      && (!s || String(i.code) === s || i.name.toLowerCase().includes(s)));
  }, [items, q, stall]);
  const draftLines = Object.entries(draft).filter(([, n]) => n > 0).map(([k, n]) => resolveLine(k, n, byId)).filter(Boolean);
  const draftTotal = draftLines.reduce((s, l) => s + l.unitPriceCents * l.qty, 0);
  const inDraft = id => draftLines.reduce((a, l) => a + (l.item.id === id ? l.qty : 0), 0);
  const rounds = useMemo(() => {
    const m = new Map();
    for (const t of order?.tickets || []) {
      if (!m.has(t.round)) m.set(t.round, { round: t.round, held: t.held, createdAt: t.createdAt, tickets: [] });
      m.get(t.round).tickets.push(t);
    }
    return [...m.values()].sort((a, b) => b.round - a.round);
  }, [order]);
  const billed = (order?.tickets || []).some(t => !t.held);

  const after = async (msg, r) => {
    if (msg) toast(msg);
    if (r?.order) setOrder(r.order);
    await load();
    onChanged();
  };
  const addItem = (item, n = 1) => {
    if (!item.isAvailable) { toast(`${item.name} is sold out`, true); return; }
    if (hasOptions(item) && n > 0) { setPicking(item); return; }
    bump(item.id, n);
  };
  const bump = (k, n) => setDraft(d => ({ ...d, [k]: Math.max(0, Math.min(20, (d[k] || 0) + n)) }));
  const onSearchKey = e => {
    if (e.key === 'Enter' && found.length) {
      e.preventDefault();
      const exact = found.find(i => String(i.code) === q.trim()) || found[0];
      addItem(exact);
      setQ('');
    }
  };

  const seatBooked = act(async () => {
    await api(`/reservations/${table.booking.id}/seat`, { method: 'POST', body: {} });
    await after(`${table.booking.guestName} seated at ${table.label}`);
  });
  const seat = act(async () => after(`${table.label}: guests seated`, await api(`/tables/${table.id}/seat`, { method: 'POST', body: { guests } })));
  const send = act(async () => {
    const r = await api(`/tables/${table.id}/rounds`, { method: 'POST',
      body: { items: draftLines.map(orderLine) } });
    setDraft({});
    setView('bill');
    await after(`Sent to the kitchen: ${table.label}`, r);
  });
  const decide = act(async (round, accept) => after(accept ? 'Guest order sent to the kitchen' : 'Guest order removed',
    await api(`/tables/seatings/${order.id}/held/${round}`, { method: 'POST', body: { accept } })));
  const served = act(async t => after(`${t.stallName}: served`, await api(`/tables/tickets/${t.id}/served`, { method: 'POST', body: {} })));
  const voidLine = act(async l => {
    if (!await ask(`Remove ${l.qty} × ${l.name}${l.options ? ` (${l.options})` : ''} from the bill?`, 'Remove')) return;
    await after('Removed from the bill', await api(`/tables/lines/${l.id}`, { method: 'DELETE' }));
  });
  const patch = act(async (body, msg) => { await after(msg, await api(`/tables/seatings/${order.id}`, { method: 'PATCH', body })); return true; });
  const clearCall = act(async () => after('Done', await api(`/tables/${table.id}/call/clear`, { method: 'POST', body: {} })));
  const free = act(async () => {
    if (!await ask(`Free ${table.label}? Nothing is on its bill.`, 'Free table', { danger: false })) return;
    await api(`/tables/seatings/${order.id}`, { method: 'DELETE' });
    toast(`${table.label} is free`);
    onChanged();
    onClose();
  });
  const printBill = act(async () => {
    const r = await api(`/tables/seatings/${order.id}`, { method: 'PATCH', body: { billPrinted: true } });
    setPrinting({ order: r.order, payments: [] });
    onChanged();
  });

  const occupied = floor.tables.filter(t => t.orderId && t.id !== table.id);
  const freeTables = floor.tables.filter(t => !t.orderId);

  return (
    <div className="modal tpanel-wrap" onClick={e => e.target === e.currentTarget && onClose()}>
      <div className="tpanel card" role="dialog" aria-label={`Table ${table.label}`}>
        <div className="tp-head">
          <div>
            <h3>Table {table.label} <span className={`pill st-${STATUS[table.status][1]}`}>{STATUS[table.status][0]}</span></h3>
            <div className="small muted">
              {table.area && `${table.area} · `}{table.seats} seats
              {order && <> · Bill #{order.number} · opened {since(order.createdAt)} ago{order.waiterName && ` · ${order.waiterName}`}</>}
            </div>
          </div>
          <button className="ghost" onClick={onClose} aria-label="Close"><Icon name="close" /></button>
        </div>

        {table.callKind && (
          <div className="banner warn">
            <span>{table.callKind === 'bill' ? 'The guests asked for the bill' : 'The guests are calling the waiter'} · {since(table.callAt)} ago</span>
            <button className="sm" onClick={clearCall}>Seen to</button>
          </div>
        )}

        {done && (
          <div className="tp-done">
            <div className="big-tick" aria-hidden="true"><Icon name="check" /></div>
            <h3>Bill #{done.order.number} settled</h3>
            {done.changeCents > 0 && <p className="change">Change to give: <b>{money(done.changeCents, cur)}</b></p>}
            <div className="row center">
              <button className="primary" onClick={() => setPrinting(done)}>Print receipt</button>
              <button onClick={onClose}>Back to the floor</button>
            </div>
          </div>
        )}

        {!table.orderId && !order && !done && table.booking && (
          <div className="banner info tp-booked">
            <span>Booked for <b>{hm(table.booking.startsAt, biz.timeZone)}</b>: {table.booking.guestName}, {table.booking.party} guests
              {table.booking.notes && ` · “${table.booking.notes}”`}</span>
            <button className="primary sm" onClick={seatBooked}>They’re here</button>
          </div>
        )}
        {!table.orderId && !order && !done && (
          <div className="tp-seat">
            <label>Guests
              <div className="stepper">
                <button type="button" onClick={() => setGuests(g => Math.max(1, g - 1))} aria-label="Fewer guests">−</button>
                <b>{guests}</b>
                <button type="button" onClick={() => setGuests(g => Math.min(99, g + 1))} aria-label="More guests">+</button>
              </div>
            </label>
            <button className="primary" onClick={seat}>Seat guests</button>
            <span className="small muted">…or add items below: the table opens with the first round.</span>
          </div>
        )}

        {!done && (
          <div className="tp-tabs">
            <button aria-pressed={view === 'order'} className={view === 'order' ? 'on' : ''} onClick={() => { setView('order'); setTimeout(() => search.current?.focus(), 0); }}>
              Add items{draftLines.length > 0 && <span className="pill">{draftLines.reduce((n, l) => n + l.qty, 0)}</span>}</button>
            <button aria-pressed={view === 'bill'} className={view === 'bill' ? 'on' : ''} onClick={() => setView('bill')} disabled={!order}>
              Bill{order && ` · ${money(order.totalCents, cur)}`}</button>
          </div>
        )}

        {!done && view === 'order' && (
          <div className="tp-order">
            <div className="tp-menu">
              <input ref={search} className="items-search" placeholder="Item number or name, then Enter" value={q} autoFocus
                onChange={e => setQ(e.target.value)} onKeyDown={onSearchKey} aria-label="Find an item" />
              <div className="chips">
                {[{ id: 'all', name: 'All' }, ...((menu?.categories || []).filter(c => items.some(i => i.categoryId === c.id)).length
                  ? menu.categories.filter(c => items.some(i => i.categoryId === c.id)) : menu?.stalls || [])].map(s => (
                  <button aria-pressed={stall === s.id} key={s.id} className={`tab sm ${stall === s.id ? 'on' : ''} ${s.openNow === false ? 'later' : ''}`} onClick={() => setStall(s.id)}
                    title={s.openNow === false ? `Served ${hoursText(s.hours)}; guests don't see it now` : undefined}>{s.emoji} {s.name}</button>
                ))}
              </div>
              {!menu && <Wait error={menuError} retry={retryMenu} label="Loading the menu…" />}
              <div className="tp-items">
                {found.map(i => (
                  <button key={i.id} className={`tp-item ${i.isAvailable ? '' : 'off'} ${offHours(i) ? 'later' : ''}`} onClick={() => addItem(i)} disabled={!i.isAvailable}>
                    {i.code != null && <span className="nt-code">{i.code}</span>}
                    <span className="tp-iname"><i className={`veg-dot ${i.isVeg ? 'veg' : 'nonveg'}`} aria-hidden="true" />{i.name}</span>
                    <span className="small muted">{i.isAvailable ? money(i.priceCents, cur) : 'sold out'}</span>
                    {inDraft(i.id) > 0 && <span className="nt-qty">{inDraft(i.id)}</span>}
                  </button>
                ))}
              </div>
            </div>
            <div className="tp-draft">
              <h4>New round{order ? ` (round ${Math.max(0, ...(order.tickets || []).map(t => t.round)) + 1})` : ''}</h4>
              {draftLines.length === 0 && <p className="small muted">Tap items or type their number.</p>}
              {draftLines.map(l => (
                <div key={l.key} className="draft-line">
                  <span>{dishEmoji(l.item.name, '')} {l.item.name}{l.options && <em className="bl-opts">{l.options}</em>}</span>
                  <div className="stepper sm">
                    <button onClick={() => bump(l.key, -1)} aria-label={`One less ${l.item.name}`}>−</button>
                    <b>{l.qty}</b>
                    <button onClick={() => bump(l.key, 1)} aria-label={`One more ${l.item.name}`}>+</button>
                  </div>
                  <span className="num">{money(l.unitPriceCents * l.qty, cur)}</span>
                </div>
              ))}
              <button className="primary pay-btn" disabled={!draftLines.length} onClick={send}>
                Send to kitchen{draftLines.length > 0 && ` · ${money(draftTotal, cur)}`}</button>
            </div>
          </div>
        )}

        {!done && view === 'bill' && !order && table.orderId && (loadError ? <Problem error={loadError} retry={load} /> : <Wait />)}
        {!done && view === 'bill' && order && (
          <div className="tp-bill">
            {rounds.length === 0 && <p className="muted">Nothing ordered yet. Use “Add items”.</p>}
            {rounds.map(r => (
              <div key={r.round} className={`round ${r.held ? 'held' : ''}`}>
                <div className="row between">
                  <b>Round {r.round}{r.held && ' · from the guests’ phone'}</b>
                  <span className="small muted">{new Date(r.createdAt).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}</span>
                </div>
                {r.tickets.map(t => (
                  <div key={t.id} className="rt">
                    <div className="row between small">
                      <span>{t.stallEmoji} {t.stallName}</span>
                      {!r.held && (
                        <span className="row" style={{ gap: 6 }}>
                          <span className={`pill ${t.status === 'ready' ? 'ok' : t.status === 'collected' ? '' : 'warn'}`}>
                            {{ new: 'waiting', preparing: 'cooking', ready: 'ready', collected: 'served' }[t.status]}</span>
                          {t.status !== 'collected' && <button className={`sm ${t.status === 'ready' ? 'primary' : ''}`} onClick={() => served(t)}>Served</button>}
                        </span>
                      )}
                    </div>
                    {t.lines.map(l => (
                      <div key={l.id} className="bl">
                        <span>{l.qty} × {l.name}{l.options && <em className="bl-opts">{l.options}</em>}</span>
                        <span className="num">{money(l.qty * l.unitPriceCents, cur)}
                          {!r.held && <button className="ghost sm void" onClick={() => voidLine(l)} aria-label={`Remove ${l.name}`} title="Remove from the bill"><Icon name="close" /></button>}</span>
                      </div>
                    ))}
                  </div>
                ))}
                {r.held && (
                  <div className="row">
                    <button className="primary sm" onClick={() => decide(r.round, true)}>Send to kitchen</button>
                    <button className="sm danger" onClick={async () => await ask(`Remove the guests’ order? The kitchen won't make it.`, 'Remove order') && decide(r.round, false)}>Remove</button>
                  </div>
                )}
              </div>
            ))}
            <div className="bill-totals">
              <BillRows b={order} row={(l, c, k) => <div className={`row between ${k === 'k-total' ? 'total' : k === 'k-incl' ? 'small muted' : ''}`}>
                <span>{l}</span><span>{money(c, cur)}</span></div>} />
            </div>
            <div className="tp-actions">
              <label className="row small" style={{ gap: 6 }}>Guests
                <input type="number" min="1" max="99" key={`g-${order.guests}`} defaultValue={order.guests ?? ''} style={{ width: 64 }}
                  onBlur={e => { const n = Number(e.target.value); if (e.target.value && Number.isInteger(n) && n !== order.guests) patch({ guests: n }, 'Guests updated'); }} /></label>
              <button className="sm" onClick={() => setSheet('move')}>Move table</button>
              <button className="sm" onClick={() => setSheet('merge')} disabled={!occupied.length}>Merge</button>
              {floor.canDiscount && <button className="sm" onClick={() => setSheet('discount')} disabled={!billed}>Discount</button>}
              {!billed && <button className="sm danger" onClick={free}>Free table</button>}
            </div>
            {qrInfo.upiQr && (
              <div className="banner info">
                <span>A UPI QR for {money(qrInfo.upiQr.amountCents, cur)} is waiting to be paid.</span>
                <button className="primary sm" onClick={() => setQrWait(qrInfo.upiQr)}>Show QR</button>
              </div>
            )}
            {qrInfo.upiReceivedCents > 0 && (
              <div className="banner ok"><span>{money(qrInfo.upiReceivedCents, cur)} received by UPI QR. Settle the rest of the bill.</span></div>
            )}
            <div className="row tp-pay">
              <button onClick={printBill} disabled={!billed}>Print bill</button>
              <button className="primary pay-btn" onClick={() => setSheet('settle')} disabled={!billed || rounds.some(r => r.held) || !!qrInfo.upiQr}>
                Settle {money(order.totalCents - (qrInfo.upiReceivedCents || 0), cur)}</button>
            </div>
            {rounds.some(r => r.held) && <p className="small muted">Confirm or remove the guests’ order before settling.</p>}
          </div>
        )}
      </div>

      {sheet === 'move' && (
        <PickTable title={`Move ${table.label} to…`} tables={freeTables} empty="No free tables." onClose={() => setSheet(null)}
          onPick={async t => { if (await patch({ tableId: t.id }, `Moved to ${t.label}`)) { setSheet(null); onClose(); } }} />
      )}
      {sheet === 'merge' && (
        <PickTable title={`Merge ${table.label}’s bill into…`} tables={occupied} empty="No other open tables." onClose={() => setSheet(null)}
          note={`${table.label} becomes free; its rounds move to the table you pick.`}
          onPick={act(async t => {
            await api(`/tables/seatings/${order.id}/merge`, { method: 'POST', body: { intoId: t.orderId } });
            toast(`${table.label} merged into ${t.label}`);
            setSheet(null);
            onChanged();
            onClose();
          })} />
      )}
      {sheet === 'discount' && order && (
        <Discount order={order} cur={cur} onClose={() => setSheet(null)}
          onSave={async c => { if (await patch({ discountCents: c }, c ? `Discount ${money(c, cur)}` : 'Discount removed')) setSheet(null); }} />
      )}
      {sheet === 'settle' && order && (
        <Settle order={order} biz={biz} guests={order.guests} received={qrInfo.upiReceivedCents || 0} onClose={() => setSheet(null)}
          onQr={qr => { setSheet(null); setQrWait(qr); load(); }}
          onDone={r => { setSheet(null); setDone(r); setOrder(null); onChanged(); }} />
      )}
      {qrWait && order && (
        <TableUpiQrWait qr={qrWait} number={order.number} cur={cur} toast={toast}
          onSettled={r => { setQrWait(null); setDone(r); setOrder(null); toast('UPI received. Bill settled'); onChanged(); }}
          onReceived={() => { setQrWait(null); toast('UPI received, but the bill changed meanwhile. Settle the rest.'); load(); onChanged(); }}
          onCancelled={() => { setQrWait(null); load(); setSheet('settle'); }} />
      )}
      {picking && <OptionPicker item={picking} cur={cur} onClose={() => setPicking(null)}
        onAdd={(ids, n) => { bump(cartKey(picking.id, ids), n); setPicking(null); }} />}
      {printing && <PrintArea><TableBill order={printing.order} payments={printing.payments} changeCents={printing.changeCents} biz={biz} /></PrintArea>}
    </div>
  );
}

export function PickTable({ title, tables, empty, note, onPick, onClose }) {
  return (
    <div className="modal" onClick={e => e.target === e.currentTarget && onClose()}>
      <div className="card">
        <h3>{title}</h3>
        {note && <p className="small muted">{note}</p>}
        {!tables.length && <p className="muted">{empty}</p>}
        <div className="pick-grid">
          {tables.map(t => <button key={t.id} onClick={() => onPick(t)}><b>{t.label}</b><span className="small muted">{t.area || ''}</span></button>)}
        </div>
        <div className="row mt"><button onClick={onClose}>Cancel</button></div>
      </div>
    </div>
  );
}

function Discount({ order, cur, onSave, onClose }) {
  const [mode, setMode] = useState('pct');
  const [v, setV] = useState(order.discountCents ? fromCents(order.discountCents) : '');
  const cents = mode === 'pct' ? Math.round(order.subtotalCents * (parseFloat(v) || 0) / 100) : (toCents(v) || 0);
  const bad = cents < 0 || cents > order.subtotalCents;
  return (
    <div className="modal" onClick={e => e.target === e.currentTarget && onClose()}>
      <form className="card form" style={{ maxWidth: 380, width: '100%' }} onSubmit={e => { e.preventDefault(); if (!bad) onSave(cents); }}>
        <h3>Discount</h3>
        <div className="seg">
          <button aria-pressed={mode === 'pct'} type="button" className={mode === 'pct' ? 'on' : ''} onClick={() => { setMode('pct'); setV(''); }} aria-label="Percent">%</button>
          <button aria-pressed={mode === 'amt'} type="button" className={mode === 'amt' ? 'on' : ''} onClick={() => { setMode('amt'); setV(''); }}>{cur}</button>
        </div>
        <label>{mode === 'pct' ? 'Percent off the food' : 'Amount off'}
          <input type="number" min="0" step={mode === 'pct' ? '1' : '0.01'} max={mode === 'pct' ? 100 : order.subtotalCents / 100} autoFocus
            value={v} onChange={e => setV(e.target.value)} aria-invalid={bad} /></label>
        <p className="small">Discount: <b>{money(cents, cur)}</b> of {money(order.subtotalCents, cur)}. Tax and service charge are worked out after the discount.</p>
        <div className="row"><button className="primary" disabled={bad}>Apply</button>
          {order.discountCents > 0 && <button type="button" onClick={() => onSave(0)}>Remove discount</button>}
          <button type="button" onClick={onClose}>Cancel</button></div>
      </form>
    </div>
  );
}

const METHODS = [['cash', 'Cash', 'cash'], ['upi', 'UPI', 'phone'], ['card', 'Card', 'payments']];

/** Take payment for a table bill: one payment, or split into several (equal shares or any amounts, any methods). */
function Settle({ order, biz, guests, received = 0, onDone, onQr, onClose }) {
  const cur = biz.currency;
  const total = order.totalCents - received; // UPI already received by QR is part of the bill's payments
  const [ownUpi, setOwnUpi] = useState(false); // the guests paid to the business's own UPI ID instead of the QR
  const [parts, setParts] = useState(total > 0 ? [{ method: 'cash', amount: fromCents(total), ref: '' }] : []);
  const [tendered, setTendered] = useState('');
  const cents = parts.map(p => toCents(p.amount) || 0);
  const paid = cents.reduce((a, b) => a + b, 0);
  const left = total - paid;
  const cash = parts.reduce((s, p, i) => s + (p.method === 'cash' ? cents[i] : 0), 0);
  const tenderedCents = tendered ? toCents(tendered) : null;
  const change = tenderedCents != null ? tenderedCents - cash : null;
  const firstUpi = parts.findIndex(p => p.method === 'upi');
  const upiParts = parts.filter(p => p.method === 'upi').length;
  // One UPI part (of any split) can be paid by a one-time QR that settles the bill by itself.
  const byQr = biz.upiQr && !ownUpi && upiParts === 1;

  const split = n => {
    const share = Math.floor(total / n);
    setParts(Array.from({ length: n }, (_, i) => ({ method: parts[i]?.method || 'cash', ref: '', amount: fromCents(i === 0 ? total - share * (n - 1) : share) })));
  };
  const set = (i, k, v) => setParts(ps => ps.map((p, j) => (j === i ? { ...p, [k]: v } : p)));
  const [submit, refused, busy] = useSubmit(async () => {
    const body = {
      payments: parts.map((p, i) => ({ method: p.method, amountCents: cents[i], ref: p.ref })),
      cashTenderedCents: cash > 0 && tenderedCents != null ? tenderedCents : undefined,
    };
    if (byQr) {
      const r = await api(`/tables/seatings/${order.id}/upi-qr`, { method: 'POST', body: {
        ...body, upiCents: cents[firstUpi], payments: body.payments.filter((_, i) => i !== firstUpi) } });
      onQr(r.upiQr);
      return;
    }
    onDone(await api(`/tables/seatings/${order.id}/settle`, { method: 'POST', body }));
  });
  const ok = (total === 0 && parts.length === 0) || (left === 0 && cents.every(c => c > 0) && (change == null || change >= 0));

  return (
    <div className="modal" onClick={e => e.target === e.currentTarget && onClose()}>
      <form className="card pay-sheet settle" onSubmit={submit}>
        <div className="row between"><h3>Settle bill #{order.number}</h3><b className="settle-total">{money(total, cur)}</b></div>
        {received > 0 && <p className="small ok-text">{money(received, cur)} already received by UPI QR, from a bill of {money(order.totalCents, cur)}.</p>}
        <div className="row small" style={{ gap: 6 }}>
          <span className="muted">Split equally:</span>
          {[2, 3, 4, ...(guests > 4 ? [guests] : [])].map(n => <button type="button" key={n} className="sm" onClick={() => split(n)}>{n} ways</button>)}
          {parts.length > 1 && <button type="button" className="sm ghost" onClick={() => setParts([{ method: parts[0].method, amount: fromCents(total), ref: '' }])}>One payment</button>}
        </div>
        {parts.map((p, i) => (
          <div key={i} className="part">
            {parts.length > 1 && <span className="small muted">Payment {i + 1}</span>}
            <div className="pay-methods">
              {METHODS.map(([m, l, ic]) => <button aria-pressed={p.method === m} type="button" key={m} className={p.method === m ? 'on' : ''} onClick={() => set(i, 'method', m)}><Icon name={ic} />{l}</button>)}
            </div>
            <div className="row" style={{ gap: 8 }}>
              <label style={{ flex: 1 }}>Amount ({cur})<input type="number" min="0.01" step="0.01" value={p.amount} onChange={e => set(i, 'amount', e.target.value)} /></label>
              {p.method !== 'cash' && !(byQr && i === firstUpi) && <label style={{ flex: 1 }}>Reference (optional)<input maxLength={60} value={p.ref} onChange={e => set(i, 'ref', e.target.value)} /></label>}
              {parts.length > 1 && <button type="button" className="ghost sm" onClick={() => setParts(ps => ps.filter((_, j) => j !== i))} aria-label={`Remove payment ${i + 1}`}><Icon name="close" /></button>}
            </div>
          </div>
        ))}
        <div className="row between">
          <button type="button" className="sm" onClick={() => setParts(ps => [...ps, { method: 'upi', amount: left > 0 ? fromCents(left) : '', ref: '' }])} disabled={parts.length >= 10}>+ Add a payment</button>
          <span className={left === 0 ? 'ok-text' : 'bad-text'}>{left === 0 ? 'Adds up' : left > 0 ? `${money(left, cur)} still to pay` : `${money(-left, cur)} too much`}</span>
        </div>
        {cash > 0 && (
          <label>Cash received (optional, for the change)
            <input type="number" min="0" step="0.01" value={tendered} onChange={e => setTendered(e.target.value)} placeholder={fromCents(cash)} />
            {change != null && <span className={change < 0 ? 'bad-text' : 'small'}>{change < 0 ? 'Less than the cash part' : `Change: ${money(change, cur)}`}</span>}
          </label>
        )}
        {byQr && cents[firstUpi] > 0 && (
          <p className="upi-auto small">The guests scan a one-time QR for {money(cents[firstUpi], cur)}. The bill settles by itself once it is paid.{' '}
            <button type="button" className="link-btn small" onClick={() => setOwnUpi(true)}>Guests paid to our own UPI ID instead</button></p>
        )}
        {!byQr && firstUpi >= 0 && cents[firstUpi] > 0 && <UpiQr upiId={biz.upiId} name={biz.name} amountCents={cents[firstUpi]} currency={cur} />}
        {biz.upiQr && ownUpi && <button type="button" className="link-btn small" onClick={() => setOwnUpi(false)}>Show a QR that settles by itself instead</button>}
        <FormError>{refused}</FormError>
        <div className="pay-actions">
          <button type="button" onClick={onClose}>Back</button>
          <button className="primary" disabled={!ok || busy}>{busy ? 'Saving…' : byQr && cents[firstUpi] > 0 ? `Show UPI QR · ${money(cents[firstUpi], cur)}` : `Paid ${money(total, cur)}`}</button>
        </div>
      </form>
    </div>
  );
}

/** The table's bill (before payment) or receipt (after), for an 80 mm printer. Same dishes are added up. */
export function TableBill({ order: o, payments = [], changeCents, biz }) {
  const cur = biz.currency;
  const lines = new Map();
  for (const t of o.tickets.filter(t => !t.held)) {
    for (const l of t.lines) {
      const k = `${l.name}|${l.options || ''}|${l.unitPriceCents}`;
      const e = lines.get(k) || { name: l.name, options: l.options, unit: l.unitPriceCents, qty: 0 };
      e.qty += l.qty;
      lines.set(k, e);
    }
  }
  const paid = o.paymentStatus === 'paid';
  const when = new Date(o.paidAt || Date.now());
  return (
    <div className="receipt">
      <BillHead biz={{ ...biz, ...(biz.tax || {}) }} taxes={o.taxes} />
      <div className="r-token">{paid ? 'RECEIPT' : 'BILL'} · TABLE {o.tableLabel}</div>
      <div className="r-row"><span>Bill #{o.number}</span><span>{when.toLocaleDateString('en-IN')} {when.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}</span></div>
      {(o.guests || o.waiterName) && <div className="r-row"><span>{o.guests ? `Guests: ${o.guests}` : ''}</span><span>{o.waiterName ? `Served by ${o.waiterName}` : ''}</span></div>}
      <div className="r-rule" />
      {[...lines.values()].map(l => (
        <div key={`${l.name}|${l.options}|${l.unit}`}>
          <div className="r-row"><span>{l.qty} × {l.name}</span><span>{money(l.qty * l.unit, cur)}</span></div>
          {l.options && <div className="r-opt">{l.options}</div>}
        </div>
      ))}
      <div className="r-rule" />
      <BillRows b={o} labels={{ total: 'TOTAL' }}
        row={(l, c, k) => <div className={`r-row ${k === 'k-total' ? 'r-total' : ''}`}><span>{l}</span><span>{money(c, cur)}</span></div>} />
      {paid && payments.map((p, i) => (
        <div className="r-row" key={i}><span>Paid by {p.method.toUpperCase()}{p.ref ? ` (${p.ref})` : ''}</span><span>{money(p.amountCents, cur)}</span></div>
      ))}
      {paid && o.cashTenderedCents != null && (
        <>
          <div className="r-row"><span>Cash received</span><span>{money(o.cashTenderedCents, cur)}</span></div>
          <div className="r-row"><span>Change</span><span>{money(changeCents ?? 0, cur)}</span></div>
        </>
      )}
      <div className="r-rule" />
      <div className="r-center">{paid ? 'Thank you! Please visit again.' : 'Please pay at the table or the counter.'}</div>
    </div>
  );
}
