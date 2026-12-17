import { money } from './lib.js';
import { taxRows } from './billCalc.js';

export { cartBill, computeBill, taxRows } from './billCalc.js';

/**
 * Totals block for any bill (an order or a cart's computeBill result).
 * row: (label, cents, className) => element, so each screen keeps its own markup.
 */
export function BillRows({ b, cur, row, labels = {} }) {
  const inclusive = b.taxes?.inclusive;
  const out = [row(labels.subtotal || 'Subtotal', b.subtotalCents, 'k-sub')];
  if (b.discountCents) out.push(row(labels.discount || 'Discount', -b.discountCents, 'k-disc'));
  if (b.serviceChargeCents) out.push(row(labels.serviceCharge || 'Service charge', b.serviceChargeCents, 'k-sc'));
  if (b.packagingCents) out.push(row(labels.packaging || 'Packaging', b.packagingCents, 'k-pack'));
  for (const [l, c] of taxRows(b, labels)) out.push(row(l, c, inclusive ? 'k-incl' : 'k-tax'));
  if (b.roundOffCents) out.push(row(labels.roundOff || 'Round off', b.roundOffCents, 'k-round'));
  out.push(row(labels.total || 'Total', b.totalCents, 'k-total'));
  void cur;
  return out.map((e, i) => <span key={i} style={{ display: 'contents' }}>{e}</span>);
}

/** Heading of a printed bill: GST bills show the registered name and GSTIN and say "Tax invoice". */
export function BillHead({ biz, taxes }) {
  const gst = taxes?.mode === 'gst' ? taxes : biz?.taxMode === 'gst' ? biz : null;
  return (
    <div className="r-center">
      <b className="r-biz">{biz.name}</b>
      {gst?.legalName && gst.legalName !== biz.name && <div>{gst.legalName}</div>}
      {biz.location && <div>{biz.location}</div>}
      {gst?.gstin && <div>GSTIN: {gst.gstin}</div>}
      {gst && <div className="r-inv">TAX INVOICE</div>}
    </div>
  );
}

export { money };
