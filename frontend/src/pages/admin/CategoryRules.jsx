import { useState } from 'react';
import { resizePhoto } from '../../lib.js';
import Icon from '../../components/Icon.jsx';
import { CATEGORY_CHANNELS, hoursText } from '../../menuGroups.js';

const DAYS = [[1, 'Mon'], [2, 'Tue'], [3, 'Wed'], [4, 'Thu'], [5, 'Fri'], [6, 'Sat'], [7, 'Sun']];
const SWATCHES = [['#ea580c', 'Orange'], ['#dc2626', 'Red'], ['#db2777', 'Pink'], ['#7c3aed', 'Purple'], ['#2563eb', 'Blue'], ['#0f766e', 'Teal'], ['#16a34a', 'Green'], ['#a16207', 'Mustard']];
const ALL_DAYS = [1, 2, 3, 4, 5, 6, 7];

/**
 * A category's "when and where": the places it is offered, its serving hours (in the business's time zone),
 * and the photo or colour of its kiosk and menu tile. `send(path, method, body, toast)` saves and refreshes.
 */
export default function CategoryRules({ cat, timeZone, send, act }) {
  const channels = cat.channels || CATEGORY_CHANNELS.map(c => c[0]);
  const [draft, setDraft] = useState(null); // hours being edited
  const h = draft || cat.hours;
  const timed = !!h;
  const id = `cr-${cat.id}`;

  const toggleChannel = (ch, on) => {
    const next = CATEGORY_CHANNELS.map(c => c[0]).filter(c => (c === ch ? on : channels.includes(c)));
    send(`/admin/categories/${cat.id}`, 'PATCH', { channels: next }, on ? 'Shown there now' : 'Hidden there now');
  };
  const saveHours = async () => {
    if (await send(`/admin/categories/${cat.id}`, 'PATCH', { hours: draft }, draft ? `Served ${hoursText(draft)}` : 'Served all day')) setDraft(null);
  };
  const allDay = () => {
    setDraft(null);
    if (cat.hours) send(`/admin/categories/${cat.id}`, 'PATCH', { hours: null }, 'Served all day');
  };
  const edit = fn => setDraft(fn(structuredClone(h || { days: ALL_DAYS, times: [{ from: '07:00', to: '11:00' }] })));
  const setPhoto = act(async file => {
    if (!file) return;
    await send(`/admin/categories/${cat.id}/image`, 'PUT', { image: await resizePhoto(file) }, 'Photo saved');
  });

  return (
    <div className="cr-panel">
      <fieldset className="cr-block">
        <legend>Where it shows</legend>
        <div className="cr-checks">
          {CATEGORY_CHANNELS.map(([ch, label]) => (
            <label key={ch} className="check">
              <input type="checkbox" checked={channels.includes(ch)} disabled={channels.length === 1 && channels.includes(ch)}
                onChange={e => toggleChannel(ch, e.target.checked)} /> {label}
            </label>
          ))}
        </div>
      </fieldset>

      <fieldset className="cr-block">
        <legend>When it is served</legend>
        <div className="seg two-tabs cr-mode" role="group" aria-label="Serving hours">
          <button type="button" aria-pressed={!timed} className={!timed ? 'on' : ''}
            onClick={allDay}>All day</button>
          <button type="button" aria-pressed={timed} className={timed ? 'on' : ''} onClick={() => !timed && edit(x => x)}>Set hours</button>
        </div>
        {timed && (
          <>
            <div className="cr-days" role="group" aria-label="Days">
              {DAYS.map(([n, label]) => (
                <button type="button" key={n} aria-pressed={h.days.includes(n)} className={`tab sm ${h.days.includes(n) ? 'on' : ''}`}
                  onClick={() => edit(x => ({ ...x, days: x.days.includes(n) ? x.days.filter(d => d !== n) : [...x.days, n].sort() }))}>{label}</button>
              ))}
              <button type="button" className="ghost sm" onClick={() => edit(x => ({ ...x, days: [1, 2, 3, 4, 5] }))}>Weekdays</button>
              <button type="button" className="ghost sm" onClick={() => edit(x => ({ ...x, days: ALL_DAYS }))}>Every day</button>
            </div>
            {h.times.map((w, n) => (
              <div className="cr-time" key={n}>
                <label>From <input type="time" value={w.from} required onChange={e => edit(x => { x.times[n].from = e.target.value; return x; })} /></label>
                <label>to <input type="time" value={w.to} required onChange={e => edit(x => { x.times[n].to = e.target.value; return x; })} /></label>
                {h.times.length > 1 && (
                  <button type="button" className="ghost sm" aria-label={`Remove time ${n + 1}`} onClick={() => edit(x => ({ ...x, times: x.times.filter((_, i) => i !== n) }))}><Icon name="close" /></button>
                )}
              </div>
            ))}
            <div className="row">
              {h.times.length < 3 && (
                <button type="button" className="ghost sm" onClick={() => edit(x => ({ ...x, times: [...x.times, { from: '19:00', to: '23:00' }] }))}>+ Another time</button>
              )}
              {draft && <button type="button" className="primary sm" onClick={saveHours} disabled={!draft.days.length}>Save hours</button>}
              {draft && <button type="button" className="sm" onClick={() => setDraft(null)}>Cancel</button>}
            </div>
            <p className="small muted" id={`${id}-tz`}>
              {draft ? 'Not saved yet. ' : `${hoursText(h)}. `}
              Times are {timeZone}. Outside these hours guests don't see it; the counter and Floor show it greyed and can still sell it.
            </p>
          </>
        )}
      </fieldset>

      <fieldset className="cr-block">
        <legend>Tile</legend>
        <div className="cr-look">
          <label className="thumb cr-thumb" style={cat.color ? { background: cat.color } : undefined} title={cat.imageUrl ? 'Change photo' : 'Add a photo'}>
            {cat.imageUrl ? <img src={cat.imageUrl} alt="" /> : <span aria-hidden="true">{cat.emoji || '🍽️'}</span>}
            <input type="file" accept="image/jpeg,image/png,image/webp" className="sr-only" aria-label={`Photo for ${cat.name}`}
              onChange={e => { setPhoto(e.target.files[0]); e.target.value = ''; }} />
          </label>
          <div className="grid" style={{ gap: 8 }}>
            <div className="cr-swatches" role="group" aria-label="Tile colour">
              <button type="button" aria-pressed={!cat.color} className={`sw none ${!cat.color ? 'on' : ''}`} aria-label="No colour"
                onClick={() => send(`/admin/categories/${cat.id}`, 'PATCH', { color: '' })} />
              {SWATCHES.map(([c, name]) => (
                <button type="button" key={c} aria-pressed={cat.color === c} className={`sw ${cat.color === c ? 'on' : ''}`}
                  style={{ background: c }} aria-label={name} title={name} onClick={() => send(`/admin/categories/${cat.id}`, 'PATCH', { color: c })} />
              ))}
            </div>
            <div className="row">
              <span className="small muted">Shown on the kiosk and as section banners.</span>
              {cat.imageUrl && <button type="button" className="ghost sm" onClick={() => send(`/admin/categories/${cat.id}/image`, 'DELETE', undefined, 'Photo removed')}>Remove photo</button>}
            </div>
          </div>
        </div>
      </fieldset>
    </div>
  );
}
