import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router';
import { useApp } from '../app-context.jsx';
import { useAction, useData } from '../hooks.js';
import { api } from '../lib.js';
import { PickTable } from './Floor.jsx';
import { ask, FormError, Wait } from '../ui.jsx';

export const STATUS = {
  requested: ['To confirm', 'warn'], booked: ['Booked', 'ok'], seated: ['Arrived', 'info'],
  cancelled: ['Cancelled', ''], no_show: ['No-show', 'bad'],
};

/** Date and time of an instant in the business's time zone: { date: '2026-12-16', time: '19:30' }. */
export function localParts(iso, timeZone) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(iso)).map(x => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}
export const hm = (iso, timeZone) => new Intl.DateTimeFormat('en-IN', { timeZone, hour: 'numeric', minute: '2-digit' }).format(new Date(iso));
const addDays = (ymd, n) => {
  const d = new Date(`${ymd}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const dayTitle = (ymd, today) => (ymd === today ? 'Today' : ymd === addDays(today, 1) ? 'Tomorrow' : ymd === addDays(today, -1) ? 'Yesterday'
  : new Date(`${ymd}T12:00:00Z`).toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }));

/** Bookings: the day's list or a timeline by table, online requests to confirm, taking and changing bookings, arrivals. */
export default function Reservations() {
  const { toast } = useApp();
  const act = useAction();
  const nav = useNavigate();
  const [date, setDate] = useState('');
  const [d, reload, err] = useData(`/reservations${date ? `?date=${date}` : ''}`);
  const [view, setView] = useState(() => { try { return localStorage.getItem('ch.bkview') || 'list'; } catch { return 'list'; } });
  const [editing, setEditing] = useState(null); // {} for new, a booking to change
  const [seating, setSeating] = useState(null); // booking that needs a table chosen
  const [showDone, setShowDone] = useState(false);

  useEffect(() => {
    const i = setInterval(() => { if (!document.hidden) reload(); }, 20000);
    return () => clearInterval(i);
  }, [reload]);
  useEffect(() => { try { localStorage.setItem('ch.bkview', view); } catch { /* fine */ } }, [view]);

  if (!d) return <Wait error={err} retry={reload} />;
  const tz = d.timeZone;
  const day = d.date;
  const active = d.reservations.filter(r => ['requested', 'booked'].includes(r.status));
  const shown = showDone ? d.reservations : d.reservations.filter(r => r.status !== 'cancelled');
  const covers = active.reduce((n, r) => n + r.party, 0) + d.reservations.filter(r => r.status === 'seated').reduce((n, r) => n + r.party, 0);

  const change = act(async (r, body, msg) => {
    await api(`/reservations/${r.id}`, { method: 'PATCH', body });
    toast(msg);
    reload();
  });
  const seat = act(async (r, tableId) => {
    const res = await api(`/reservations/${r.id}/seat`, { method: 'POST', body: tableId ? { tableId } : {} });
    setSeating(null);
    toast(`${r.guestName} seated. Their table's bill is open on the Floor.`);
    reload();
    return res;
  });
  const arrived = r => (r.tableId ? seat(r) : setSeating(r));

  return (
    <div className="bookings">
      <div className="bk-bar">
        <h1>Bookings</h1>
        <div className="row">
          <button className="icon-btn" aria-label="Previous day" onClick={() => setDate(addDays(day, -1))}>‹</button>
          <button aria-pressed={day === d.today} className={day === d.today ? 'on' : ''} onClick={() => setDate(d.today)}>Today</button>
          <button className="icon-btn" aria-label="Next day" onClick={() => setDate(addDays(day, 1))}>›</button>
          <input type="date" aria-label="Day" value={day} onChange={e => e.target.value && setDate(e.target.value)} />
        </div>
        <div className="seg" role="group" aria-label="View">
          <button aria-pressed={view === 'list'} className={view === 'list' ? 'on' : ''} onClick={() => setView('list')}>List</button>
          <button aria-pressed={view === 'tables'} className={view === 'tables' ? 'on' : ''} onClick={() => setView('tables')}>By table</button>
        </div>
        <button className="primary" onClick={() => setEditing({})}>+ New booking</button>
      </div>

      {d.requests.length > 0 && (
        <div className="card bk-requests" aria-live="polite">
          <h4>Online requests to confirm ({d.requests.length})</h4>
          {d.requests.map(r => (
            <div key={r.id} className="bk-req">
              <div><b>{dayTitle(localParts(r.startsAt, tz).date, d.today)}, {hm(r.startsAt, tz)}</b> · {r.guestName} · {r.party} guests
                {r.tableLabel && <> · {r.tableLabel}</>}{r.notes && <div className="small muted">“{r.notes}”</div>}</div>
              <div className="row">
                <button className="primary" onClick={() => change(r, { status: 'booked' }, `Confirmed ${r.guestName}'s booking`)}>Confirm</button>
                <button onClick={() => setEditing(r)}>Change…</button>
                <button className="danger" onClick={async () => await ask(`Decline ${r.guestName}'s request? They will be told it is cancelled.`, 'Decline')
                  && change(r, { status: 'cancelled' }, 'Request declined')}>Decline</button>
              </div>
            </div>
          ))}
        </div>
      )}

      <div className="bk-sum">
        <h4>{dayTitle(day, d.today)}</h4>
        <span className="muted">{active.length} upcoming · {covers} guests expected</span>
        <label className="small"><input type="checkbox" checked={showDone} onChange={e => setShowDone(e.target.checked)} /> Show cancelled</label>
      </div>

      {view === 'list' ? (
        shown.length === 0 ? <div className="card empty">No bookings {day === d.today ? 'today' : 'this day'}.</div> : (
          <div className="bk-list">
            {shown.map(r => (
              <div key={r.id} className={`card bk-row st-${r.status}`}>
                <div className="bk-time"><b>{hm(r.startsAt, tz)}</b><span className="small muted">to {hm(r.endsAt, tz)}</span></div>
                <div className="bk-who">
                  <div><b>{r.guestName}</b> <span className="muted">· {r.party} guests · R{r.number}</span>{r.source === 'online' && <span className="pill sm">online</span>}</div>
                  <div className="small muted">{r.phone || 'no phone'}{r.notifyChannel !== 'none' && ` · ${r.notifyChannel === 'whatsapp' ? 'WhatsApp' : 'SMS'} updates`}</div>
                  {r.notes && <div className="small">“{r.notes}”</div>}
                </div>
                <div className="bk-table">{r.tableLabel ? <b>{r.tableLabel}</b> : <span className="muted small">no table yet</span>}</div>
                <div className="bk-state" data-table={r.tableLabel || ''}>
                  <span className={`pill ${STATUS[r.status][1]}`}>{STATUS[r.status][0]}</span>
                  {r.late && <span className="pill bad">late</span>}
                </div>
                <div className="row bk-acts">
                  {['requested', 'booked'].includes(r.status) && <>
                    <button className="primary" onClick={() => arrived(r)}>Arrived</button>
                    <button onClick={() => setEditing(r)}>Change</button>
                    {r.status === 'requested' && <button onClick={() => change(r, { status: 'booked' }, 'Confirmed')}>Confirm</button>}
                    <button onClick={async () => await ask(`Mark ${r.guestName} as a no-show? Their table is freed for others.`, 'No-show') && change(r, { status: 'no_show' }, `${r.guestName} marked no-show`)}>No-show</button>
                    <button className="danger" onClick={async () => await ask(`Cancel ${r.guestName}'s booking?`, 'Cancel booking', { cancel: 'Keep it' }) && change(r, { status: 'cancelled' }, 'Booking cancelled')}>Cancel</button>
                  </>}
                  {['cancelled', 'no_show'].includes(r.status) && <button onClick={() => change(r, { status: 'booked' }, 'Booking restored')}>Restore</button>}
                  {r.status === 'seated' && <button onClick={() => nav('/staff/floor')}>Open on Floor</button>}
                </div>
              </div>
            ))}
          </div>
        )
      ) : <Timeline d={d} rows={shown} onOpen={r => setEditing(r)} onNew={(table, time) => setEditing({ tableId: table.id, time })} />}

      {editing && <BookingForm d={d} booking={editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); reload(); }} />}
      {seating && (
        <PickTable title={`Seat ${seating.guestName} (${seating.party} guests)`} note="Choose the table they are sitting at. Its bill opens on the Floor."
          tables={d.tables.filter(t => t.seats >= seating.party)} empty="No table seats this many guests."
          onPick={t => seat(seating, t.id)} onClose={() => setSeating(null)} />
      )}
    </div>
  );
}

