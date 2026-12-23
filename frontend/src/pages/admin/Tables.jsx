import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import QRCode from 'qrcode';
import { useApp } from '../../app-context.jsx';
import { useAction, useData } from '../../hooks.js';
import { api } from '../../lib.js';
import BookingSettings from './BookingSettings.jsx';
import { has, Upsell } from '../../features.jsx';
import TableWrap from '../../components/TableWrap.jsx';

export const tableLink = token => `${window.location.origin}/t/${token}`;

/** Owner: switch table service on, set up tables by area, and print a QR sticker for each table. */
export default function Tables() {
  const { me, toast, refreshMe } = useApp();
  const [d, reload] = useData('/tables/setup');
  const act = useAction();
  const [form, setForm] = useState({ area: '', prefix: 'T', from: 1, to: 10, seats: 4, single: '' });
  const [printing, setPrinting] = useState(null); // tables whose stickers are being printed

  const areas = useMemo(() => {
    const m = new Map();
    for (const t of d?.tables || []) {
      const a = t.area || 'Tables';
      if (!m.has(a)) m.set(a, []);
      m.get(a).push(t);
    }
    return [...m.entries()];
  }, [d]);

  useEffect(() => {
    if (!printing) return undefined;
    const done = () => setPrinting(null);
    window.addEventListener('afterprint', done);
    return () => window.removeEventListener('afterprint', done);
  }, [printing]);

  if (!has(me, 'table_service')) return <Upsell feature="table_service" />;
  if (!d) return <div className="empty">Loading…</div>;
  const s = d.settings;

  const setSetting = act(async body => {
    await api('/tables/settings', { method: 'PATCH', body });
    reload();
    refreshMe?.();
  });
  const add = act(async e => {
    e.preventDefault();
    const body = form.single.trim()
      ? { area: form.area, label: form.single.trim(), seats: Number(form.seats) }
      : { area: form.area, prefix: form.prefix, from: Number(form.from), to: Number(form.to), seats: Number(form.seats) };
    const r = await api('/tables/setup', { method: 'POST', body });
    toast(`${r.added} table${r.added === 1 ? '' : 's'} added`);
    setForm(f => ({ ...f, single: '', from: Number(f.to) + 1, to: Number(f.to) + 1 + (Number(f.to) - Number(f.from)) }));
    reload();
  });
  const edit = act(async (t, body, msg) => {
    await api(`/tables/setup/${t.id}`, { method: 'PATCH', body });
    if (msg) toast(msg);
    reload();
    return true;
  });
  const remove = act(async t => {
    if (!window.confirm(`Remove table ${t.label}? Its QR sticker stops working.`)) return;
    await api(`/tables/setup/${t.id}`, { method: 'DELETE' });
    reload();
  });
  const newQr = t => {
    if (window.confirm(`Make a new QR code for ${t.label}? The printed sticker stops working; print a new one.`)) edit(t, { newQr: true }, `New QR code for ${t.label}`);
  };
  const print = list => { setPrinting(list); setTimeout(() => window.print(), 400); };

  return (
    <>
      <div className="card">
        <div className="row between"><h3>Table service</h3>
          <label className="check"><input type="checkbox" checked={s.tableService} onChange={e => setSetting({ tableService: e.target.checked })} />
            {s.tableService ? 'On' : 'Off'}</label></div>
        <p className="small muted">
          Waiters take orders at the table on a phone or tablet, each round goes to the kitchen screens, and the bill
          is settled at the table or the counter. Guests can also scan the QR sticker on their table to see the menu,
          order, call the waiter and ask for the bill.
        </p>
        {s.tableService && (
          <label className="check"><input type="checkbox" checked={s.qrConfirm} onChange={e => setSetting({ qrConfirm: e.target.checked })} />
            Orders guests place from the QR code wait for a waiter to confirm them before the kitchen sees them (recommended)</label>
        )}
      </div>

      {s.tableService && (has(me, 'bookings') ? <BookingSettings /> : <div className="card mt"><h3>Table bookings</h3><Upsell feature="bookings" compact /></div>)}

      <div className="card mt">
        <div className="row between"><h3>Tables <span className="pill">{d.tables.length}</span></h3>
          {d.tables.length > 0 && <button onClick={() => print(d.tables)}>🖨 Print all QR stickers</button>}</div>
        {d.tables.length === 0 && <p className="muted">No tables yet. Add them below, e.g. T1 to T10 in "Indoor".</p>}
        {areas.map(([area, list]) => (
          <div key={area} className="mt">
            <div className="row between"><h4 style={{ margin: 0 }}>{area} <span className="small muted">{list.length} tables · {list.reduce((n, t) => n + t.seats, 0)} seats</span></h4>
              <button className="sm" onClick={() => print(list)}>Print stickers</button></div>
            <TableWrap className="t-tables"><table>
              <thead><tr><th>Table</th><th>Area</th><th>Seats</th><th>QR link</th><th><span className="sr-only">Actions</span></th></tr></thead>
              <tbody>
                {list.map(t => (
                  <tr key={t.id}>
                    <td><input key={`${t.id}-${t.label}`} defaultValue={t.label} maxLength={20} style={{ width: 90 }} aria-label={`Name of table ${t.label}`}
                      onBlur={e => { const v = e.target.value.trim(); if (v && v !== t.label) edit(t, { label: v }, `Renamed to ${v}`).then(ok => { if (!ok) e.target.value = t.label; }); }} />
                      {t.occupied && <span className="pill warn" style={{ marginLeft: 6 }}>guests</span>}</td>
                    <td><input key={`${t.id}-${t.area}`} defaultValue={t.area} maxLength={40} style={{ width: 120 }} placeholder="Area" aria-label={`Area of table ${t.label}`}
                      onBlur={e => { const v = e.target.value.trim(); if (v !== t.area) edit(t, { area: v }); }} /></td>
                    <td><input key={`${t.id}-${t.seats}`} type="number" min="1" max="50" defaultValue={t.seats} style={{ width: 64 }} aria-label={`Seats at table ${t.label}`}
                      onBlur={e => { const n = Number(e.target.value); if (Number.isInteger(n) && n >= 1 && n !== t.seats) edit(t, { seats: n }); }} /></td>
                    <td><a href={tableLink(t.qrToken)} target="_blank" rel="noreferrer" className="small">Open guest page</a></td>
                    <td className="acts">
                      <button className="sm" onClick={() => print([t])}>Sticker</button>
                      <button className="sm" onClick={() => newQr(t)} title="Use if a photo of the QR code was shared">New QR</button>
                      <button className="sm danger" onClick={() => remove(t)}>Remove</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table></TableWrap>
          </div>
        ))}

        <h3 className="mt">Add tables</h3>
        <form className="inline-form" onSubmit={add}>
          <input aria-label="Area" placeholder="Area (e.g. Indoor)" maxLength={40} value={form.area} onChange={e => setForm({ ...form, area: e.target.value })} />
          {form.single.trim() ? null : (
            <>
              <input aria-label="Name prefix" placeholder="Prefix" maxLength={10} style={{ flex: '0 0 70px' }} value={form.prefix} onChange={e => setForm({ ...form, prefix: e.target.value })} />
              <input aria-label="First number" type="number" min="0" max="9999" style={{ flex: '0 0 80px' }} value={form.from} onChange={e => setForm({ ...form, from: e.target.value })} />
              <span className="small muted">to</span>
              <input aria-label="Last number" type="number" min="0" max="9999" style={{ flex: '0 0 80px' }} value={form.to} onChange={e => setForm({ ...form, to: e.target.value })} />
            </>
          )}
          <input aria-label="Or one table name" placeholder="…or one name (e.g. Patio)" maxLength={20} style={{ flex: '0 0 170px' }} value={form.single} onChange={e => setForm({ ...form, single: e.target.value })} />
          <label className="row small nowrap" style={{ gap: 6 }}>Seats<input type="number" min="1" max="50" style={{ width: 64 }} value={form.seats} onChange={e => setForm({ ...form, seats: e.target.value })} /></label>
          <button className="primary">{form.single.trim() ? 'Add table' : `Add ${form.prefix}${form.from}–${form.prefix}${form.to}`}</button>
        </form>
        {!s.tableService && <p className="small muted mt">Table service is off, so the floor screen and the QR stickers do not work yet.</p>}
      </div>
      {printing && createPortal(<div className="print-only"><Stickers tables={printing} name={me.tenant.name} logo={me.tenant.logo} /></div>, document.body)}
    </>
  );
}

/** A sheet of A4 QR stickers, one per table. */
function Stickers({ tables, name, logo }) {
  const [codes, setCodes] = useState({});
  useEffect(() => {
    let live = true;
    Promise.all(tables.map(t => QRCode.toDataURL(tableLink(t.qrToken), { margin: 1, width: 360 }).then(u => [t.id, u])))
      .then(list => live && setCodes(Object.fromEntries(list))).catch(() => {});
    return () => { live = false; };
  }, [tables]);
  return (
    <div className="stickers">
      {tables.map(t => (
        <div className="sticker" key={t.id}>
          <div className="st-biz">{logo && <img src={logo} alt="" />}<b>{name}</b></div>
          <div className="st-table">Table {t.label}</div>
          {codes[t.id] && <img className="st-qr" src={codes[t.id]} alt="" />}
          <div className="st-help">Scan to see the menu, order,<br />call the waiter or ask for the bill</div>
        </div>
      ))}
    </div>
  );
}
