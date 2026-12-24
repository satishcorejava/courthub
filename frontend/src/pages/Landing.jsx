import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router';
import { api, terms } from '../lib.js';
import Icon from '../components/Icon.jsx';
import { Wait } from '../ui.jsx';

const FEATURES = [
  ['phone', 'Order & pay by phone', 'Customers scan a QR code, order from the menu and pay by UPI or card. No app to install.'],
  ['kitchen', 'Live kitchen screens', 'Orders appear instantly with a sound. Each stall or station sees only its own tickets.'],
  ['tv', 'Pickup board', 'A TV shows "preparing" and "ready" numbers, so customers stop crowding the counter.'],
  ['alerts', 'WhatsApp & SMS alerts', 'Customers get a message the moment their food is ready to collect.'],
  ['branding', 'Your own brand', 'Your logo, colours and web address. No CourtHub branding on the Solo plan.'],
  ['chart', 'Sales at a glance', 'Sales by day, by stall and by item, with refunds and cash tracked in one place.'],
];

export default function Landing() {
  const [courts, setCourts] = useState(null);
  const [error, setError] = useState(null);
  const load = useCallback(() => api('/public/courts').then(r => { setCourts(r.courts); setError(null); }, setError), []);
  useEffect(() => { load(); }, [load]);

  return (
    <>
      <section className="hero">
        <span className="eyebrow"><Icon name="zap" /> Free for 14 days · No card needed</span>
        <h1>Online ordering for <span className="grad">fast-food restaurants</span> and food courts</h1>
        <p className="lead">Customers order and pay from their phone. Your kitchen gets live order screens, a TV shows pickup
          numbers, and customers get a WhatsApp when their food is ready. All under your own brand.</p>
        <div className="row">
          <Link className="btn primary lg" to="/signup/restaurant">Start free: restaurant <Icon name="arrow" /></Link>
          <Link className="btn lg" to="/signup/food-court">Start free: food court</Link>
        </div>
      </section>
      <div className="grid features">
        {FEATURES.map(([ic, t, d]) => (
          <div className="card feature" key={t}><div className="ic"><Icon name={ic} /></div><h2>{t}</h2><p>{d}</p></div>
        ))}
      </div>
      <div className="section-title"><h2>Order now</h2>{courts?.length > 0 && <span className="muted small">{courts.length} place{courts.length === 1 ? '' : 's'} on CourtHub</span>}</div>
      <div className="grid g-items">
        {courts === null && <Wait error={error} retry={load} />}
        {courts?.length === 0 && <div className="card empty"><h2>No places yet</h2><p>Be the first: <Link to="/signup">start a free trial</Link>.</p></div>}
        {courts?.map(c => (
          <div className="card biz-card" key={c.slug}>
            <div className="row between">
              <h3 className="court-head">{c.logo && <img src={c.logo} alt="" />}{c.name}</h3>
              <span className="pill">{terms(c.businessType).Place}</span>
            </div>
            <div className="small muted">{c.location || ' '}</div>
            <div className="row">
              <Link className="btn primary sm" to={`/c/${c.slug}`}><Icon name="cart" /> Order food</Link>
              <Link className="btn sm ghost" to={`/board/${c.slug}`}><Icon name="tv" /> Pickup board</Link>
            </div>
          </div>
        ))}
      </div>
    </>
  );
}
