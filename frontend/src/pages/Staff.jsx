import { Navigate, NavLink, Route, Routes, useLocation } from 'react-router';
import { useApp, usePageBrand } from '../app-context.jsx';
import { terms } from '../lib.js';
import Icon from '../components/Icon.jsx';
import Kitchen from './Kitchen.jsx';
import Counter, { Kiosk } from './Counter.jsx';
import Floor from './Floor.jsx';
import Reservations from './Reservations.jsx';
import Tables from './admin/Tables.jsx';
import Platform from './Platform.jsx';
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
import { MfaSetup } from '../twofactor.jsx';
import { has, Upsell } from '../features.jsx';

function SettingsAndAccount() {
  return <Settings account={<ChangePassword />} />;
}

const TABS = [
  ['dash', 'Dashboard', Dashboard], ['counter', 'Counter', Counter], ['floor', 'Floor', Floor, 'tableService'], ['bookings', 'Bookings', Reservations, 'tableService', 'bookings'], ['kitchen', 'Kitchen', () => <Kitchen embedded />],
  ['stalls', 'Stalls', Stalls], ['menu', 'Menu', Menu], ['tables', 'Tables', Tables, null, 'table_service'],
  ['orders', 'Orders', Orders], ['payments', 'Payments', Payments], ['alerts', 'SMS & WhatsApp', Alerts, null, 'notifications'], ['staff', 'Staff', StaffAccounts],
  ['branding', 'Branding', Branding], ['billing', 'Billing', Billing], ['settings', 'Settings', SettingsAndAccount],
];

function AdminShell() {
  const { me } = useApp();
  const t = me.tenant;
  const T = terms(t.businessType);
  usePageBrand({ slug: t.slug, name: t.name, logo: t.logo, color: t.brandColor });
  const b = me.billing;
  const onBilling = useLocation().pathname.endsWith('/billing');
  const tabs = TABS.filter(([, , , needs]) => !needs || t[needs]);
  return (
    <div className="admin">
      <nav className="sidenav" aria-label="Admin sections">
        <div className="biz">{t.logo ? <img src={t.logo} alt="" /> : <span className="logo-mark">{t.name[0]}</span>}<span>{t.name}</span></div>
        {tabs.map(([k, l, , , f]) => (
          <NavLink key={k} to={`/staff/${k}`} className={({ isActive }) => (isActive ? 'on' : '')}>
            <Icon name={k} />{k === 'stalls' ? T.Stalls : l}
            {f && !has(me, f) && <span className="nav-lock" title="Add-on" aria-label="(add-on)">🔒</span>}
          </NavLink>
        ))}
      </nav>
      <div>
        <VerifyBanner />
        {b?.message && !onBilling && (
          <div className={`banner ${b.level === 'locked' ? 'bad' : b.level === 'warn' ? 'warn' : 'info'}`}>
            <span>{b.status === 'trialing' && <span className="pill info">Free trial</span>} {b.message}</span>
            <NavLink className="btn sm" to="/staff/billing">Billing</NavLink>
          </div>
        )}
        <Routes>
          <Route index element={<Navigate to="dash" replace />} />
          {tabs.map(([k, , C, , feature]) => (
            <Route key={k} path={k} element={feature && !has(me, feature) ? <Upsell feature={feature} /> : <C />} />
          ))}
          <Route path="*" element={<Navigate to="dash" replace />} />
        </Routes>
      </div>
    </div>
  );
}

/** Cashiers see the counter, and the floor when the business serves at tables (plus their own password). */
function CashierCounter() {
  const { me } = useApp();
  const t = me.tenant;
  usePageBrand({ slug: t.slug, name: t.name, logo: t.logo, color: t.brandColor });
  if (!t.tableService) return <><Counter /><ChangePassword /></>;
  return (
    <>
      <nav className="mini-tabs" aria-label="Sections">
        <NavLink to="/staff/counter" className={({ isActive }) => (isActive ? 'on' : '')}><Icon name="counter" />Counter</NavLink>
        <NavLink to="/staff/floor" className={({ isActive }) => (isActive ? 'on' : '')}><Icon name="floor" />Floor</NavLink>
        {has(me, 'bookings') && <NavLink to="/staff/bookings" className={({ isActive }) => (isActive ? 'on' : '')}><Icon name="bookings" />Bookings</NavLink>}
      </nav>
      <Routes>
        <Route path="floor" element={<Floor />} />
        <Route path="bookings" element={<Reservations />} />
        <Route path="*" element={<><Counter /><ChangePassword /></>} />
      </Routes>
    </>
  );
}

/** Waiters see the floor (their tables, orders and bills) and the day's bookings. */
function WaiterFloor() {
  const { me } = useApp();
  const t = me.tenant;
  usePageBrand({ slug: t.slug, name: t.name, logo: t.logo, color: t.brandColor });
  return (
    <>
      <nav className="mini-tabs" aria-label="Sections">
        <NavLink to="/staff/floor" className={({ isActive }) => (isActive ? 'on' : '')}><Icon name="floor" />Floor</NavLink>
        {has(me, 'bookings') && <NavLink to="/staff/bookings" className={({ isActive }) => (isActive ? 'on' : '')}><Icon name="bookings" />Bookings</NavLink>}
      </nav>
      <Routes>
        <Route path="bookings" element={<Reservations />} />
        <Route path="*" element={<><Floor /><ChangePassword /></>} />
      </Routes>
    </>
  );
}

function StaffKitchen() {
  const { me } = useApp();
  const t = me.tenant;
  usePageBrand({ slug: t.slug, name: t.name, logo: t.logo, color: t.brandColor });
  return <><Kitchen /><ChangePassword /></>;
}

export default function Staff() {
  const { me } = useApp();
  const kiosk = useLocation().pathname.startsWith('/staff/kiosk');
  if (me === undefined) return <div className="empty">Loading…</div>;
  if (!me) return <Navigate to="/login" replace />;
  if (me.user.role === 'platform_admin') return me.user.mfaEnabled ? <Platform /> : <MfaSetup />;
  // Kiosk mode: the counter full screen, for owners and cashiers.
  if (kiosk) return ['court_admin', 'cashier'].includes(me.user.role) ? <Kiosk /> : <Navigate to="/staff" replace />;
  if (me.user.role === 'court_admin') return <AdminShell />;
  if (me.user.role === 'cashier') return <CashierCounter />;
  if (me.user.role === 'waiter') return <WaiterFloor />;
  return <StaffKitchen />;
}
