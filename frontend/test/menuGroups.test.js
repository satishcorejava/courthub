import { test } from 'node:test';
import assert from 'node:assert/strict';
import { categoryName, groupByCategory, matchesMenu, moved } from '../src/menuGroups.js';

const cats = [{ id: 'a', name: 'Starters', translations: { hi: { name: 'स्टार्टर' } } }, { id: 'b', name: 'Mains' }, { id: 'c', name: 'Empty' }];
const items = [{ id: 1, categoryId: 'a' }, { id: 2, categoryId: 'b' }, { id: 3, categoryId: 'a' }, { id: 4, categoryId: 'zzz' }];

test('groups items by category in category order, keeping item order; empty categories are left out', () => {
  const g = groupByCategory(items, cats);
  assert.deepEqual(g.map(x => x.id), ['a', 'b', 'more']);
  assert.deepEqual(g[0].items.map(i => i.id), [1, 3]);
  assert.deepEqual(g[2].items.map(i => i.id), [4], 'unknown categories go under More');
});

test('no categories at all: one group with everything', () => {
  assert.deepEqual(groupByCategory(items).map(g => g.items.length), [4]);
});

test('category names in the guest language, else English', () => {
  assert.equal(categoryName(cats[0], 'hi'), 'स्टार्टर');
  assert.equal(categoryName(cats[0], 'te'), 'Starters');
  assert.equal(categoryName(cats[1], 'hi'), 'Mains');
});

test('moving an id up, down or to a place', () => {
  const ids = ['a', 'b', 'c', 'd'];
  assert.deepEqual(moved(ids, 'c', -1), ['a', 'c', 'b', 'd']);
  assert.deepEqual(moved(ids, 'a', -1), ids, 'already first');
  assert.deepEqual(moved(ids, 'a', 1), ['b', 'a', 'c', 'd']);
  assert.deepEqual(moved(ids, 'd', 0, 0), ['d', 'a', 'b', 'c'], 'dragged to the top');
  assert.deepEqual(moved(ids, 'x', 1), ids, 'unknown id');
});

import { clock, hoursText } from '../src/menuGroups.js';

test('category hours in a few words', () => {
  assert.equal(clock('07:00'), '7 am');
  assert.equal(clock('19:30'), '7:30 pm');
  assert.equal(clock('00:15'), '12:15 am');
  assert.equal(hoursText(null), '');
  assert.equal(hoursText({ days: [1, 2, 3, 4, 5], times: [{ from: '07:00', to: '11:00' }] }), 'Mon–Fri · 7–11 am');
  assert.equal(hoursText({ days: [1, 2, 3, 4, 5, 6, 7], times: [{ from: '11:30', to: '15:00' }, { from: '22:00', to: '02:00' }] }),
    'Daily · 11:30 am–3 pm, 10 pm–2 am');
  assert.equal(hoursText({ days: [6, 7], times: [{ from: '08:00', to: '12:00' }] }), 'Sat–Sun · 8 am–12 pm');
  assert.equal(hoursText({ days: [1, 3], times: [{ from: '08:00', to: '09:00' }] }), 'Mon, Wed · 8–9 am');
});

test('the automatic Popular section lists its items first; they stay in their own sections too', () => {
  const g = groupByCategory(items, [{ id: 'popular', auto: true, itemIds: [3, 2, 99] }, ...cats]);
  assert.deepEqual(g.map(x => x.id), ['popular', 'a', 'b', 'more']);
  assert.deepEqual(g[0].items.map(i => i.id), [3, 2], 'in its own order; unknown ids skipped');
  assert.deepEqual(g[1].items.map(i => i.id), [1, 3]);
  assert.equal(categoryName({ auto: true, name: 'Popular' }, 'hi', k => `t:${k}`), 't:popular');
});

test('menu search: every word must match the dish, its translation or its stall', () => {
  const dish = { name: 'Paneer Butter Masala', description: 'Rich gravy', translations: { te: { name: 'పనీర్ బటర్ మసాలా' } } };
  assert.ok(matchesMenu(dish, '', 'en'));
  assert.ok(matchesMenu(dish, '  butter PANEER ', 'en'));
  assert.ok(matchesMenu(dish, 'పనీర్', 'te'));
  assert.ok(matchesMenu(dish, 'spice paneer', 'en', 'Spice Route'));
  assert.ok(!matchesMenu(dish, 'paneer pizza', 'en'));
});
