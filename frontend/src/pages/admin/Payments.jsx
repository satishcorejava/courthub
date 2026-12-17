import { useState } from 'react';
import { useApp } from '../../app-context.jsx';
import { useAction, useData } from '../../hooks.js';
import { api } from '../../lib.js';

/** Connects the business's own Razorpay account: customer money goes straight to the business. */
export default function Payments() {
  const { toast } = useApp();
  const [d, , error] = useData('/admin/payments');
  const [data, setData] = useState(null);
  const [form, setForm] = useState({ keyId: '', keySecret: '', webhookSecret: '' });
  const [busy, setBusy] = useState(false);
  const act = useAction();
  const p = data || d;

  const connect = act(async e => {
    e.preventDefault();
    setBusy(true);
    try {
      setData(await api('/admin/payments/razorpay', { method: 'POST', body: form }));
      setForm({ keyId: '', keySecret: '', webhookSecret: '' });
      toast('Razorpay connected. Customers can now pay by UPI and card.');
    } finally {
      setBusy(false);
    }
  });
  const disconnect = act(async () => {
    if (!window.confirm('Disconnect Razorpay? Customers will only be able to pay cash at the counter.')) return;
    setData(await api('/admin/payments/razorpay', { method: 'DELETE' }));
    toast('Razorpay disconnected');
  });

  if (error) return <div className="card empty">{error.message}</div>;
  if (!p) return <div className="empty">Loading…</div>;
  return (
    <>
      <div className="card">
        <div className="row between"><h3>Online payments</h3>
          <span className={`pill ${p.connected ? 'ok' : ''}`}>{p.connected ? 'Razorpay connected' : 'Not connected'}</span></div>
        <p className="muted">Customers pay by UPI or card through your own Razorpay account, so money settles straight to your
          bank. CourtHub never holds it. Cash at the counter always works.</p>
        <p className="small">Customers can choose: <b>{p.methods.map(m => m.toUpperCase()).join(', ')}</b></p>
        {p.devMock && !p.connected && (
          <div className="banner info small">Development mode: card and UPI use a test payment window until you connect Razorpay.</div>
        )}
        {p.connected && (
          <>
            <div className="tablewrap"><table><tbody>
              <tr><th>Key ID</th><td><code>{p.keyId}</code> {p.keyId.startsWith('rzp_test_') && <span className="pill warn">test mode</span>}</td></tr>
              <tr><th>Connected</th><td>{new Date(p.connectedAt).toLocaleString()}</td></tr>
              <tr><th>Webhook</th><td>{p.webhookSecretSet ? <span className="pill ok">secret saved</span> : <span className="pill warn">not set up</span>}</td></tr>
            </tbody></table></div>
            <button className="danger mt" onClick={disconnect}>Disconnect Razorpay</button>
          </>
        )}
      </div>

      <div className="card">
        <h3>{p.connected ? 'Replace keys' : 'Connect Razorpay'}</h3>
        <ol className="small muted">
          <li>In the Razorpay Dashboard open <b>Account &amp; Settings → API Keys</b> and generate a key. Use Test Mode keys first.</li>
          <li>Under <b>Webhooks</b>, add this URL with the events <b>payment.captured</b> and <b>order.paid</b>, and choose a secret:
            <div><code style={{ wordBreak: 'break-all' }}>{p.webhookUrl}</code></div>
            The webhook confirms payments even if a customer closes the page before returning.</li>
          <li>In <b>Payment capture</b> settings, turn on automatic capture.</li>
        </ol>
        <form className="form" style={{ maxWidth: 460 }} onSubmit={connect}>
          <label>Key ID<input required placeholder="rzp_test_…" autoComplete="off" value={form.keyId} onChange={e => setForm({ ...form, keyId: e.target.value })} /></label>
          <label>Key secret<input required type="password" autoComplete="off" value={form.keySecret} onChange={e => setForm({ ...form, keySecret: e.target.value })} /></label>
          <label>Webhook secret (recommended)<input type="password" autoComplete="off" value={form.webhookSecret} onChange={e => setForm({ ...form, webhookSecret: e.target.value })} /></label>
          <button className="primary" disabled={busy}>{busy ? 'Checking keys with Razorpay…' : 'Save and connect'}</button>
          <p className="small muted">We check the keys with Razorpay before saving. Secrets are stored encrypted and never shown again.</p>
        </form>
      </div>
    </>
  );
}
