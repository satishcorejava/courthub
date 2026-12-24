import { useState } from 'react';
import { Link } from 'react-router';
import { useData } from '../../hooks.js';
import BusinessFeatures from '../PlatformFeatures.jsx';
import { Title } from './Console.jsx';
import Icon from '../../components/Icon.jsx';
import { Wait } from '../../ui.jsx';

const FROM = { plan: [<Icon key="i" name="check" />, 'In plan'], paid: ['₹', 'Paid add-on'], free: ['F', 'Free'], legacy: ['K', 'Kept free'], trial: ['T', 'Trial'], none: ['–', 'Off'] };
const day = iso => new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });

/** Who can use what: every business against every feature. A cell opens that business's entitlements. */
export default function Entitlements() {
  const [d, reload, error] = useData('/platform/entitlements');
  const [q, setQ] = useState('');
  const [only, setOnly] = useState('');
  const [open, setOpen] = useState(null);
  if (!d) return <Wait error={error} retry={reload} />;
  const needle = q.trim().toLowerCase();
  const rows = d.tenants.filter(t => (!needle || t.name.toLowerCase().includes(needle)) && (!only || t.on[only]));
  const asked = (t, k) => d.requests.some(r => r.tenantId === t.id && r.feature === k);

  return (
    <>
      <Title sub="What each business can use, and where it comes from. Choose one to change it.">Entitlements</Title>
      <div className="con-filters">
        <input type="search" aria-label="Find a business" placeholder="Find a business" value={q} onChange={e => setQ(e.target.value)} />
        <select aria-label="Businesses with" value={only} onChange={e => setOnly(e.target.value)}><option value="">With any feature</option>
          {d.features.map(f => <option key={f.key} value={f.key}>With {f.name}</option>)}</select>
      </div>
      <div className="card">
        <ul className="ent-key" aria-label="Key">{Object.entries(FROM).map(([k, [s, l]]) => <li key={k}><span className={`ent ${k}`} aria-hidden="true">{s}</span>{l}</li>)}</ul>
        {rows.length === 0 ? <div className="empty">No business matches.</div> : (
          <div className="tablewrap ent-wrap"><table className="ent-table">
            <thead><tr><th scope="col">Business</th>{d.features.map(f => <th key={f.key} scope="col"><span aria-hidden="true">{f.icon}</span><span className="ent-name">{f.name}</span></th>)}</tr></thead>
            <tbody>
              {rows.map(t => (
                <tr key={t.id}><th scope="row"><Link to={`/console/businesses/${t.id}`}>{t.name}</Link><span className="small muted">{t.planName}{t.status === 'active' ? '' : ' · suspended'}</span></th>
                  {d.features.map(f => {
                    const e = t.on[f.key], src = e?.source || 'none';
                    const say = `${f.name}: ${FROM[src][1]}${e?.until ? ` until ${day(e.until)}` : ''}${asked(t, f.key) ? ', asked for' : ''}`;
                    return <td key={f.key} className={src === 'none' && !asked(t, f.key) ? 'off' : ''}><button className={`ent ${src}${asked(t, f.key) ? ' asked' : ''}`} title={say} aria-label={`${t.name}, ${say}`}
                      onClick={() => setOpen({ tenantId: t.id, focus: f.key, edit: src === 'none' })}><span className="ent-ico" aria-hidden="true">{f.icon} {f.name}</span><span>{FROM[src][0]}</span></button></td>;
                  })}</tr>
              ))}
            </tbody>
          </table></div>
        )}
      </div>
      {open && <BusinessFeatures {...open} onClose={() => setOpen(null)} onChanged={reload} />}
    </>
  );
}
