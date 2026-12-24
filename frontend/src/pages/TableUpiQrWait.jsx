import { useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { unreachable, useStale } from '../hooks.js';
import { api, money } from '../lib.js';
import { FormError } from '../ui.jsx';

/**
 * A table bill's UPI part waiting to be paid by a one-time QR. The screen checks every few seconds; once paid, the bill
 * settles by itself (onSettled gets the receipt). If the bill changed meanwhile the money counts as received (onReceived).
 * qr: the view from POST /tables/seatings/{id}/upi-qr.
 */
export default function TableUpiQrWait({ qr, number, cur, onSettled, onReceived, onCancelled, toast }) {
  const [src, setSrc] = useState('');
  const [left, setLeft] = useState(qr.secondsLeft);
  const [busy, setBusy] = useState(false);
  const [manual, setManual] = useState(null); // UPI reference typed by staff when the payment did not confirm
  const [refused, setRefused] = useState('');
  const stale = useStale();
  const done = useRef(false);

  useEffect(() => {
    let live = true;
    if (qr.link) QRCode.toDataURL(qr.link, { margin: 1, width: 280 }).then(u => live && setSrc(u)).catch(() => setSrc(qr.imageUrl || ''));
    else setSrc(qr.imageUrl || '');
    return () => { live = false; };
  }, [qr.link, qr.imageUrl]);

  const handle = v => {
    if (done.current) return true;
    if (v.status === 'settled') { done.current = true; onSettled(v); return true; }
    if (v.status === 'paid') { done.current = true; onReceived(v); return true; }
    return false;
  };

  useEffect(() => {
    const check = async () => {
      try { const v = (await api(`/tables/upi-qrs/${qr.id}`)).upiQr; stale(false); handle(v); } catch (e) { stale(unreachable(e)); }
    };
    const t = setInterval(check, 3000);
    const c = setInterval(() => setLeft(s => Math.max(0, s - 1)), 1000);
    return () => { clearInterval(t); clearInterval(c); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [qr.id]);

  const cancel = async () => {
    setBusy(true);
    try {
      const v = (await api(`/tables/upi-qrs/${qr.id}/cancel`, { method: 'POST', body: {} })).upiQr;
      if (handle(v)) toast('The payment came in just now');
      else { done.current = true; onCancelled(); }
    } catch (e) {
      toast(e.message, true);
    } finally {
      setBusy(false);
    }
  };
  // The guests show a completed payment that never confirmed: close the QR, then settle with their UPI reference.
  const markPaid = async e => {
    e.preventDefault();
    setBusy(true);
    try {
      const v = (await api(`/tables/upi-qrs/${qr.id}/cancel`, { method: 'POST', body: {} })).upiQr;
      if (handle(v)) return;
      const r = await api(`/tables/seatings/${qr.orderId}/settle`, { method: 'POST', body: {
        payments: [...(qr.otherParts || []), { method: 'upi', amountCents: qr.amountCents, ref: manual }],
        cashTenderedCents: qr.cashTenderedCents ?? undefined,
      } });
      done.current = true;
      onSettled(r);
    } catch (err) {
      setRefused(err.message);
    } finally {
      setBusy(false);
    }
  };
  const testPay = async () => {
    try { await api(`/tables/upi-qrs/${qr.id}/test-pay`, { method: 'POST', body: {} }); } catch (e) { toast(e.message, true); }
  };

  useEffect(() => {
    const k = e => { if (e.key === 'Escape' && manual == null) { e.preventDefault(); e.stopPropagation(); cancel(); } };
    window.addEventListener('keydown', k, true);
    return () => window.removeEventListener('keydown', k, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [manual]);

  const others = qr.otherParts || [];
  const mm = String(Math.floor(left / 60)).padStart(2, '0'), ss = String(left % 60).padStart(2, '0');
  return (
    <div className="modal kept">
      <div className="card upi-wait" role="dialog" aria-label="Waiting for UPI payment">
        <div className="pay-total"><span>Scan with any UPI app · bill #{number}</span><b>{money(qr.amountCents, cur)}</b></div>
        {others.length > 0 && (
          <p className="small muted">The rest of the bill ({money(qr.billCents, cur)}): {others.map(p => `${money(p.amountCents, cur)} ${p.method}`).join(', ')}.
            It settles once the UPI arrives.</p>
        )}
        {qr.test && <p className="pill warn">Test QR: no money moves. Use "Pay (test)" below.</p>}
        <div className="upi-wait-qr">
          {src ? <img src={src} width={240} height={240} alt={`UPI QR code for ${money(qr.amountCents, cur)}`} /> : <div className="empty">Loading the QR…</div>}
        </div>
        <p className="upi-wait-status" aria-live="polite">
          {left > 0 ? <><span className="spinner" aria-hidden="true" /> Waiting for the payment… the bill settles by itself. <span className="muted" aria-hidden="true">({mm}:{ss})</span></>
            : <b className="bad">The QR has expired. Cancel and take payment another way.</b>}
        </p>
        {manual != null ? (
          <form className="form" onSubmit={markPaid}>
            <label>UPI reference (UTR) from the guest's app<input autoFocus required maxLength={60} value={manual}
              onChange={e => setManual(e.target.value)} /></label>
            <FormError>{refused}</FormError>
            <div className="row">
            <button type="button" className="ghost" onClick={() => setManual(null)}>Back</button>
            <button className="primary" disabled={busy}>Settle as paid</button></div>
          </form>
        ) : (
          <div className="row between">
            <button onClick={cancel} disabled={busy}>Cancel · pay another way <kbd>Esc</kbd></button>
            {qr.test && <button className="primary" onClick={testPay}>Pay (test)</button>}
            <button className="ghost sm" onClick={() => setManual('')} title="Only after checking the money arrived in your bank or Razorpay">Paid but not showing?</button>
          </div>
        )}
      </div>
    </div>
  );
}
