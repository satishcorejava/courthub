/**
 * The bill calculation, the same as the server's (backend tax/TaxService.compute), for carts before an order is placed.
 * settings: { taxRateBp, taxMode, pricesIncludeTax, serviceChargeBp, roundOff }.
 * lines: [{ amountCents, rateBp }]; the server's figures are the ones charged.
 */
export function computeBill(settings, lines, { discount = 0, serviceCharge = false, packaging = 0 } = {}) {
  const s = settings || {};
  const usual = s.taxRateBp ?? 0;
  const subtotal = lines.reduce((a, l) => a + l.amountCents, 0);
  discount = Math.max(0, Math.min(discount, subtotal));
  const gross = new Map();
  for (const l of lines) gross.set(l.rateBp ?? usual, (gross.get(l.rateBp ?? usual) || 0) + l.amountCents);
  const keys = [...gross.keys()].sort((a, b) => a - b);
  let left = discount;
  keys.forEach((r, i) => {
    const share = i === keys.length - 1 ? left : subtotal === 0 ? 0 : Math.floor((discount * gross.get(r)) / subtotal);
    gross.set(r, gross.get(r) - share);
    left -= share;
  });
  const sc = serviceCharge && s.serviceChargeBp > 0 ? Math.round(((subtotal - discount) * s.serviceChargeBp) / 10000) : 0;
  if (sc + packaging > 0) gross.set(usual, (gross.get(usual) || 0) + sc + packaging);
  const rates = [];
  let tax = 0;
  let charged = 0;
  for (const r of [...gross.keys()].sort((a, b) => a - b)) {
    const g = gross.get(r);
    if (!g) continue;
    const taxable = s.pricesIncludeTax ? Math.round((g * 10000) / (10000 + r)) : g;
    const t = s.pricesIncludeTax ? g - taxable : Math.round((g * r) / 10000);
    rates.push({ rateBp: r, taxableCents: taxable, taxCents: t });
    tax += t;
    charged += taxable + t;
  }
  const roundOff = s.roundOff ? Math.round(charged / 100) * 100 - charged : 0;
  return {
    subtotalCents: subtotal, discountCents: discount, serviceChargeCents: sc, packagingCents: packaging, taxCents: tax,
    roundOffCents: roundOff, totalCents: charged + roundOff,
    taxes: { mode: s.taxMode || 'simple', inclusive: !!s.pricesIncludeTax, rates },
  };
}

/** A cart's bill: lines are [{ item, qty }] with item.priceCents, item.taxRateBp, item.packagingCents. */
export function cartBill(settings, lines, { parcel = false, serviceCharge = false } = {}) {
  const packaging = parcel ? lines.reduce((a, l) => a + (l.item.packagingCents || 0) * l.qty, 0) : 0;
  return computeBill(settings, lines.map(l => ({ amountCents: (l.unitPriceCents ?? l.item.priceCents) * l.qty, rateBp: l.item.taxRateBp })),
    { packaging, serviceCharge });
}

const pct = bp => `${+(bp / 100).toFixed(2)}%`;

/**
 * The tax lines of a bill: one per rate ("Tax 5%"), or CGST and SGST halves for GST bills. Bills from before per-rate
 * tax have no breakdown and show one "Tax" line.
 */
export function taxRows(b, labels = {}) {
  const t = b.taxes;
  if (!t || !t.rates) return b.taxCents ? [[labels.tax || 'Tax', b.taxCents]] : [];
  const incl = t.inclusive ? ` ${labels.incl || '(incl.)'}` : '';
  const rows = [];
  for (const r of t.rates) {
    if (t.mode === 'gst') {
      if (r.rateBp === 0) continue;
      const c = Math.floor(r.taxCents / 2);
      rows.push([`CGST ${pct(r.rateBp / 2)}${incl}`, c], [`SGST ${pct(r.rateBp / 2)}${incl}`, r.taxCents - c]);
    } else if (r.taxCents || r.rateBp) {
      rows.push([`${labels.tax || 'Tax'} ${pct(r.rateBp)}${incl}`, r.taxCents]);
    }
  }
  return rows;
}