/** Tables down the side, hours across: who has which table when. Click a gap to book it. */
function Timeline({ d, rows, onOpen, onNew }) {
  const tz = d.timeZone;
  const mins = iso => { const { time } = localParts(iso, tz); const [h, m] = time.split(':').map(Number); return h * 60 + m; };
  const placed = rows.filter(r => r.tableId && r.status !== 'cancelled');
  const from = Math.min(11 * 60, ...placed.map(r => Math.floor(mins(r.startsAt) / 60) * 60));
  const to = Math.max(23 * 60, ...placed.map(r => Math.min(24 * 60, mins(r.startsAt) + r.minutes)));
  const span = to - from;
  const hours = Array.from({ length: span / 60 }, (_, i) => from / 60 + i);
  const pct = m => `${((m - from) / span) * 100}%`;
  const nowM = d.date === d.today ? mins(new Date().toISOString()) : null;
  const unplaced = rows.filter(r => !r.tableId && ['requested', 'booked'].includes(r.status));

  return (
    <div className="card tl">
      <div className="tl-row tl-head"><div className="tl-name" />
        <div className="tl-track">{hours.map(h => <span key={h} style={{ left: pct(h * 60) }}>{h % 12 || 12}{h < 12 ? 'am' : 'pm'}</span>)}</div></div>
      {d.tables.map(t => (
        <div key={t.id} className="tl-row">
          <div className="tl-name"><b>{t.label}</b><span className="small muted">{t.seats} seats</span></div>
          <div className="tl-track" onClick={e => {
            if (e.target !== e.currentTarget) return;
            const box = e.currentTarget.getBoundingClientRect();
            const m = Math.round((from + ((e.clientX - box.left) / box.width) * span) / 30) * 30;
            onNew(t, `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`);
          }} title="Click an empty spot to book this table">
            {hours.map(h => <i key={h} style={{ left: pct(h * 60) }} />)}
            {nowM !== null && nowM >= from && nowM <= to && <b className="tl-now" style={{ left: pct(nowM) }} />}
            {placed.filter(r => r.tableId === t.id).map(r => {
              const s = mins(r.startsAt);
              return (
                <button key={r.id} className={`tl-bar st-${r.status}`} style={{ left: pct(s), width: `${(r.minutes / span) * 100}%` }}
                  onClick={() => onOpen(r)} title={`${hm(r.startsAt, tz)}–${hm(r.endsAt, tz)} ${r.guestName}, ${r.party} guests (${STATUS[r.status][0]})`}>
                  {r.guestName} · {r.party}
                </button>
              );
            })}
          </div>
        </div>
      ))}
      {unplaced.length > 0 && (
        <p className="small mt">No table yet: {unplaced.map(r => (
          <button key={r.id} className="link-btn" onClick={() => onOpen(r)}>{hm(r.startsAt, tz)} {r.guestName} ({r.party})</button>
        )).reduce((a, b) => [a, ', ', b])}</p>
      )}
    </div>
  );
}

