import { useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { unreachable, useStale } from '../hooks.js';
import { api, money } from '../lib.js';
import { FormError } from '../ui.jsx';

/**
 * A counter sale waiting for UPI by a one-time QR. The QR asks for the exact amount; the screen checks every few seconds
 * and moves on by itself once the payment is confirmed. sale: { order, upi } from POST /counter/orders.
 */
export default function UpiQrSale({ sale, cur, onPaid, onCancelled, toast }) {
  const { order, upi } = sale;
  const [src, setSrc] = useState('');
  const [left, setLeft] = useState(upi.minutes * 60);
  const [busy, setBusy] = useState(false);
  const [manual, setManual] = useState(null); // UPI reference typed by staff when the payment did not confirm
  const [refused, setRefused] = useState('');
  const stale = useStale();
  const done = useRef(false);

  useEffect(() => {
    let live = true;
    if (upi.link) QRCode.toDataURL(upi.link, { margin: 1, width: 280 }).then(u => live && setSrc(u)).catch(() => setSrc(upi.imageUrl || ''));
    else setSrc(upi.imageUrl || '');
    return () => { live = false; };
  }, [upi]);

  const finish = o => {
    if (done.current) return;
    done.current = true;
    onPaid(o);
  };

  // Ask the server every 3 seconds (it checks with Razorpay); the webhook may already have confirmed it.
  useEffect(() => {
    const check = async () => {
      try {
        const r = await api(`/counter/orders/${order.id}/upi`);
        stale(false);
        if (r.order.paymentStatus === 'paid') finish(r.order);
      } catch (e) { stale(unreachable(e)); }
    };
    const t = setInterval(check, 3000);
    const c = setInterval(() => setLeft(s => Math.max(0, s - 1)), 1000);
    return () => { clearInterval(t); clearInterval(c); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [order.id]);

  const cancel = async () => {
    setBusy(true);
    try {
      const r = await api(`/counter/orders/${order.id}/upi/cancel`, { method: 'POST', body: {} });
      if (r.order.paymentStatus === 'paid') { toast('The payment came in just now'); finish(r.order); } else onCancelled();
    } catch (e) {
      toast(e.message, true);
    } finally {
      setBusy(false);
    }
  };
  const markPaid = async e => {
    e.preventDefault();
    setBusy(true);
    try {
      const r = await api(`/counter/orders/${order.id}/paid`, { method: 'PATCH', body: { paymentMethod: 'upi', paymentRef: manual } });
      finish(r.order);
    } catch (err) {
      setRefused(err.message);
    } finally {
      setBusy(false);
    }
  };
  const testPay = async () => {
    try { await api(`/counter/orders/${order.id}/upi/test-pay`, { method: 'POST', body: {} }); } catch (e) { toast(e.message, true); }
  };

  useEffect(() => {
    const k = e => { if (e.key === 'Escape' && manual == null) { e.preventDefault(); e.stopPropagation(); cancel(); } };
    window.addEventListener('keydown', k, true);
    return () => window.removeEventListener('keydown', k, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [manual]);

  const mm = String(Math.floor(left / 60)).padStart(2, '0'), ss = String(left % 60).padStart(2, '0');
  return (
    <div className="modal kept">
      <div className="card upi-wait" role="dialog" aria-label="Waiting for UPI payment">
        <div className="pay-total"><span>Scan with any UPI app · order #{order.number}</span><b>{money(order.totalCents, cur)}</b></div>
        {upi.test && <p className="pill warn">Test QR: no money moves. Use "Pay (test)" below.</p>}
        <div className="upi-wait-qr">
          {src ? <img src={src} width={240} height={240} alt={`UPI QR code for ${money(order.totalCents, cur)}`} /> : <div className="empty">Loading the QR…</div>}
        </div>
        <p className="upi-wait-status" aria-live="polite">
          {left > 0 ? <><span className="spinner" aria-hidden="true" /> Waiting for the payment… it confirms by itself. <span className="muted" aria-hidden="true">({mm}:{ss})</span></>
            : <b className="bad">The QR has expired. Cancel and take payment another way.</b>}
        </p>
        {manual != null ? (
          <form className="form" onSubmit={markPaid}>
            <label>UPI reference (UTR) from the customer's app<input autoFocus required maxLength={60} value={manual}
              onChange={e => setManual(e.target.value)} /></label>
            <FormError>{refused}</FormError>
            <div className="row">
            <button type="button" className="ghost" onClick={() => setManual(null)}>Back</button>
            <button className="primary" disabled={busy}>Mark paid</button></div>
          </form>
        ) : (
          <div className="row between">
            <button onClick={cancel} disabled={busy}>Cancel · pay another way <kbd>Esc</kbd></button>
            {upi.test && <button className="primary" onClick={testPay}>Pay (test)</button>}
            <button className="ghost sm" onClick={() => setManual('')} title="Only after checking the money arrived in your bank or Razorpay">Paid but not showing?</button>
          </div>
        )}
      </div>
    </div>
  );
}
