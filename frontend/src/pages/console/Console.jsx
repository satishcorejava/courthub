import { useEffect, useState } from 'react';
import { Link, Navigate, Route, Routes, useLocation } from 'react-router';
import { useApp } from '../../app-context.jsx';
import StaffNav from '../../components/StaffNav.jsx';
import { MfaSetup } from '../../twofactor.jsx';
import PlatformOwners from '../PlatformOwners.jsx';
import { AddOns, Plans } from '../PlatformCatalog.jsx';
import ConsoleLogin, { ConsoleGate } from './ConsoleLogin.jsx';
import Overview from './Overview.jsx';
import Businesses from './Businesses.jsx';
import NewBusiness from './NewBusiness.jsx';
import Business from './Business.jsx';
import Entitlements from './Entitlements.jsx';
import Activity from './Activity.jsx';
import Emails from './Emails.jsx';

const GROUPS = [
  { title: 'Customers', items: [{ key: 'overview', label: 'Overview', icon: 'dash' }, { key: 'businesses', label: 'Businesses', icon: 'stalls' },
    { key: 'entitlements', label: 'Entitlements', short: 'Access', icon: 'key' }] },
  { title: 'What you sell', items: [{ key: 'plans', label: 'Plans', icon: 'layers' }, { key: 'addons', label: 'Add-ons', icon: 'zap' }] },
  { title: 'Platform', items: [{ key: 'team', label: 'Team and sign-in', short: 'Team', icon: 'staff' }, { key: 'emails', label: 'Emails', icon: 'alerts' },
    { key: 'activity', label: 'Activity log', short: 'Activity', icon: 'orders' }] },
];

/** The SaaS owner's console at /console: its own sign-in, then businesses, entitlements, plans, add-ons and the team. */
export default function Console() {
  const { me, site, refreshMe } = useApp();
  const { pathname } = useLocation();
  const [ended, setEnded] = useState('');
  // Sessions end after 30 quiet minutes: go back to the sign-in, on the same page.
  useEffect(() => {
    const onOut = e => { setEnded(e.detail === 'Please sign in' ? '' : e.detail); refreshMe(); };
    window.addEventListener('courthub:signed-out', onOut);
    return () => window.removeEventListener('courthub:signed-out', onOut);
  }, [refreshMe]);
  useEffect(() => { document.title = 'CourtHub Console'; return () => { document.title = 'CourtHub'; }; }, []);
  useEffect(() => { window.scrollTo(0, 0); }, [pathname]);

  if (site.mode === 'tenant') return <div className="card empty">Page not found. <a href="/">Go home</a></div>;
  if (me === undefined) return <div className="empty">Loading…</div>;
  if (me?.user.role !== 'platform_admin') return <ConsoleLogin notice={me ? '' : ended} onSignedIn={() => setEnded('')} />;
  if (!me.user.mfaEnabled) return <ConsoleGate wide><MfaSetup /></ConsoleGate>;

  return (
    <div className="staff-app">
      <header><div className="bar"><Link className="brand" to="/console"><span className="logo-mark">🍽️</span><b>Court<span>Hub</span> Console</b></Link></div></header>
      <div className="admin console">
        <StaffNav base="/console" name="CourtHub Console" mark="🍽️" role="Platform owner" out="/console" groups={GROUPS} main={['overview', 'businesses', 'entitlements', 'plans']} />
        <div className="admin-main">
          <Routes>
            <Route path="overview" element={<Overview />} />
            <Route path="businesses" element={<Businesses />} />
            <Route path="businesses/new" element={<NewBusiness />} />
            <Route path="businesses/:id" element={<Business />} />
            <Route path="entitlements" element={<Entitlements />} />
            <Route path="plans" element={<><Title sub="Prices, limits and what each plan includes">Plans</Title><Plans /></>} />
            <Route path="addons" element={<><Title sub="Features sold on their own, on top of a plan">Add-ons</Title><AddOns /></>} />
            <Route path="team" element={<><Title sub="Who can run CourtHub, and your own sign-in">Team and sign-in</Title><PlatformOwners /></>} />
            <Route path="emails" element={<Emails />} />
            <Route path="activity" element={<Activity />} />
            <Route path="*" element={<Navigate to="/console/overview" replace />} />
          </Routes>
        </div>
      </div>
    </div>
  );
}

/** A screen's heading, with an optional line under it and buttons on the right. */
export function Title({ children, sub, actions }) {
  return (
    <div className="page-head"><div><h2>{children}</h2>{sub && <p className="muted small">{sub}</p>}</div>{actions && <div className="row">{actions}</div>}</div>
  );
}
