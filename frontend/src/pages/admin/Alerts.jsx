import { useApp } from '../../app-context.jsx';
import { useAction, useData } from '../../hooks.js';
import { ago, api } from '../../lib.js';
import { Upsell } from '../../features.jsx';
import TableWrap from '../../components/TableWrap.jsx';
import { Wait } from '../../ui.jsx';

const STATUS = { sent: ['Sent', 'ok'], failed: ['Failed', 'bad'], queued: ['Waiting', 'warn'] };

/** SMS / WhatsApp messages to customers: settings and the recent message log. */
export default function Alerts() {
  const { toast } = useApp();
  const [d, reload, error] = useData('/admin/notifications');
  const act = useAction();

  const save = act(async patch => { await api('/admin/notifications/settings', { method: 'PATCH', body: patch }); reload(); toast('Saved'); });
  const retry = act(async n => {
    const r = await api(`/admin/notifications/${n.id}/retry`, { method: 'POST' });
    toast(r.notification.status === 'sent' ? 'Sent' : `Still failing: ${r.notification.error}`, r.notification.status !== 'sent');
    reload();
  });

  if (!d) return <Wait error={error} retry={reload} />;
  if (!d.included) {
    return <Upsell feature="notifications" />;
  }
  return (
    <>
      <div className="card">
        <h3>SMS &amp; WhatsApp alerts</h3>
        <p className="muted">Customers can ask for a message when they order. They get one when every part of their order is ready.</p>
        {d.provider === 'mock' && <div className="banner info small">Development mode: messages are written to the server log instead of being sent.</div>}
        {d.provider === 'none' && <div className="banner warn small">The platform has not set up a messaging provider yet, so messages will not be sent.</div>}
        <div className="form narrow">
          <label className="check"><input type="checkbox" checked={d.whatsappEnabled} onChange={e => save({ whatsappEnabled: e.target.checked })} /> Offer WhatsApp messages</label>
          <label className="check"><input type="checkbox" checked={d.smsEnabled} onChange={e => save({ smsEnabled: e.target.checked })} /> Offer SMS (text messages)</label>
          <label className="check"><input type="checkbox" checked={d.notifyOnPlaced} onChange={e => save({ notifyOnPlaced: e.target.checked })} /> Also confirm when the order is received</label>
          <label>Country code for local numbers
            <input defaultValue={d.phoneCountryCode} maxLength={5} style={{ maxWidth: 120 }} onBlur={e => e.target.value !== d.phoneCountryCode && save({ phoneCountryCode: e.target.value })} />
          </label>
        </div>
      </div>

      <div className="card">
        <div className="row between"><h3>Recent messages</h3>
          <span className="small muted">Last 30 days: {d.counts.sent} sent · {d.counts.failed} failed · {d.counts.queued} waiting</span></div>
        <TableWrap><table>
          <thead><tr><th>Order</th><th>Message</th><th>To</th><th>Status</th><th>When</th><th><span className="sr-only">Actions</span></th></tr></thead>
          <tbody>
            {d.recent.length === 0 && <tr><td colSpan={6} className="muted">No messages yet</td></tr>}
            {d.recent.map(n => (
              <tr key={n.id}>
                <td><b>{n.bookingNumber != null ? `Booking R${n.bookingNumber}` : `#${n.number}`}</b></td>
                <td>{n.channel === 'whatsapp' ? 'WhatsApp' : 'SMS'} · {({ ready: 'ready', placed: 'received', booking_requested: 'booking request', booking_confirmed: 'booking confirmed', booking_reminder: 'booking reminder', booking_cancelled: 'booking cancelled' })[n.event] || n.event}</td>
                <td>{n.toPhone}</td>
                <td><span className={`pill ${STATUS[n.status]?.[1]}`}>{STATUS[n.status]?.[0] || n.status}</span>{n.error && <div className="small muted">{n.error}</div>}</td>
                <td className="small muted">{ago(n.createdAt)}</td>
                <td>{n.status === 'failed' && <button className="sm" onClick={() => retry(n)}>Retry</button>}</td>
              </tr>
            ))}
          </tbody>
        </table></TableWrap>
      </div>
    </>
  );
}
