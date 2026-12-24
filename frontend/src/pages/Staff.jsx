import { Navigate, NavLink, Route, Routes, useLocation } from 'react-router';
import { useApp, usePageBrand } from '../app-context.jsx';
import { terms } from '../lib.js';
import StaffNav from '../components/StaffNav.jsx';
import Kitchen from './Kitchen.jsx';
import Counter, { Kiosk } from './Counter.jsx';
import Floor from './Floor.jsx';
import Reservations from './Reservations.jsx';
import Tables from './admin/Tables.jsx';
import Dashboard from './admin/Dashboard.jsx';
import Stalls from './admin/Stalls.jsx';
import Menu from './admin/Menu.jsx';
import Orders from './admin/Orders.jsx';
import StaffAccounts from './admin/StaffAccounts.jsx';
import Branding from './admin/Branding.jsx';
import Settings from './admin/Settings.jsx';
import Payments from './admin/Payments.jsx';
import Alerts from './admin/Alerts.jsx';
import Billing from './admin/Billing.jsx';
import { ChangePassword, VerifyBanner } from './Account.jsx';
import { has, Upsell } from '../features.jsx';
import { Wait } from '../ui.jsx';

function SettingsAndAccount() {
  return <Settings account={<ChangePassword />} />;
}

const TABS = [
  ['dash', 'Overview', Dashboard], ['counter', 'Counter', Counter], ['floor', 'Floor', Floor, 'tableService'], ['bookings', 'Bookings', Reservations, 'tableService', 'bookings'], ['kitchen', 'Kitchen', Kitchen],
  ['stalls', 'Stalls', Stalls], ['menu', 'Menu', Menu], ['tables', 'Tables', Tables, null, 'table_service'],
  ['orders', 'Orders', Orders], ['payments', 'Payments', Payments], ['alerts', 'SMS & WhatsApp', Alerts, null, 'notifications'], ['staff', 'Staff', StaffAccounts],
  ['branding', 'Branding', Branding], ['billing', 'Billing', Billing], ['settings', 'Settings', SettingsAndAccount],
  ['account', 'Your account', ChangePassword],
];

// What each role sees. Owners change their password under Settings; everyone else has their own screen for it.
const SCREENS = { cashier: ['counter', 'floor', 'bookings', 'account'], waiter: ['floor', 'bookings', 'account'], stall_staff: ['kitchen', 'account'] };
const ICONS = { account: 'user' };

// How the screens are grouped in the navigation, shorter names for the tablet rail and phone bar, and the phone bar's screens.
const GROUPS = [['Today', ['dash', 'counter', 'floor', 'bookings', 'kitchen', 'orders']], ['Menu and place', ['menu', 'stalls', 'tables', 'branding']],
  ['Business', ['payments', 'alerts', 'staff', 'billing', 'settings']], ['You', ['account']]];
const SHORT = { alerts: 'Messages', account: 'Account' };
const PHONE_BAR = ['dash', 'counter', 'floor', 'kitchen', 'orders'];
// These screens carry their own heading.
const OWN_TITLE = ['dash', 'counter', 'floor', 'bookings', 'kitchen'];

/** Every member of staff gets the same frame: navigation at the side (at the bottom on phones) and the screens of their role. */
function Shell() {
  const { me } = useApp();
  const t = me.tenant;
  const T = terms(t.businessType);
  usePageBrand({ slug: t.slug, name: t.name, logo: t.logo, color: t.brandColor });
  const b = me.billing;
  const path = useLocation().pathname;
  const onBilling = path.endsWith('/billing');
  const owner = me.user.role === 'court_admin';
  const tabs = TABS.filter(([k, , , needs, feature]) => (owner ? k !== 'account' && (!needs || t[needs])
    : SCREENS[me.user.role]?.includes(k) && (!needs || t[needs] || me.user.role === 'waiter') && (!feature || has(me, feature))));
  const first = tabs[0][0];
  const label = k => (k === 'stalls' ? T.Stalls : tabs.find(x => x[0] === k)?.[1]);
  const groups = GROUPS.filter(([, keys]) => keys.some(k => tabs.some(x => x[0] === k))).map(([title, keys]) => ({ title, items: keys.filter(k => tabs.some(x => x[0] === k)).map(k => {
    const f = tabs.find(x => x[0] === k)[4];
    return { key: k, icon: ICONS[k], label: label(k), short: k === 'stalls' && T.Stalls.length > 9 ? 'Stations' : SHORT[k], locked: !!f && !has(me, f) };
  }) }));
  const here = path.split('/')[2];
  return (
    <div className="admin">
      <StaffNav groups={groups} main={owner ? PHONE_BAR : tabs.map(x => x[0])} />
      <div className="admin-main">
        {label(here) && !OWN_TITLE.includes(here) && <h1 className="pg-title">{label(here)}</h1>}
        {owner && <VerifyBanner />}
        {owner && b?.message && !onBilling && (
          <div className={`banner ${b.level === 'locked' ? 'bad' : b.level === 'warn' ? 'warn' : 'info'}`}>
            <span>{b.status === 'trialing' && <span className="pill info">Free trial</span>} {b.message}</span>
            <NavLink className="btn sm" to="/staff/billing">Billing</NavLink>
          </div>
        )}
        <Routes>
          <Route index element={<Navigate to={`/staff/${first}`} replace />} />
          {tabs.map(([k, , C, , feature]) => (
            <Route key={k} path={k} element={feature && !has(me, feature) ? <Upsell feature={feature} /> : <C />} />
          ))}
          <Route path="*" element={<Navigate to={`/staff/${first}`} replace />} />
        </Routes>
      </div>
    </div>
  );
}

/** Everything staff see sits in .staff-app, which carries the touch sizes and phone layouts (styles.css, "Staff app"). */
export default function Staff() {
  return <div className="staff-app"><StaffScreens /></div>;
}

function StaffScreens() {
  const { me } = useApp();
  const path = useLocation().pathname;
  const kiosk = path.startsWith('/staff/kiosk');
  if (me === undefined) return <Wait />;
  if (!me) return <Navigate to="/login" state={{ from: path }} replace />;
  if (me.user.role === 'platform_admin') return <Navigate to="/console" replace />;
  // Kiosk mode: the counter full screen, for owners and cashiers.
  if (kiosk) return ['court_admin', 'cashier'].includes(me.user.role) ? <Kiosk /> : <Navigate to="/staff" replace />;
  return <Shell />;
}
