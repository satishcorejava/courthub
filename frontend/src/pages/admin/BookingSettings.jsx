import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { useApp } from '../../app-context.jsx';
import { useData } from '../../hooks.js';
import { api } from '../../lib.js';
import { FormError, Wait } from '../../ui.jsx';

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const ZONES = ['Asia/Kolkata', 'Asia/Dubai', 'Asia/Singapore', 'Asia/Kathmandu', 'Asia/Dhaka', 'Asia/Colombo', 'Europe/London', 'America/New_York'];

/** Owner: online booking page, opening hours for bookings, table time, and messages to guests. */
export default function BookingSettings() {
  const { toast } = useApp();
  const [d, reload, loadError] = useData('/reservations/settings');
  const [f, setF] = useState(null);
  const [hours, setHours] = useState(null); // weekday → "12:00-15:00, 19:00-23:00"
  const [qr, setQr] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const link = d ? `${window.location.origin}/book/${d.slug}` : '';

  useEffect(() => {
    if (!d) return;
    setF(x => x || d.settings); // later refreshes must not undo what is being typed
    setHours(h => h || Object.fromEntries(DAYS.map((_, i) => [String(i + 1), (d.settings.bookingHours[String(i + 1)] || []).join(', ')])));
  }, [d]);
  useEffect(() => { if (link) QRCode.toDataURL(link, { margin: 1, width: 240 }).then(setQr).catch(() => {}); }, [link]);

  if (!f || !hours) return <div className="card mt"><Wait error={loadError} retry={reload} label="Loading booking settings…" /></div>;
  const save = async body => {
    setBusy(true);
    setError('');
    try {
      await api('/reservations/settings', { method: 'PATCH', body });
      setF(x => ({ ...x, ...('bookingOnline' in body ? { bookingOnline: body.bookingOnline } : {}) }));
      toast('Booking settings saved');
      reload();
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  };
  const num = k => e => setF(x => ({ ...x, [k]: Number(e.target.value) }));
  const saveAll = e => {
    e.preventDefault();
    const bookingHours = Object.fromEntries(Object.entries(hours).map(([k, v]) => [k, v.split(',').map(x => x.replace(/\s+/g, '')).filter(Boolean)]));
    save({ bookingConfirm: f.bookingConfirm, bookingSlotMinutes: f.bookingSlotMinutes, bookingMinutes: f.bookingMinutes, bookingMaxParty: f.bookingMaxParty,
      bookingDaysAhead: f.bookingDaysAhead, bookingNoticeMinutes: f.bookingNoticeMinutes, bookingReminderMinutes: f.bookingReminderMinutes,
      timeZone: f.timeZone, bookingHours });
  };

  return (
    <form className="card mt form" onSubmit={saveAll}>
      <div className="row between"><h3>Table bookings</h3>
        <label className="check"><input type="checkbox" checked={f.bookingOnline} disabled={busy}
          onChange={e => save({ bookingOnline: e.target.checked })} />Guests can book online</label></div>
      <p className="small muted">Staff take bookings on the Bookings tab. With online booking on, guests pick a date, time and party size on your
        booking page, and get the smallest free table that fits for the table time below.</p>
      {f.bookingOnline && (
        <div className="bk-share">
          {qr && <img src={qr} alt="QR code for the booking page" width="120" height="120" />}
          <div>
            <b>Your booking page</b>
            <div className="row"><a href={link} target="_blank" rel="noreferrer">{link}</a>
              <button type="button" onClick={() => navigator.clipboard?.writeText(link).then(() => toast('Link copied'))}>Copy link</button></div>
            <p className="small muted">Share it on WhatsApp, Instagram and Google, or print the QR code for the front door.</p>
          </div>
        </div>
      )}
      <label className="check"><input type="checkbox" checked={f.bookingConfirm} onChange={e => setF(x => ({ ...x, bookingConfirm: e.target.checked }))} />
        Online bookings wait for staff to confirm them (otherwise they are confirmed straight away)</label>

      <h4>Hours you take bookings</h4>
      <p className="small muted">Times like <code>12:00-15:00, 19:00-23:00</code>. Leave a day empty when you are closed. Each booking must end by closing time.</p>
      <div className="bk-hours">
        {DAYS.map((day, i) => (
          <label key={day}>{day}<input value={hours[String(i + 1)]} placeholder="closed"
            onChange={e => setHours(h => ({ ...h, [String(i + 1)]: e.target.value }))} /></label>
        ))}
      </div>

      <div className="grid2">
        <label>Table time per booking
          <select value={f.bookingMinutes} onChange={num('bookingMinutes')}>
            {[45, 60, 75, 90, 105, 120, 150, 180].map(m => <option key={m} value={m}>{m} minutes</option>)}</select></label>
        <label>Booking times every
          <select value={f.bookingSlotMinutes} onChange={num('bookingSlotMinutes')}>
            {[15, 30, 60].map(m => <option key={m} value={m}>{m} minutes</option>)}</select></label>
        <label>Largest party online<input type="number" min="1" max="50" value={f.bookingMaxParty} onChange={num('bookingMaxParty')} /></label>
        <label>Book up to (days ahead)<input type="number" min="1" max="180" value={f.bookingDaysAhead} onChange={num('bookingDaysAhead')} /></label>
        <label>Least notice
          <select value={f.bookingNoticeMinutes} onChange={num('bookingNoticeMinutes')}>
            {[0, 30, 60, 120, 240, 1440].map(m => <option key={m} value={m}>{m === 0 ? 'None' : m < 60 ? `${m} minutes` : m === 1440 ? '1 day' : `${m / 60} hours`}</option>)}</select></label>
        <label>Reminder message
          <select value={f.bookingReminderMinutes} onChange={num('bookingReminderMinutes')}>
            {[0, 60, 120, 180, 1440].map(m => <option key={m} value={m}>{m === 0 ? 'Don’t send' : m === 1440 ? '1 day before' : `${m / 60} hour${m > 60 ? 's' : ''} before`}</option>)}</select></label>
        <label>Time zone
          <select value={f.timeZone} onChange={e => setF(x => ({ ...x, timeZone: e.target.value }))}>
            {[...new Set([f.timeZone, ...ZONES])].map(z => <option key={z}>{z}</option>)}</select></label>
      </div>
      <p className="small muted">
        {d.notifyChannels.length
          ? `Guests who give a mobile number can get ${d.notifyChannels.map(c => (c === 'whatsapp' ? 'WhatsApp' : 'SMS')).join(' or ')} messages when they book, when you confirm or cancel, and a reminder before their time. Sent messages are listed under SMS & WhatsApp.`
          : 'Booking messages by SMS or WhatsApp need a plan with alerts, switched on under SMS & WhatsApp.'}
      </p>
      <FormError>{error}</FormError>
      <div className="row"><button className="primary" disabled={busy}>Save booking settings</button></div>
    </form>
  );
}
