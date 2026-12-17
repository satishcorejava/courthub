import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { usePageBrand } from '../app-context.jsx';
import { errorText, translator } from '../i18n.js';
import { api, MENU_LANGS, store } from '../lib.js';

/** "19:30" → "7:30 pm" in the guest's language. */
export const clock = (hhmm, lang = 'en') => {
  const [h, m] = hhmm.split(':').map(Number);
  return new Date(2000, 0, 1, h, m).toLocaleTimeString(lang === 'en' ? 'en-IN' : lang, { hour: 'numeric', minute: '2-digit' });
};

/** A booking's start in the business's own time zone. */
export const whenText = (iso, timeZone, lang = 'en') => new Intl.DateTimeFormat(lang === 'en' ? 'en-IN' : lang, {
  weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone,
}).format(new Date(iso));

const addDays = (ymd, n) => {
  const d = new Date(`${ymd}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

function useLang(biz) {
  const [pick, setPick] = useState(() => store.get('ch.lang', null)
    || (navigator.languages || []).map(l => l.slice(0, 2).toLowerCase()).find(l => MENU_LANGS[l]) || 'en');
  const offered = ['en', ...(biz?.menuLanguages || [])];
  const lang = offered.includes(pick) ? pick : 'en';
  const switcher = offered.length > 1 && (
    <div className="lang-switch" role="group" aria-label="Language">
      {offered.map(l => (
        <button key={l} lang={l} className={`tab sm ${lang === l ? 'on' : ''}`} aria-pressed={lang === l}
          onClick={() => { setPick(l); store.set('ch.lang', l); }}>{MENU_LANGS[l].native}</button>
      ))}
    </div>
  );
  return [lang, translator(lang), switcher];
}

function Head({ biz, t, switcher, sub }) {
  return (
    <div className="bk-head">
      <div className="court-head">{biz.logo && <img src={biz.logo} alt="" />}
        <div><h2 style={{ margin: 0 }}>{biz.name}</h2><p className="tagline">{sub || t('bTitle')}</p></div>
      </div>
      {switcher}
    </div>
  );
}

/** The public booking page: party size, date, a free time, name and mobile. */
export default function BookTable() {
  const { slug } = useParams();
  const nav = useNavigate();
  const [info, setInfo] = useState(null);
  const [error, setError] = useState(null);
  const [party, setParty] = useState(2);
  const [date, setDate] = useState(null);
  const [slots, setSlots] = useState(null);
  const [time, setTime] = useState(null);
  const [form, setForm] = useState({ guestName: '', phone: '', notes: '', notifyChannel: null });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const biz = info?.court;
  usePageBrand(biz && { slug: biz.slug, name: biz.name, logo: biz.logo, color: biz.color, whiteLabel: biz.whiteLabel });
  const [lang, t, switcher] = useLang(biz);

  useEffect(() => {
    api(`/public/book/${encodeURIComponent(slug)}`).then(d => { setInfo(d); setDate(d.today); }).catch(setError);
  }, [slug]);
  useEffect(() => {
    if (!info?.open || !date) return;
    setSlots(null);
    setTime(null);
    api(`/public/book/${encodeURIComponent(slug)}/slots?date=${date}&party=${party}`)
      .then(r => setSlots(r.slots)).catch(e => { setSlots([]); setMsg(errorText(t, e)); });
  }, [info, slug, date, party]); // eslint-disable-line react-hooks/exhaustive-deps

  const days = useMemo(() => (info ? Array.from({ length: Math.min(14, info.daysAhead + 1) }, (_, i) => addDays(info.today, i)) : []), [info]);

  if (error) return <div className="card empty">{errorText(t, error)}</div>;
  if (!info) return <div className="empty">Loading…</div>;
  const channels = info.notifyChannels || [];
  const channel = form.notifyChannel ?? (channels.includes('whatsapp') ? 'whatsapp' : channels[0] || 'none');
  const dayName = d => (d === info.today ? t('bToday') : d === addDays(info.today, 1) ? t('bTomorrow')
    : new Date(`${d}T12:00:00Z`).toLocaleDateString(lang === 'en' ? 'en-IN' : lang, { weekday: 'short', timeZone: 'UTC' }));
  const free = (slots || []).filter(s => s.available);
  const set = k => e => setForm(f => ({ ...f, [k]: e.target.value }));

  const submit = async e => {
    e.preventDefault();
    setBusy(true);
    setMsg('');
    try {
      const r = await api(`/public/book/${encodeURIComponent(slug)}`, { method: 'POST',
        body: { date, time, party, guestName: form.guestName, phone: form.phone, notes: form.notes, notifyChannel: channel } });
      nav(`/r/${r.token}`);
    } catch (err) {
      setMsg(errorText(t, err));
      if (err.code === 'SLOT_TAKEN') {
        setTime(null);
        api(`/public/book/${encodeURIComponent(slug)}/slots?date=${date}&party=${party}`).then(r => setSlots(r.slots)).catch(() => {});
      }
    } finally { setBusy(false); }
  };

  return (
    <div className="book" lang={lang}>
      <Head biz={biz} t={t} switcher={switcher} />
      {!info.open ? <div className="card empty">{t('err_BOOKING_OFF')}</div> : (
        <form className="card bk-form" onSubmit={submit}>
          <fieldset>
            <legend>{t('bGuests')}</legend>
            <div className="stepper big">
              <button type="button" aria-label={`${t('bGuests')} −1`} onClick={() => setParty(p => Math.max(1, p - 1))} disabled={party <= 1}>−</button>
              <output aria-live="polite">{party}</output>
              <button type="button" aria-label={`${t('bGuests')} +1`} onClick={() => setParty(p => Math.min(info.maxParty, p + 1))} disabled={party >= info.maxParty}>+</button>
            </div>
            {party >= info.maxParty && <p className="muted small">{t('bLarger', { n: info.maxParty })}</p>}
          </fieldset>

          <fieldset>
            <legend>{t('bDate')}</legend>
            <div className="bk-days">
              {days.map(d => (
                <button type="button" key={d} className={`bk-day ${date === d ? 'on' : ''}`} aria-pressed={date === d} onClick={() => setDate(d)}>
                  <span>{dayName(d)}</span><b>{Number(d.slice(8))}</b>
                  <span>{new Date(`${d}T12:00:00Z`).toLocaleDateString(lang === 'en' ? 'en-IN' : lang, { month: 'short', timeZone: 'UTC' })}</span>
                </button>
              ))}
            </div>
            {info.daysAhead >= 14 && (
              <input type="date" aria-label={t('bDate')} value={date} min={info.today} max={addDays(info.today, info.daysAhead)}
                onChange={e => e.target.value && setDate(e.target.value)} />
            )}
          </fieldset>

          <fieldset>
            <legend>{t('bTime')}</legend>
            {slots === null ? <p className="muted">…</p> : free.length === 0 ? <p className="muted">{t('bNoTimes')}</p> : (
              <div className="bk-times">
                {slots.map(s => (
                  <button type="button" key={s.time} disabled={!s.available} className={`bk-time ${time === s.time ? 'on' : ''}`}
                    aria-pressed={time === s.time} onClick={() => setTime(s.time)}>{clock(s.time, lang)}</button>
                ))}
              </div>
            )}
          </fieldset>

          {time && (
            <fieldset className="bk-you">
              <label>{t('bName')}<input value={form.guestName} onChange={set('guestName')} required maxLength={60} autoComplete="name" /></label>
              <label>{t('mobile')}<input value={form.phone} onChange={set('phone')} required inputMode="tel" autoComplete="tel" maxLength={24} />
                <span className="muted small">{t('bMobileHint')}</span></label>
              {channels.length > 0 && (
                <div role="radiogroup" aria-label={t('bMessages')} className="bk-notify">
                  <span>{t('bMessages')}</span>
                  {[...channels, 'none'].map(c => (
                    <label key={c} className="radio"><input type="radio" name="notify" checked={channel === c}
                      onChange={() => setForm(f => ({ ...f, notifyChannel: c }))} />
                      {c === 'whatsapp' ? t('notifyWhatsapp') : c === 'sms' ? t('notifySms') : t('bNoMessage')}</label>
                  ))}
                </div>
              )}
              <label>{t('bNotes')}<textarea value={form.notes} onChange={set('notes')} maxLength={200} rows={2} /></label>
            </fieldset>
          )}

          {msg && <div className="banner warn" role="alert"><span>{msg}</span></div>}
          <button className="primary big" disabled={!time || busy}>
            {t('bSubmit')}{time && ` · ${dayName(date)} ${clock(time, lang)} · ${t('bPartyOf', { n: party })}`}</button>
          {info.confirm && <p className="muted small center">{t('bRequestNote')}</p>}
        </form>
      )}
    </div>
  );
}

/** The guest's own booking, from the link in their message or after booking: see it, cancel it. */
export function MyBooking() {
  const { token } = useParams();
  const [d, setD] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const biz = d?.court;
  usePageBrand(biz && { slug: biz.slug, name: biz.name, logo: biz.logo, color: biz.color, whiteLabel: biz.whiteLabel });
  const [lang, t, switcher] = useLang(biz);

  useEffect(() => { api(`/public/reservations/${encodeURIComponent(token)}`).then(setD).catch(setError); }, [token]);

  if (error && !d) return <div className="card empty">{errorText(t, error)}</div>;
  if (!d) return <div className="empty">Loading…</div>;
  const b = d.booking;
  const cancel = async () => {
    if (!window.confirm(t('bCancelSure'))) return;
    setBusy(true);
    try {
      const r = await api(`/public/reservations/${encodeURIComponent(token)}/cancel`, { method: 'POST', body: {} });
      setD(x => ({ ...x, booking: r.booking }));
    } catch (e) { setError(e); } finally { setBusy(false); }
  };

  return (
    <div className="book" lang={lang}>
      <Head biz={biz} t={t} switcher={switcher} sub={t('bNumber', { n: b.number })} />
      <div className={`card bk-ticket st-${b.status}`}>
        <span className={`pill ${b.status === 'booked' ? 'ok' : b.status === 'requested' ? 'warn' : ''}`}>{t(`bst_${b.status}`)}</span>
        <h3>{whenText(b.startsAt, b.timeZone, lang)}</h3>
        <p>{t('bPartyOf', { n: b.party })} · {b.guestName}</p>
        {b.status === 'requested' && <p className="muted">{t('bRequestNote')}</p>}
        {error && <div className="banner warn" role="alert"><span>{errorText(t, error)}</span></div>}
        {b.canCancel && <button className="danger" onClick={cancel} disabled={busy}>{t('bCancel')}</button>}
        {b.canCancel && <p className="muted small">{t('bKeepLink')}</p>}
      </div>
      <p className="center"><Link to={`/book/${b.slug}`}>{t('bAnother')}</Link></p>
    </div>
  );
}
