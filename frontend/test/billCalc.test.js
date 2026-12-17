import assert from 'node:assert/strict';
import { test } from 'node:test';
import { computeBill, taxRows } from '../src/billCalc.js';

// The same cases as the server's TaxCalcTest: carts must show what the server will charge.
const s = (inclusive, scBp, roundOff) => ({ taxMode: 'gst', taxRateBp: 500, pricesIncludeTax: inclusive, serviceChargeBp: scBp, roundOff });

test('prices without tax add tax per rate', () => {
  const b = computeBill(s(false, 0, false), [{ amountCents: 20000, rateBp: 500 }, { amountCents: 10000, rateBp: 1800 }]);
  assert.equal(b.totalCents, 32800);
  assert.deepEqual(b.taxes.rates, [{ rateBp: 500, taxableCents: 20000, taxCents: 1000 }, { rateBp: 1800, taxableCents: 10000, taxCents: 1800 }]);
});

test('discount is shared across rates', () => {
  const b = computeBill(s(false, 0, false), [{ amountCents: 20000, rateBp: 500 }, { amountCents: 10000, rateBp: 1800 }], { discount: 3000 });
  assert.equal(b.taxCents, 2520);
  assert.equal(b.totalCents, 29520);
});

test('prices with tax keep the menu price', () => {
  const b = computeBill(s(true, 0, false), [{ amountCents: 10500, rateBp: 500 }]);
  assert.equal(b.totalCents, 10500);
  assert.deepEqual(b.taxes.rates[0], { rateBp: 500, taxableCents: 10000, taxCents: 500 });
});

test('service charge, packaging and round-off', () => {
  const b = computeBill(s(false, 1000, true), [{ amountCents: 33333, rateBp: 500 }], { serviceCharge: true, packaging: 1000 });
  assert.equal(b.serviceChargeCents, 3333);
  assert.equal(b.totalCents % 100, 0);
  assert.equal(b.subtotalCents - b.discountCents + b.serviceChargeCents + b.packagingCents + b.taxCents + b.roundOffCents, b.totalCents);
});

test('GST bills split each rate into CGST and SGST', () => {
  const b = computeBill(s(false, 0, false), [{ amountCents: 10001, rateBp: 500 }]);
  const rows = taxRows(b);
  assert.deepEqual(rows.map(r => r[0]), ['CGST 2.5%', 'SGST 2.5%']);
  assert.equal(rows[0][1] + rows[1][1], b.taxCents);
  assert.deepEqual(taxRows({ taxCents: 50 }), [['Tax', 50]], 'old bills have one tax line');
});
