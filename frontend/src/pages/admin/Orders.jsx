import { useApp, useLive } from '../../app-context.jsx';
import { useAction, useData } from '../../hooks.js';
import { ago, api, money, STATUS_LABEL, STATUS_PILL, terms } from '../../lib.js';
import TableWrap from '../../components/TableWrap.jsx';
import { ask, Wait } from '../../ui.jsx';

const PAY = { awaiting: ['Paying online', 'warn'], pending: ['Not paid', 'warn'], paid: ['Paid', 'ok'], refunded: ['Refunded', 'bad'], expired: ['Never paid', ''] };

export default function Orders() {
  const { me, toast } = useApp();
  const cur = me.tenant.currency;
  const [d, reload, error] = useData('/admin/orders?limit=100');
  useLive('/api/kitchen/events', { order: reload, resync: reload });
  const act = useAction();

  const setPayment = act(async (o, status) => {
    const online = o.paymentMethod !== 'cash' && o.paymentProvider === 'razorpay';
    if (status === 'refunded' && !await ask(online
      ? `Refund ${money(o.totalCents, cur)} for order #${o.number} through Razorpay? The money goes back to the customer's account.`
      : `Record a refund of ${money(o.totalCents, cur)} for order #${o.number}?`, 'Refund')) return;
    if (status === 'paid' && !await ask(`Received ${money(o.totalCents, cur)} in cash for order #${o.number}?`, 'Yes, received', { danger: false })) return;
    await api(`/admin/orders/${o.id}/payment`, { method: 'PATCH', body: { status } });
    toast(status === 'refunded' ? 'Refunded' : 'Marked as paid');
    reload();
  });

  if (!d) return <Wait error={error} retry={reload} />;
  return (
    <div className="card"><h3>Recent orders</h3>
      <TableWrap className="t-orders"><table>
        <thead><tr><th>#</th><th>Customer</th><th>{terms(me.tenant.businessType).Stalls}</th><th>Payment</th><th className="num">Total</th><th>Status</th><th>Placed</th><th><span className="sr-only">Actions</span></th></tr></thead>
        <tbody>
          {d.orders.length === 0 && <tr><td colSpan={8} className="muted">No orders yet</td></tr>}
          {d.orders.map(o => (
            <tr key={o.id}>
              <td><b>{o.number}</b></td>
              <td>{o.customerName}{o.customerPhone && <div className="small muted">{o.customerPhone}</div>}</td>
              <td>{o.tickets.map(t => <div key={t.id} className="small">{t.stallName}</div>)}</td>
              <td>{o.paymentMethod.toUpperCase()} <span className={`pill ${PAY[o.paymentStatus][1]}`}>{PAY[o.paymentStatus][0]}</span></td>
              <td className="num">{money(o.totalCents, cur)}</td>
              <td><span className={`pill ${STATUS_PILL[o.status]}`}>{STATUS_LABEL[o.status] || o.status}</span></td>
              <td className="small muted">{ago(o.createdAt)}</td>
              <td>
                {o.paymentStatus === 'pending' && <button className="sm" onClick={() => setPayment(o, 'paid')}>Cash received</button>}
                {o.paymentStatus === 'paid' && <button className="sm danger" onClick={() => setPayment(o, 'refunded')}>Refund</button>}
              </td>
            </tr>
          ))}
        </tbody>
      </table></TableWrap>
    </div>
  );
}
