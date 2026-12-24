import { useCallback, useEffect, useRef, useState } from 'react';
import { useParams } from 'react-router';
import { useLive, usePageBrand } from '../app-context.jsx';
import { useWakeLock } from '../hooks.js';
import { api } from '../lib.js';
import Icon from '../components/Icon.jsx';
import { InstallButton } from '../components/InstallApp.jsx';
import { installed } from '../pwa.js';
import { Wait } from '../ui.jsx';

/** Fewer numbers, bigger numbers: readable from across the hall whatever the queue. */
const size = n => (n <= 4 ? 'xl' : n <= 9 ? 'l' : n <= 20 ? 'm' : 's');

function Clock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => { const t = setInterval(() => setNow(new Date()), 5000); return () => clearInterval(t); }, []);
  return <time className="tv-clock">{now.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })}</time>;
}

/** The pickup board on a TV: the whole screen, live, never dimming. A number that has just become ready flashes. */
export default function Board({ slug: siteSlug }) {
  const slug = useParams().slug || siteSlug;
  const [court, setCourt] = useState(null);
  const [board, setBoard] = useState(null);
  const [error, setError] = useState(null);
  const [fresh, setFresh] = useState([]); // numbers that became ready while we watched
  const [full, setFull] = useState(false);
  const before = useRef(null);
  useWakeLock();

  const load = useCallback(() => api(`/public/courts/${encodeURIComponent(slug)}/board`).then(b => {
    if (before.current) setFresh(b.ready.filter(n => !before.current.includes(n)));
    before.current = b.ready;
    setBoard(b);
  }), [slug]);
  const start = useCallback(() => {
    if (!slug) { setError(new Error('Open the pickup board from your business\'s Settings page.')); return undefined; }
    return Promise.all([api(`/public/courts/${encodeURIComponent(slug)}`).then(r => setCourt(r.court)), load()]).then(() => setError(null), setError);
  }, [slug, load]);
  useEffect(() => { start(); }, [start]);
  const refresh = () => { load().catch(() => {}); };
  useLive(court ? `/api/public/courts/${encodeURIComponent(slug)}/events` : null, { order: refresh, resync: refresh });
  usePageBrand(court && { slug: court.slug, name: court.name, logo: court.logo, color: court.color, whiteLabel: court.whiteLabel });
  useEffect(() => {
    const on = () => setFull(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', on);
    return () => document.removeEventListener('fullscreenchange', on);
  }, []);

  if (!court || !board) return <div className="tv tv-wait"><Wait error={error} retry={slug && start} /></div>;
  const list = (numbers, none, ready) => (numbers.length
    ? <ol className={`tv-nums ${size(numbers.length)}`}>{numbers.map(n => <li key={n} className={ready && fresh.includes(n) ? 'new' : ''}>{n}</li>)}</ol>
    : <p className="tv-none">{none}</p>);
  return (
    <div className="tv">
      <div className="tv-top">
        {court.logo ? <img src={court.logo} alt="" /> : <span className="logo-mark" aria-hidden="true">{court.name[0]}</span>}
        <h1>{court.name}</h1>
        {!full && !installed() && document.fullscreenEnabled && (
          <button className="tv-full" onClick={() => document.documentElement.requestFullscreen().catch(() => {})}><Icon name="expand" />Full screen</button>)}
        <InstallButton className="tv-full" />
        <Clock />
      </div>
      <div className="tv-cols">
        <section className="tv-prep"><h2>Preparing</h2>{list(board.preparing, 'No orders right now')}</section>
        <section className="tv-ready" aria-live="polite"><h2>Ready to collect</h2>{list(board.ready, 'Ready orders show here', true)}</section>
      </div>
      {!court.whiteLabel && <p className="tv-foot">Powered by CourtHub</p>}
    </div>
  );
}
