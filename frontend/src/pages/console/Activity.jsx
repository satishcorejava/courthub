import { useState } from 'react';
import { Link } from 'react-router';
import { useData } from '../../hooks.js';
import { ago } from '../../lib.js';
import { Title } from './Console.jsx';
import { Wait } from '../../ui.jsx';

const KINDS = { business: ['Business', 'info'], entitlement: ['Entitlement', 'ok'], limit: ['Limit', 'warn'], plan: ['Plan', 'info'], feature: ['Add-on', ''], team: ['Team', 'bad'] };

/** Change-log rows: what, who, when. Links to the business when there is one. */
export function Log({ rows, plain, error, retry }) {
  if (!rows) return <Wait error={error} retry={retry} />;
  if (!rows.length) return <p className="muted small">No changes yet.</p>;
  return (
    <ul className="cat-log">
      {rows.map(h => (
        <li key={h.id}><span className={`pill ${KINDS[h.kind]?.[1] || ''}`}>{KINDS[h.kind]?.[0] || h.kind}</span>
          <span className="grow">{h.tenantId && !plain ? <Link to={`/console/businesses/${h.tenantId}`}>{h.summary}</Link> : h.summary}</span>
          <span className="small muted" title={new Date(h.changedAt).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}>{h.changedBy} · {ago(h.changedAt)}</span></li>
      ))}
    </ul>
  );
}

export default function Activity() {
  const [kind, setKind] = useState('');
  const [d, reload, error] = useData(`/platform/activity?limit=300${kind ? `&kind=${kind}` : ''}`);
  return (
    <>
      <Title sub="Every change made from this console, and by whom" actions={(
        <select aria-label="Show" value={kind} onChange={e => setKind(e.target.value)}>
          <option value="">All changes</option>
          {Object.entries(KINDS).map(([k, [l]]) => <option key={k} value={k}>{l}</option>)}
        </select>)}>Activity log</Title>
      <section className="card"><Log rows={d?.activity} error={error} retry={reload} /></section>
    </>
  );
}
