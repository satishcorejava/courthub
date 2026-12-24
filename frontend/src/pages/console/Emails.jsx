import { useState } from 'react';
import { useData } from '../../hooks.js';
import TableWrap from '../../components/TableWrap.jsx';
import { Title } from './Console.jsx';
import { Wait } from '../../ui.jsx';

/** Recent emails sent by the platform. In development the text is shown, so links can be opened from here. */
export default function Emails() {
  const [d, reload, error] = useData('/platform/emails');
  const [open, setOpen] = useState(null);
  if (!d) return <Wait error={error} retry={reload} />;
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
              <td><span className={`pill ${e.status === 'sent' ? 'ok' : e.status === 'failed' ? 'bad' : 'warn'}`}>{{ sent: 'Sent', failed: 'Failed', queued: 'Waiting', mock: 'Test' }[e.status] || e.status}</span>
                {e.error && <div className="small muted">{e.error}</div>}</td>
              <td className="small muted">{new Date(e.createdAt).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}</td>
              <td>{e.bodyText && <button className="sm" onClick={() => setOpen(e)}>Read</button>}</td>
            </tr>
          ))}
        </tbody>
      </table></TableWrap>
      {open && (
        <div className="modal" onClick={ev => ev.target === ev.currentTarget && setOpen(null)}>
          <div className="card wide-dialog">
            <h3>{open.subject}</h3>
            <p className="small muted">To {open.toEmail}</p>
            <pre className="mail-text">{open.bodyText}</pre>
            <button onClick={() => setOpen(null)}>Close</button>
          </div>
        </div>
      )}
      </div>
    </>
  );
}
