import { test } from 'node:test';
import assert from 'node:assert/strict';
import { KINDS, suggestCategory, TEMPLATES } from '../src/menuKinds.js';

const kind = name => suggestCategory(name)?.kind.key;

test('dish names suggest the right kind of section', () => {
  assert.equal(kind('Gulab jamun'), 'desserts');
  assert.equal(kind('Masala dosa'), 'tiffins', 'a dosa, not a curry');
  assert.equal(kind('Paneer Tikka'), 'starters', 'a tikka, not a paneer curry');
  assert.equal(kind('Paneer Butter Masala'), 'mains');
  assert.equal(kind('Chicken Biryani'), 'rice');
  assert.equal(kind('Veg Fried Rice'), 'chinese');
  assert.equal(kind('Mango Lassi'), 'beverages');
  assert.equal(kind('Lemon Rice'), 'rice', 'lemon alone is not a drink');
  assert.equal(kind('Butter Naan'), 'breads');
  assert.equal(kind('Chicken 65'), 'starters');
  assert.equal(kind('Classic Burger'), 'burgers');
  assert.equal(kind('Xyz'), undefined);
  assert.equal(suggestCategory('Do'), null, 'too short to guess');
});

test('the owner’s own category of that kind is preferred', () => {
  const cats = [{ id: 'a', name: 'South Indian' }, { id: 'b', name: 'Sweets & Mithai' }, { id: 'c', name: 'Cool drinks' }];
  assert.equal(suggestCategory('Rava Dosa', cats).existing.id, 'a');
  assert.equal(suggestCategory('Rasmalai', cats).existing.id, 'b');
  assert.equal(suggestCategory('Cold Coffee', cats).existing.id, 'c');
  assert.equal(suggestCategory('Butter Naan', cats).existing, null, 'no breads category yet: offer to make one');
});

test('every template item is recognised as its own kind', () => {
  for (const t of TEMPLATES) {
    assert.ok(t.items.length >= 5 && t.items.every(i => i.typical > 0), t.name);
    if (!KINDS.some(k => k.key === t.key)) continue;
    const off = t.items.filter(i => kind(i.name) !== t.key && !(t.key === 'rice' && kind(i.name) === 'chinese'));
    assert.deepEqual(off.map(i => `${i.name}→${kind(i.name)}`), [], t.name);
  }
});
