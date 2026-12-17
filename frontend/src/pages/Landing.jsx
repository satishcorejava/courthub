import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { api, terms } from '../lib.js';
import Icon from '../components/Icon.jsx';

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
  useEffect(() => { api('/public/courts').then(r => setCourts(r.courts)).catch(() => setCourts([])); }, []);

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
          <div className="card feature" key={t}><div className="ic"><Icon name={ic} /></div><h3>{t}</h3><p>{d}</p></div>
        ))}
      </div>
      <div className="section-title"><h2>Order now</h2>{courts && <span className="muted small">{courts.length} places on CourtHub</span>}</div>
      <div className="grid g-items">
        {courts === null && <div className="empty">Loading…</div>}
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
