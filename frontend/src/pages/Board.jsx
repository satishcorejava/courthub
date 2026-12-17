import { useCallback, useEffect, useState } from 'react';
import { useParams } from 'react-router';
import { useLive, usePageBrand } from '../app-context.jsx';
import { api } from '../lib.js';

/** Pickup board for a TV near the counter. Updates live. */
export default function Board({ slug: siteSlug }) {
  const slug = useParams().slug || siteSlug;
  const [court, setCourt] = useState(null);
  const [board, setBoard] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    api(`/public/courts/${encodeURIComponent(slug)}`).then(r => setCourt(r.court)).catch(e => setError(e.message));
  }, [slug]);
  const load = useCallback(() => api(`/public/courts/${encodeURIComponent(slug)}/board`).then(setBoard).catch(() => {}), [slug]);
  useEffect(() => { load(); }, [load]);
  useLive(court ? `/api/public/courts/${encodeURIComponent(slug)}/events` : null, { order: load });
  usePageBrand(court && { slug: court.slug, name: court.name, logo: court.logo, color: court.color, whiteLabel: court.whiteLabel });

  if (error) return <div className="card empty"><h2>{error}</h2></div>;
  if (!court || !board) return <div className="empty">Loading…</div>;
  return (
    <>
      <h1 className="court-head">{court.logo && <img src={court.logo} alt="" />}{court.name}</h1>
      <div className="board">
        <div className="card"><h2>⏳ Preparing</h2>
          <div className="nums">{board.preparing.length ? board.preparing.map(n => <div className="bignum" key={n}>{n}</div>) : <span className="muted">No orders</span>}</div>
        </div>
        <div className="card"><h2>✅ Ready — please collect</h2>
          <div className="nums">{board.ready.length ? board.ready.map(n => <div className="bignum ready" key={n}>{n}</div>) : <span className="muted">No orders</span>}</div>
        </div>
      </div>
      <p className="muted small mt">Updates live. Show this page on a TV near the pickup counter.</p>
      {!court.whiteLabel && <p className="small muted mt" style={{ textAlign: 'center' }}>Powered by CourtHub</p>}
    </>
  );
}
