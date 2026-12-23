import { useCallback, useEffect, useRef, useState } from 'react';
import { useApp, useLive } from '../app-context.jsx';
import { ago, api, beep, store, STATUS_PILL, terms } from '../lib.js';

const NEXT = { new: ['preparing', 'Start preparing'], preparing: ['ready', 'Mark ready 🔔'], ready: ['collected', 'Handed over ✓'] };
const COLUMNS = [['new', 'New'], ['preparing', 'Preparing'], ['ready', 'Ready for pickup']];

/** Kitchen display. New orders arrive live with a sound. */
export default function Kitchen({ embedded = false }) {
  const { me, toast } = useApp();
  const T = terms(me?.tenant?.businessType);
  const [stalls, setStalls] = useState(null);
  const [sid, setSid] = useState(() => store.get('ch.kstall', null));
  const [data, setData] = useState(null);
  const [col, setCol] = useState('new'); // phones show one column at a time
  const [, tick] = useState(0);
  const lastNew = useRef(null);

  useEffect(() => { api('/kitchen/stalls').then(r => setStalls(r.stalls)).catch(e => toast(e.message, true)); }, [toast]);
  const current = stalls?.find(s => s.id === sid) || stalls?.[0];

  const load = useCallback(async () => {
    if (!current) return;
    const d = await api(`/kitchen/stalls/${current.id}/tickets`).catch(e => { toast(e.message, true); return null; });
    if (!d) return;
    const n = d.tickets.filter(t => t.status === 'new').length;
    if (lastNew.current !== null && n > lastNew.current) { beep(); toast('🔔 New order'); }
    lastNew.current = n;
    setData(d);
  }, [current?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { lastNew.current = null; load(); }, [load]);
  useLive(current ? '/api/kitchen/events' : null, { order: load });
  useEffect(() => { const t = setInterval(() => tick(x => x + 1), 30000); return () => clearInterval(t); }, []);

  if (stalls === null) return <div className="empty">Loading…</div>;
  if (!stalls.length) return <div className="card empty">No {T.stalls} yet.</div>;
  if (!data) return <div className="empty">Loading…</div>;

  const s = data.stall;
  const advance = async (t, status) => {
    try {
      const r = await api(`/kitchen/tickets/${t.id}`, { method: 'PATCH', body: { status } });
      if (r.ticket.status === 'ready') toast(`Order #${r.number} marked ready`);
      load();
    } catch (err) { toast(err.message, true); }
  };
  const toggleOpen = async () => {
    try {
      await api(`/kitchen/stalls/${s.id}`, { method: 'PATCH', body: { isOpen: !s.isOpen } });
      load();
    } catch (err) { toast(err.message, true); }
  };

  return (
    <>
      <div className="row between" style={{ marginBottom: 12 }}>
        <h2>{s.emoji} {s.name} — kitchen</h2>
        <div className="row">
          {stalls.length > 1 && (
            <select aria-label={T.Stall} value={s.id} onChange={e => { setSid(e.target.value); store.set('ch.kstall', e.target.value); }}>
              {stalls.map(x => <option key={x.id} value={x.id}>{x.emoji} {x.name}</option>)}
            </select>
          )}
          <button className="sm" onClick={toggleOpen}>{s.isOpen ? `🟢 Open — close ${T.stall}` : `🔴 Closed — open ${T.stall}`}</button>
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
              <h3>{label}<span className={`pill ${STATUS_PILL[status]}`}>{list.length}</span></h3>
              {list.length === 0 && <div className="k-none">Nothing here</div>}
              {list.map(t => (
                <div className={`card ticket s-${status}`} key={t.id}>
                  <div className="row between"><b>{t.tableLabel ? <>🍽 Table {t.tableLabel}{t.round > 1 && <span className="pill info" style={{ marginLeft: 6 }}>Round {t.round}</span>}</> : <>#{t.number} · {t.customerName}</>}</b><span className="small muted">{ago(t.createdAt)}</span></div>
                  <ul>{t.lines.map((l, i) => <li key={i}><b>{l.qty} ×</b> {l.name}{l.options && <div className="k-opts">{l.options}</div>}</li>)}</ul>
                  {t.paymentStatus === 'pending' && !t.tableLabel && <div className="pill warn">Cash — collect payment</div>}
                  <div className="mt"><button className="primary sm" onClick={() => advance(t, NEXT[status][0])}>{status === 'ready' && t.tableLabel ? 'Served ✓' : NEXT[status][1]}</button></div>
                </div>
              ))}
            </div>
          );
        })}
      </div>
      {!embedded && <p className="small muted mt">New orders appear automatically with a sound. Keep this screen open in the kitchen.</p>}
    </>
  );
}
