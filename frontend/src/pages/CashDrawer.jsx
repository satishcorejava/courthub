import { useEffect, useState } from 'react';
import { useApp } from '../app-context.jsx';
import { useAction, useData } from '../hooks.js';
import { api, money } from '../lib.js';
import { PrintArea, ReportBody } from './Counter.jsx';
import Icon from '../components/Icon.jsx';
import { FormError, Wait } from '../ui.jsx';
import TableWrap from '../components/TableWrap.jsx';

const toCents = v => Math.round(parseFloat(String(v).replace(/,/g, '')) * 100);
const when = iso => new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const signed = (c, cur) => (c > 0 ? `+${money(c, cur)}` : c < 0 ? `−${money(-c, cur)}` : money(0, cur));

/** Over, short or exact, in words a cashier reads at a glance. */
export function overShort(diff, cur) {
  if (diff === 0) return { cls: 'ok', text: 'Cash matches exactly' };
  return diff > 0 ? { cls: 'warn', text: `${money(diff, cur)} over` } : { cls: 'bad', text: `${money(-diff, cur)} short` };
}

/** Total of a note-and-coin count, in cents. counts: { "500": "3", ... } */
export const countTotal = counts => Object.entries(counts).reduce((a, [n, c]) => a + Number(n) * (parseInt(c, 10) || 0) * 100, 0);