/** Take a booking, or change one. */
function BookingForm({ d, booking, onClose, onSaved }) {
  const { toast } = useApp();
  const tz = d.timeZone;
  const isNew = !booking.id;
  const at = booking.startsAt ? localParts(booking.startsAt, tz) : { date: d.date, time: booking.time || '19:30' };
  const [f, setF] = useState({
    guestName: booking.guestName || '', phone: booking.phone || '', party: booking.party || 2, date: at.date, time: at.time,
    minutes: booking.minutes || d.defaults.minutes, tableId: booking.tableId || '', notes: booking.notes || '',
    notifyChannel: booking.notifyChannel || (d.notifyChannels.includes('whatsapp') ? 'whatsapp' : d.notifyChannels[0] || 'none'),
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const set = k => e => setF(x => ({ ...x, [k]: e.target.value }));
  const fits = useMemo(() => d.tables.filter(t => t.seats >= f.party), [d.tables, f.party]);
  useEffect(() => {
    const onKey = e => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const save = async e => {
    e.preventDefault();
    setBusy(true);
    setError('');
    const body = { guestName: f.guestName, phone: f.phone, party: Number(f.party), startsAt: `${f.date}T${f.time}`, minutes: Number(f.minutes),
      tableId: f.tableId || null, notes: f.notes, notifyChannel: f.phone ? f.notifyChannel : 'none' };
    try {
      await api(isNew ? '/reservations' : `/reservations/${booking.id}`, { method: isNew ? 'POST' : 'PATCH', body });
      toast(isNew ? `Booked ${f.guestName} for ${f.time}` : 'Booking changed');
      onSaved();
    } catch (err) { setError(err.message); } finally { setBusy(false); }
  };

  return (
    <div className="modal" onClick={e => e.target === e.currentTarget && onClose()}>
      <form className="card form bk-edit" onSubmit={save}>
        <h3>{isNew ? 'New booking' : `Booking R${booking.number}`}</h3>
        {!isNew && booking.source === 'online' && <p className="small muted">Booked online{booking.status === 'requested' ? ', waiting for you to confirm' : ''}.</p>}
        <div className="grid2">
          <label>Guest name<input value={f.guestName} onChange={set('guestName')} required maxLength={60} autoFocus={isNew} /></label>
          <label>Mobile<input value={f.phone} onChange={set('phone')} inputMode="tel" maxLength={24} placeholder="optional" /></label>
          <label>Date<input type="date" value={f.date} onChange={set('date')} required /></label>
          <label>Time<input type="time" value={f.time} onChange={set('time')} step="300" required /></label>
          <label>Guests<input type="number" min="1" max="50" value={f.party} onChange={set('party')} required /></label>
          <label>Table time
            <select value={f.minutes} onChange={set('minutes')}>
              {[...new Set([45, 60, 90, 120, 150, 180, Number(f.minutes)])].sort((a, b) => a - b).map(m => <option key={m} value={m}>{m < 60 ? `${m} min` : `${m / 60} h`.replace('.5 h', ' h 30')}</option>)}
            </select></label>
        </div>
        <label>Table
          <select value={f.tableId} onChange={set('tableId')}>
            <option value="">Decide when they arrive</option>
            {fits.map(t => <option key={t.id} value={t.id}>{t.label} · {t.seats} seats{t.area ? ` · ${t.area}` : ''}</option>)}
            {f.tableId && !fits.some(t => t.id === f.tableId) && <option value={f.tableId}>{d.tables.find(t => t.id === f.tableId)?.label} (too small)</option>}
          </select></label>
        <label>Notes<input value={f.notes} onChange={set('notes')} maxLength={200} placeholder="Birthday, high chair, window seat…" /></label>
        {d.notifyChannels.length > 0 && f.phone && (
          <label>Send the guest
            <select value={f.notifyChannel} onChange={set('notifyChannel')}>
              {d.notifyChannels.map(c => <option key={c} value={c}>{c === 'whatsapp' ? 'WhatsApp' : 'SMS'} confirmation and reminder</option>)}
              <option value="none">No messages</option>
            </select></label>
        )}
        <FormError>{error}</FormError>
        <div className="row"><button className="primary" disabled={busy}>{isNew ? 'Book' : 'Save'}</button><button type="button" onClick={onClose}>Close</button></div>
      </form>
    </div>
  );
}
