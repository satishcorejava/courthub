import { useEffect, useRef } from 'react';
import { NavLink, useLocation, useNavigate } from 'react-router';
import { useApp } from '../app-context.jsx';
import { roleLabel } from '../lib.js';
import Icon from './Icon.jsx';

const on = ({ isActive }) => (isActive ? 'on' : '');

function Item({ item, onClick }) {
  return (
    <NavLink to={`/staff/${item.key}`} className={on} onClick={onClick}>
      <Icon name={item.key} /><span className="nav-l">{item.label}</span><span className="nav-s">{item.short || item.label}</span>
      {item.locked && <span className="nav-lock" title="Add-on" aria-label="(add-on)">🔒</span>}
    </NavLink>
  );
}

/**
 * The owner's navigation, from groups [{ title, items: [{ key, label, short, locked }] }]: a sidebar on computers, a slim
 * rail with short labels on tablets, and on phones a bar of the main screens at the bottom with the rest under More.
 */
export default function StaffNav({ groups, main }) {
  const { me, signOut } = useApp();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const more = useRef(null);
  const t = me.tenant;
  const all = groups.flatMap(g => g.items);
  const tabs = main.map(k => all.find(i => i.key === k)).filter(Boolean).slice(0, 4);
  const inTabs = tabs.some(i => pathname.startsWith(`/staff/${i.key}`));
  const close = () => more.current?.close();
  useEffect(() => { close(); }, [pathname]);
  // The current screen stays visible in a rail that is taller than the window.
  const side = useRef(null);
  useEffect(() => { side.current?.querySelector('a.on')?.scrollIntoView({ block: 'nearest' }); }, [pathname]);
  const leave = async () => { close(); await signOut(); navigate('/login'); };
  const list = groups.map(g => (
    <div className="nav-group" key={g.title}><div className="nav-title">{g.title}</div>{g.items.map(i => <Item key={i.key} item={i} />)}</div>
  ));

  return (
    <>
      <nav className="sidenav" aria-label="Admin sections">
        <div className="biz">{t.logo ? <img src={t.logo} alt="" /> : <span className="logo-mark">{t.name[0]}</span>}<span>{t.name}</span></div>
        <div className="nav-scroll" ref={side}>{list}</div>
        <div className="nav-user">
          <span className="nav-who" title={me.user.email}><b>{me.user.name}</b><small>{roleLabel(me.user.role, t.businessType)}</small></span>
          <button className="ghost icon-btn" onClick={leave} aria-label="Sign out" title="Sign out"><Icon name="logout" /></button>
        </div>
      </nav>

      <nav className="tabbar" aria-label="Main screens">
        {tabs.map(i => <Item key={i.key} item={i} />)}
        <button className={inTabs ? '' : 'on'} aria-haspopup="dialog" onClick={() => more.current.showModal()}><Icon name="more" /><span>More</span></button>
      </nav>
      <dialog className="more-sheet" ref={more} aria-label="All screens" onClick={e => e.target === more.current && close()}>
        <div className="more-in">
          <div className="row between"><h2>{t.name}</h2><button className="icon-btn" onClick={close} aria-label="Close"><Icon name="close" /></button></div>
          {groups.map(g => (
            <div className="more-group" key={g.title}><div className="nav-title">{g.title}</div>
              <div className="more-grid">{g.items.map(i => <Item key={i.key} item={i} onClick={close} />)}</div></div>
          ))}
          <div className="nav-user">
            <span className="nav-who"><b>{me.user.name}</b><small>{me.user.email}</small></span>
            <button onClick={leave}><Icon name="logout" />Sign out</button>
          </div>
        </div>
      </dialog>
    </>
  );
}