/** The counter-bar button: shows whether the cash drawer has an open shift, and opens the drawer panel. */
export function DrawerButton({ state, onOpen }) {
  const s = state?.shift;
  return (
    <button className={`cbar-btn ${state && !s ? 'alert' : ''}`} onClick={onOpen} title="Open, count and close the cash drawer">
      <Icon name="cash" />{s ? <>Shift #{s.number}<span className="cbar-long"> open</span></> : <>Open<span className="cbar-long"> drawer</span></>}
    </button>
  );
}

/** Opening, cash in/out and closing the drawer. state: GET /counter/shift; onChanged reloads it. */
export function DrawerPanel({ state, cur, biz, onChanged, onClose }) {
  const { toast } = useApp();
  const s = state.shift;
  const [floatV, setFloatV] = useState(() => (state.lastFloat != null ? String(state.lastFloat / 100) : ''));
  const [move, setMove] = useState(null); // { kind, amount, reason }
  const [closing, setClosing] = useState(false);
  const [counts, setCounts] = useState({});
  const [total, setTotal] = useState('');
  const [note, setNote] = useState('');
  const [closed, setClosed] = useState(null); // the Z-report just made
  const [busy, setBusy] = useState(false);
  const byNotes = state.notes.length > 0;
  const counted = byNotes ? countTotal(counts) : toCents(total);

  useEffect(() => {
    const k = e => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } };
    window.addEventListener('keydown', k, true);
    return () => window.removeEventListener('keydown', k, true);
  }, [onClose]);

  const [refused, setRefused] = useState('');
  const run = fn => async e => {
    e.preventDefault();
    setBusy(true);
    setRefused('');
    try { await fn(); } catch (x) { setRefused(x.message); } finally { setBusy(false); }
  };
  const open = run(async () => {
    await api('/counter/shift/open', { method: 'POST', body: { floatCents: floatV === '' ? 0 : toCents(floatV) } });
    toast('Shift opened');
    await onChanged();
  });
  const saveMove = run(async () => {
    const amountCents = toCents(move.amount);
    if (!(amountCents > 0)) throw new Error('Enter the amount');
    await api('/counter/shift/movements', { method: 'POST', body: { kind: move.kind, amountCents, reason: move.reason } });
    toast(move.kind === 'in' ? 'Cash in recorded' : 'Cash out recorded');
    setMove(null);
    await onChanged();
  });
  const close = run(async () => {
    if (!byNotes && total === '') throw new Error('Enter the cash you counted');
    const whole = Object.fromEntries(Object.entries(counts).map(([n, c]) => [n, parseInt(c, 10) || 0]).filter(([, c]) => c > 0));
    const body = byNotes ? { counts: whole, countedCents: counted, note } : { countedCents: counted, note };
    const r = await api('/counter/shift/close', { method: 'POST', body });
    setClosed(r.shift);
    await onChanged();
  });

  let content;
  if (closed) {
    const os = overShort(closed.differenceCents, cur);
    content = (
      <>
        <h3>Shift #{closed.number} closed</h3>
        <div className={`shift-result ${os.cls}`}>
          <div><span className="small">Should be in the drawer</span><b>{money(closed.expectedCashCents, cur)}</b></div>
          <div><span className="small">Counted</span><b>{money(closed.countedCashCents, cur)}</b></div>
          <div><span className="small">Result</span><b>{os.text}</b></div>
        </div>
        <ZReport shift={closed} cur={cur} biz={biz} compact />
        <div className="row between mt">
          <button className="ghost" onClick={onClose}>Done</button>
          <button className="primary" onClick={() => window.print()}>Print Z-report</button>
        </div>
        <PrintArea top><div className="receipt"><ZReport shift={closed} cur={cur} biz={biz} /></div></PrintArea>
      </>
    );
  } else if (!s) {
    content = (
      <form onSubmit={open}>
        <h3>Open the cash drawer</h3>
        <p className="small muted">Count the cash in the drawer before the first sale. That is the float you start with.</p>
        <label>Cash in the drawer now
          <input type="number" min="0" step="0.01" inputMode="decimal" autoFocus value={floatV} onChange={e => setFloatV(e.target.value)} placeholder="0" />
        </label>
        {state.lastFloat != null && <p className="small muted">The last shift closed with {money(state.lastFloat, cur)}.</p>}
        <FormError>{refused}</FormError>
        <div className="row between mt">
          <button type="button" className="ghost" onClick={onClose}>Not now</button>
          <button className="primary" disabled={busy}>Open shift</button>
        </div>
      </form>
    );
  } else if (closing) {
    content = (
      <form onSubmit={close}>
        <h3>Close shift #{s.number}: count the cash</h3>
        <p className="small muted">{state.blind ? 'Count everything in the drawer. You will see whether it matches after you close.'
          : 'Count everything in the drawer, including the float.'}</p>
        {byNotes ? (
          <div className="denoms">
            {state.notes.map(n => (
              <label key={n} className="denom">
                <span>₹{n}</span><span className="muted">×</span>
                <input type="number" min="0" step="1" inputMode="numeric" value={counts[n] ?? ''} aria-label={`Number of ₹${n}`}
                  onChange={e => setCounts(c => ({ ...c, [n]: e.target.value }))} />
                <span className="num small">{money(n * (parseInt(counts[n], 10) || 0) * 100, cur)}</span>
              </label>
            ))}
          </div>
        ) : (
          <label>Cash counted
            <input type="number" min="0" step="0.01" inputMode="decimal" autoFocus value={total} onChange={e => setTotal(e.target.value)} />
          </label>
        )}
        <div className="count-total"><span>Counted</span><b>{money(counted || 0, cur)}</b></div>
        {!state.blind && s.cash.expectedCents != null && (
          <p className="small">Should be {money(s.cash.expectedCents, cur)} · <b className={overShort(counted - s.cash.expectedCents, cur).cls}>
            {overShort(counted - s.cash.expectedCents, cur).text}</b></p>
        )}
        <label>Note <span className="muted small">(optional, e.g. why it is short)</span>
          <input maxLength={300} value={note} onChange={e => setNote(e.target.value)} />
        </label>
        <FormError>{refused}</FormError>
        <div className="row between mt">
          <button type="button" className="ghost" onClick={() => { setClosing(false); setRefused(''); }}>Back</button>
          <button className="primary" disabled={busy}>Close shift</button>
        </div>
      </form>
    );
  } else {
    const c = s.cash;
    content = (
      <>
        <div className="row between"><h3>Shift #{s.number}</h3><button className="ghost sm" onClick={onClose} aria-label="Close"><Icon name="close" /></button></div>
        <p className="small muted">Opened by {s.openedBy} · {when(s.openedAt)}</p>
        <table className="shift-cash"><tbody>
          <tr><td>Float at opening</td><td className="num">{money(s.openingFloatCents, cur)}</td></tr>
          {c.cashSalesCents != null && <tr><td>Cash sales</td><td className="num">+{money(c.cashSalesCents, cur)}</td></tr>}
          {c.cashRefundsCents > 0 && <tr><td>Cash refunds</td><td className="num">−{money(c.cashRefundsCents, cur)}</td></tr>}
          {c.cashInCents > 0 && <tr><td>Cash in</td><td className="num">+{money(c.cashInCents, cur)}</td></tr>}
          {c.cashOutCents > 0 && <tr><td>Cash out</td><td className="num">−{money(c.cashOutCents, cur)}</td></tr>}
          {c.expectedCents != null && <tr className="strong"><td>Should be in the drawer</td><td className="num">{money(c.expectedCents, cur)}</td></tr>}
        </tbody></table>
        {c.movements.length > 0 && (
          <ul className="moves">
            {c.movements.map(m => (
              <li key={m.id}><span className={`pill ${m.kind === 'in' ? 'ok' : 'warn'}`}>{m.kind === 'in' ? 'In' : 'Out'}</span>
                <span className="grow">{m.reason} <span className="muted small">· {m.byName} · {when(m.createdAt)}</span></span>
                <b className="num">{m.kind === 'in' ? '+' : '−'}{money(m.amountCents, cur)}</b></li>
            ))}
          </ul>
        )}
        {s.sales && <p className="small muted">Taken this shift: {money(s.sales.totals.takenCents, cur)} in {s.sales.totals.orders} orders (all methods).</p>}
        {move ? (
          <form className="move-form" onSubmit={saveMove}>
            <b>{move.kind === 'in' ? 'Cash put in' : 'Cash taken out'}</b>
            <label>Amount<input type="number" min="0.01" step="0.01" inputMode="decimal" autoFocus required value={move.amount}
              onChange={e => setMove({ ...move, amount: e.target.value })} /></label>
            <label>Reason<input placeholder={move.kind === 'in' ? 'e.g. change from the bank' : 'e.g. paid the milk supplier'} required maxLength={120}
              value={move.reason} onChange={e => setMove({ ...move, reason: e.target.value })} /></label>
            <FormError>{refused}</FormError>
            <div className="row"><button type="button" className="ghost sm" onClick={() => { setMove(null); setRefused(''); }}>Cancel</button>
              <button className="primary sm" disabled={busy}>Save</button></div>
          </form>
        ) : (
          <div className="row mt">
            <button onClick={() => setMove({ kind: 'in', amount: '', reason: '' })}>+ Cash in</button>
            <button onClick={() => setMove({ kind: 'out', amount: '', reason: '' })}>− Cash out</button>
            <span className="grow" />
            <button className="primary" onClick={() => setClosing(true)}>Close shift…</button>
          </div>
        )}
      </>
    );
  }
  return (
    <div className="modal" onClick={e => e.target === e.currentTarget && onClose()}>
      <div className="card drawer-panel">{content}</div>
    </div>
  );
}

