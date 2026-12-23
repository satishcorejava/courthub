import { useState } from 'react';
import { useData } from '../../hooks.js';
import TableWrap from '../../components/TableWrap.jsx';
import { Title } from './Console.jsx';

/** Recent emails sent by the platform. In development the text is shown, so links can be opened from here. */
export default function Emails() {
  const [d] = useData('/platform/emails');
  const [open, setOpen] = useState(null);
  if (!d) return <div className="empty">Loading…</div>;
  return (
    <>
      <Title sub={d.provider === 'mock' ? 'The last 100. Test mode: nothing is really sent, so you can read each one here.' : `The last 100, sent with ${d.provider}`}>Emails</Title>
      <div className="card">
      <TableWrap><table>
        <thead><tr><th>To</th><th>Subject</th><th>Business</th><th>Status</th><th>When</th><th><span className="sr-only">Actions</span></th></tr></thead>
        <tbody>
          {d.emails.length === 0 && <tr><td colSpan={6} className="muted">No emails yet</td></tr>}
          {d.emails.map(e => (
            <tr key={e.id}>
              <td>{e.toEmail}</td><td>{e.subject}</td><td className="small">{e.tenantName || '—'}</td>
              <td><span className={`pill ${e.status === 'sent' ? 'ok' : e.status === 'failed' ? 'bad' : 'warn'}`}>{e.status}</span>
                {e.error && <div className="small muted">{e.error}</div>}</td>
              <td className="small muted">{new Date(e.createdAt).toLocaleString()}</td>
              <td>{e.bodyText && <button className="sm" onClick={() => setOpen(e)}>Read</button>}</td>
            </tr>
          ))}
        </tbody>
      </table></TableWrap>
      {open && (
        <div className="modal" onClick={ev => ev.target === ev.currentTarget && setOpen(null)}>
          <div className="card" style={{ maxWidth: 620 }}>
            <h3>{open.subject}</h3>
            <p className="small muted">To {open.toEmail}</p>
            <pre style={{ whiteSpace: 'pre-wrap', fontFamily: 'inherit' }}>{open.bodyText}</pre>
            <button onClick={() => setOpen(null)}>Close</button>
          </div>
        </div>
      )}
      </div>
    </>
  );
}
