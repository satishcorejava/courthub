import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { useApp, useLive } from '../app-context.jsx';
import { useWakeLock } from '../hooks.js';
import { ago, allowSound, api, beep, soundBlocked, store, STATUS_PILL, terms } from '../lib.js';
import Icon from '../components/Icon.jsx';
import { ask, Wait } from '../ui.jsx';

const NEXT = { new: ['preparing', 'Start preparing'], preparing: ['ready', 'Mark ready'], ready: ['collected', 'Handed over'] };
const COLUMNS = [['new', 'New'], ['preparing', 'Preparing'], ['ready', 'Ready for pickup']];

const LATE = 20, SLOW = 10; // minutes
/** How long an order has been waiting, louder the longer it is. */
function Age({ t }) {
  const m = Math.floor((Date.now() - new Date(t.createdAt)) / 60e3);
  const how = t.status === 'ready' ? '' : m >= LATE ? 'late' : m >= SLOW ? 'slow' : '';
  return <span className={`k-age ${how}`}><Icon name="clock" />{ago(t.createdAt)}{how === 'late' && <span className="sr-only"> (late)</span>}</span>;
}

/** Kitchen display. New orders arrive live with a sound, and the screen stays on. */
export default function Kitchen() {
  const { me, toast } = useApp();
  const T = terms(me?.tenant?.businessType);
  const [stalls, setStalls] = useState(null);
  const [sid, setSid] = useState(() => store.get('ch.kstall', null));
  const [data, setData] = useState(null);
  const [col, setCol] = useState('new'); // phones show one column at a time
  const [, tick] = useState(0);
  const [error, setError] = useState(null);
  const [silent, setSilent] = useState(false); // the browser allows sound only after a tap
  const lastNew = useRef(null);
  useWakeLock();

  useEffect(() => {
    const look = () => setSilent(soundBlocked());
    const onTap = () => allowSound().then(look);
    const t = setTimeout(look, 600);
    window.addEventListener('pointerdown', onTap, { once: true });
    return () => { clearTimeout(t); window.removeEventListener('pointerdown', onTap); };
  }, []);
  const loadStalls = useCallback(() => api('/kitchen/stalls').then(r => { setStalls(r.stalls); setError(null); }, setError), []);
  useEffect(() => { loadStalls(); }, [loadStalls]);
  const current = stalls?.find(s => s.id === sid) || stalls?.[0];

  const load = useCallback(async () => {
    if (!current) return;
    const d = await api(`/kitchen/stalls/${current.id}/tickets`).catch(e => { setError(e); return null; });
    if (!d) return;
    setError(null);
    const n = d.tickets.filter(t => t.status === 'new').length;
    if (lastNew.current !== null && n > lastNew.current) { beep(); toast('New order'); }
    lastNew.current = n;
    setData(d);
  }, [current?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { lastNew.current = null; load(); }, [load]);
  useLive(current ? '/api/kitchen/events' : null, { order: load, resync: load });
  useEffect(() => { const t = setInterval(() => tick(x => x + 1), 30000); return () => clearInterval(t); }, []);

  if (stalls === null) return <Wait error={error} retry={loadStalls} />;
  if (!stalls.length) return <div className="card empty"><h2>No {T.stalls} yet</h2><p>{me.user.role === 'court_admin' ? <Link to="/staff/stalls">Add your first {T.stall}</Link> : 'Ask your manager to set one up.'}</p></div>;
  if (!data) return <Wait error={error} retry={load} />;

  const s = data.stall;
  const advance = async (t, status) => {
    try {
      const r = await api(`/kitchen/tickets/${t.id}`, { method: 'PATCH', body: { status } });
      if (r.ticket.status === 'ready') toast(`Order #${r.number} marked ready`);
      load();
    } catch (err) { toast(err.message, true); }
  };
  const toggleOpen = async () => {
    if (s.isOpen && !await ask(`Close ${s.name}? Customers can't order from it until you open it again. Orders already here stay.`, `Close ${T.stall}`)) return;
    try {
      await api(`/kitchen/stalls/${s.id}`, { method: 'PATCH', body: { isOpen: !s.isOpen } });
      load();
    } catch (err) { toast(err.message, true); }
  };

  return (
    <>
      <div className="page-head k-head">
        <h1>{s.emoji} {s.name} <span className={`pill ${s.isOpen ? 'ok' : 'bad'}`}>{s.isOpen ? 'Open' : 'Closed'}</span></h1>
        <div className="row">
          {stalls.length > 1 && (
            <select aria-label={T.Stall} value={s.id} onChange={e => { setSid(e.target.value); store.set('ch.kstall', e.target.value); }}>
              {stalls.map(x => <option key={x.id} value={x.id}>{x.emoji} {x.name}</option>)}
            </select>
          )}
          {silent && <button onClick={async () => { const ok = await allowSound(); setSilent(!ok); if (ok) beep(); }}><Icon name="sound" />Turn on sound</button>}
          <button className={s.isOpen ? '' : 'primary'} onClick={toggleOpen}>{s.isOpen ? `Close ${T.stall}` : `Open ${T.stall}`}</button>
        </div>
      </div>
      <div className="k-tabs" role="group" aria-label="Orders to show">
        {COLUMNS.map(([status, label]) => (
          <button key={status} aria-pressed={col === status} className={col === status ? 'on' : ''} onClick={() => setCol(status)}>
            {status === 'ready' ? 'Ready' : label} <b>{data.tickets.filter(t => t.status === status).length}</b></button>
        ))}
      </div>
      <div className="cols3 k-cols">
        {COLUMNS.map(([status, label]) => {
          const list = data.tickets.filter(t => t.status === status);
          return (
            <div className={`col ${col === status ? 'showing' : ''}`} key={status}>
              <h2>{label}<span className={`pill ${STATUS_PILL[status]}`}>{list.length}</span></h2>
              {list.length === 0 && <div className="k-none">Nothing here</div>}
              {list.map(t => (
                <div className={`card ticket s-${status}`} key={t.id}>
                  <div className="row between"><b>{t.tableLabel ? <>Table {t.tableLabel}{t.round > 1 && <span className="pill info sm">Round {t.round}</span>}</> : <>#{t.number} · {t.customerName}</>}</b><Age t={t} /></div>
                  <ul>{t.lines.map((l, i) => <li key={i}><b>{l.qty} ×</b> {l.name}{l.options && <div className="k-opts">{l.options}</div>}</li>)}</ul>
                  {t.paymentStatus === 'pending' && !t.tableLabel && <div className="pill warn">Not paid yet: collect cash</div>}
                  <div className="mt"><button className={status === 'ready' ? 'primary done' : 'primary'} onClick={() => advance(t, NEXT[status][0])}>{status === 'ready' && t.tableLabel ? 'Served' : NEXT[status][1]}</button></div>
                </div>
              ))}
            </div>
          );
        })}
      </div>
      <p className="small muted mt">New orders appear by themselves{silent ? '' : ', with a sound'}. Keep this screen open in the kitchen.</p>
    </>
  );
}