/** A shift's closing (Z) report: the cash count, then the same money summary as the day report, for the shift's hours. */
export function ZReport({ shift: s, cur, biz, compact }) {
  const c = s.summary?.cash || {};
  const os = overShort(s.differenceCents, cur);
  return (
    <div className="report zreport">
      {!compact && <div className="r-center"><b>{biz?.name}</b><br />Z-REPORT · SHIFT #{s.number}</div>}
      <p className="small muted">{when(s.openedAt)} – {when(s.closedAt)} · opened by {s.openedBy}, closed by {s.closedBy}</p>
      <table className="shift-cash"><tbody>
        <tr><td>Float at opening</td><td className="num">{money(c.floatCents ?? s.openingFloatCents, cur)}</td></tr>
        <tr><td>Cash sales</td><td className="num">+{money(c.cashSalesCents || 0, cur)}</td></tr>
        {c.cashRefundsCents > 0 && <tr><td>Cash refunds</td><td className="num">−{money(c.cashRefundsCents, cur)}</td></tr>}
        {c.cashInCents > 0 && <tr><td>Cash in</td><td className="num">+{money(c.cashInCents, cur)}</td></tr>}
        {c.cashOutCents > 0 && <tr><td>Cash out</td><td className="num">−{money(c.cashOutCents, cur)}</td></tr>}
        <tr className="strong"><td>Should be in the drawer</td><td className="num">{money(s.expectedCashCents, cur)}</td></tr>
        <tr><td>Counted</td><td className="num">{money(s.countedCashCents, cur)}</td></tr>
        <tr className="strong"><td>Over / short</td><td className={`num ${os.cls}`}>{signed(s.differenceCents, cur)}</td></tr>
      </tbody></table>
      {s.counts && Object.keys(s.counts).length > 0 && (
        <p className="small muted">Counted: {Object.entries(s.counts).sort((a, b) => b[0] - a[0]).map(([n, k]) => `₹${n} × ${k}`).join(', ')}</p>
      )}
      {s.note && <p className="small">Note: {s.note}</p>}
      {c.movements?.length > 0 && (<>
        <h4>Cash in and out</h4>
        <table><tbody>{c.movements.map(m => (
          <tr key={m.id}><td>{m.kind === 'in' ? 'In' : 'Out'}: {m.reason} <span className="muted small">({m.byName})</span></td>
            <td className="num">{m.kind === 'in' ? '+' : '−'}{money(m.amountCents, cur)}</td></tr>
        ))}</tbody></table>
      </>)}
      {s.summary && <ReportBody r={{ ...s.summary, currency: cur, business: biz?.name, tax: biz?.tax || biz, unpaid: { orders: 0 } }} shift />}
    </div>
  );
}

/** Past shifts for the owner, with over/short, and each shift's Z-report. */
export function ShiftHistory({ cur, biz }) {
  const [d, reload, error] = useData('/counter/shifts?limit=30');
  const [open, setOpen] = useState(null);
  const act = useAction();
  const show = act(async id => setOpen((await api(`/counter/shifts/${id}`)).shift));
  if (!d) return <Wait error={error} retry={reload} />;
  return (
    <div className="card mt">
      <h3>Cash drawer shifts</h3>
      {d.shifts.length === 0 ? <p className="muted small">No shifts yet. Open the drawer under Billing to start one.</p> : (
        <TableWrap><table>
          <thead><tr><th>Shift</th><th>Opened</th><th>Closed</th><th className="num">Taken</th><th className="num">Over / short</th><th><span className="sr-only">Actions</span></th></tr></thead>
          <tbody>{d.shifts.map(s => {
            const os = s.closedAt ? overShort(s.differenceCents, cur) : null;
            return (
              <tr key={s.id}>
                <td>#{s.number}</td>
                <td>{when(s.openedAt)}<div className="small muted">{s.openedBy}</div></td>
                <td>{s.closedAt ? <>{when(s.closedAt)}<div className="small muted">{s.closedBy}</div></> : <span className="pill ok">Open</span>}</td>
                <td className="num">{s.takenCents != null ? money(s.takenCents, cur) : '—'}</td>
                <td className={`num ${os?.cls || ''}`}>{os ? signed(s.differenceCents, cur) : '—'}{s.note && <div className="small muted">{s.note}</div>}</td>
                <td>{s.closedAt && <button className="sm" onClick={() => show(s.id)}>Z-report</button>}</td>
              </tr>
            );
          })}</tbody>
        </table></TableWrap>
      )}
      {open && (
        <div className="modal" onClick={e => e.target === e.currentTarget && setOpen(null)}>
          <div className="card drawer-panel">
            <div className="row between"><h3>Shift #{open.number}</h3><button className="ghost sm" onClick={() => setOpen(null)} aria-label="Close"><Icon name="close" /></button></div>
            <ZReport shift={open} cur={cur} biz={biz} compact />
            <div className="row between mt"><span /><button className="primary" onClick={() => window.print()}>Print Z-report</button></div>
            <PrintArea top><div className="receipt"><ZReport shift={open} cur={cur} biz={biz} /></div></PrintArea>
          </div>
        </div>
      )}
    </div>
  );
}
