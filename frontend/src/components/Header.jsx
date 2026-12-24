import { Link, useLocation, useNavigate } from 'react-router';
import { useApp } from '../app-context.jsx';
import { roleLabel } from '../lib.js';
import Icon from './Icon.jsx';

export default function Header() {
  const { me, site, brand, signOut } = useApp();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  // The ordering and table QR pages open with the business's own name and logo, so customers get no bar above it (signed-in staff do).
  const onMenu = /^\/[ct]\/[^/]+\/?$/.test(pathname) || (site?.mode === 'tenant' && pathname === '/');
  const u = me?.user;
  const home = site?.mode === 'tenant' || !brand?.slug ? '/' : `/c/${brand.slug}`;
  if (onMenu && !u) return null;
  const initials = (u?.name || '?').split(/\s+/).map(w => w[0]).join('').slice(0, 2).toUpperCase();

  return (
    <header>
      <div className="bar">
        {brand ? (
          <Link className="brand" to={home}>
            {brand.logo ? <img src={brand.logo} alt="" /> : <span className="logo-mark">{brand.name?.[0] || '•'}</span>}
            <span style={{ color: 'var(--text)' }}>{brand.name}</span>
          </Link>
        ) : (
          <Link className="brand" to="/"><span className="logo-mark">🍽️</span><b>Court<span>Hub</span></b></Link>
        )}
        {u ? (
          <>
            <span className="who" title={u.email}>
              <span className="avatar">{initials}</span>
              <span className="who-text">{u.name} · {roleLabel(u.role, me.tenant?.businessType)}</span>
            </span>
            <Link className="btn sm ghost" to="/staff" title="Dashboard"><Icon name="dash" /><span className="hide-sm">Dashboard</span></Link>
            <button className="sm ghost" title="Sign out" onClick={async () => { if (await signOut()) navigate('/login'); }}>
              <Icon name="logout" /><span className="hide-sm">Sign out</span>
            </button>
          </>
        ) : (
          <>
            {/* Customers never sign in: business pages keep only a small staff link in their footer. */}
            {!brand && site?.mode !== 'tenant' && <Link className="btn sm primary" to="/signup">Start free trial</Link>}
            {!brand && <Link className="btn sm ghost" to="/login">Sign in</Link>}
          </>
        )}
      </div>
    </header>
  );
}
