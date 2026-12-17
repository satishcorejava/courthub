import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cartKey, orderLine, parseKey, resolveLine } from '../src/cartLines.js';
import { cartBill } from '../src/billCalc.js';

const pizza = {
  id: 'p1', name: 'Pizza', priceCents: 20000, options: [
    { id: 'g1', name: 'Size', min: 1, max: 1, choices: [{ id: 'r', name: 'Regular', priceCents: 0 }, { id: 'l', name: 'Large', priceCents: 5000 }] },
    { id: 'g2', name: 'Extras', min: 0, max: 2, choices: [{ id: 'c', name: 'Cheese', priceCents: 2000 }] },
  ],
};
const tea = { id: 't1', name: 'Tea', priceCents: 1500 };
const byId = new Map([[pizza.id, pizza], [tea.id, tea]]);

test('the same options in any order make the same cart line', () => {
  assert.equal(cartKey('p1', ['l', 'c']), cartKey('p1', ['c', 'l']));
  assert.notEqual(cartKey('p1', ['l']), cartKey('p1', ['r']));
  assert.equal(cartKey('t1'), 't1');
  assert.deepEqual(parseKey('t1'), { itemId: 't1', choiceIds: [] });
});

test('a line is priced with its options and sent as choice ids', () => {
  const l = resolveLine(cartKey('p1', ['l', 'c']), 2, byId);
  assert.equal(l.unitPriceCents, 27000);
  assert.equal(l.options, 'Large · Cheese');
  assert.deepEqual(orderLine(l), { itemId: 'p1', qty: 2, options: ['c', 'l'] });
  assert.deepEqual(orderLine(resolveLine('t1', 1, byId)), { itemId: 't1', qty: 1 });
});

test('a removed option marks the line as stale; a removed item drops it', () => {
  assert.equal(resolveLine(cartKey('p1', ['gone']), 1, byId).ok, false);
  assert.equal(resolveLine('nope', 1, byId), null);
});

test('the bill adds option prices', () => {
  const lines = [resolveLine(cartKey('p1', ['l']), 1, byId), resolveLine('t1', 2, byId)];
  const b = cartBill({ taxRateBp: 0 }, lines);
  assert.equal(b.subtotalCents, 25000 + 3000);
});
