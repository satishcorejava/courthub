import { useEffect, useRef } from 'react';
import { NavLink, useLocation, useNavigate } from 'react-router';
import { useApp } from '../app-context.jsx';
import { roleLabel } from '../lib.js';
import Icon from './Icon.jsx';
import { InstallButton } from './InstallApp.jsx';

const on = ({ isActive }) => (isActive ? 'on' : '');

function Item({ item, base, onClick }) {
  return (
    <NavLink to={`${base}/${item.key}`} className={on} onClick={onClick}>
      <Icon name={item.icon || item.key} /><span className="nav-l">{item.label}</span><span className="nav-s">{item.short || item.label}</span>
      {item.locked && <span className="nav-lock" title="Add-on"><Icon name="lock" /><span className="sr-only">(add-on)</span></span>}
    </NavLink>
  );
}

/**
 * The staff navigation, from groups [{ title, items: [{ key, label, short, icon, locked }] }]: a sidebar on computers, a slim
 * rail with short labels on tablets, and on phones a bar of the main screens at the bottom with the rest under More.
 * The platform console uses it too, with its own base path, name, mark, role and where signing out leads.
 */
export default function StaffNav({ groups, main, base = '/staff', name, mark, role, out = '/login' }) {
  const { me, signOut } = useApp();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const more = useRef(null);
  const t = me.tenant || { name };
  const roleName = role || roleLabel(me.user.role, t.businessType);
  const all = groups.flatMap(g => g.items);
  const tabs = main.map(k => all.find(i => i.key === k)).filter(Boolean).slice(0, 4);
  const inTabs = tabs.some(i => pathname.startsWith(`${base}/${i.key}`));
  const close = () => more.current?.close();
  useEffect(() => { close(); }, [pathname]);
  // The current screen stays visible in a rail that is taller than the window.
  const side = useRef(null);
  useEffect(() => { side.current?.querySelector('a.on')?.scrollIntoView({ block: 'nearest' }); }, [pathname]);
  const leave = async () => { close(); if (await signOut()) navigate(out); };
  const list = groups.map(g => (
    <div className="nav-group" key={g.title}><div className="nav-title">{g.title}</div>{g.items.map(i => <Item key={i.key} item={i} base={base} />)}</div>
  ));

  return (
    <>
      <nav className="sidenav" aria-label="Sections">
        <div className="biz">{t.logo ? <img src={t.logo} alt="" /> : <span className="logo-mark">{mark || t.name[0]}</span>}<span>{t.name}</span></div>
        <div className="nav-scroll" ref={side}>{list}</div>
        <InstallButton className="nav-install ghost" />
        <div className="nav-user">
          <span className="nav-who" title={me.user.email}><b>{me.user.name}</b><small>{roleName}</small></span>
          <button className="ghost icon-btn" onClick={leave} aria-label="Sign out" title="Sign out"><Icon name="logout" /></button>
        </div>
      </nav>

      <nav className="tabbar" aria-label="Main screens">
        {tabs.map(i => <Item key={i.key} item={i} base={base} />)}
        <button className={inTabs ? '' : 'on'} aria-haspopup="dialog" onClick={() => more.current.showModal()}><Icon name="more" /><span>More</span></button>
      </nav>
      <dialog className="more-sheet" ref={more} aria-label="All screens" onClick={e => e.target === more.current && close()}>
        <div className="more-in">
          <div className="row between"><h2>{t.name}</h2><button className="icon-btn" onClick={close} aria-label="Close"><Icon name="close" /></button></div>
          {groups.map(g => (
            <div className="more-group" key={g.title}><div className="nav-title">{g.title}</div>
              <div className="more-grid">{g.items.map(i => <Item key={i.key} item={i} base={base} onClick={close} />)}</div></div>
          ))}
          <InstallButton className="nav-install" onClick={close} />
          <div className="nav-user">
            <span className="nav-who"><b>{me.user.name}</b><small>{me.user.email}</small></span>
            <button onClick={leave}><Icon name="logout" />Sign out</button>
          </div>
        </div>
      </dialog>
    </>
  );
}
