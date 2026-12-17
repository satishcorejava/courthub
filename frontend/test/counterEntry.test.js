import { test } from 'node:test';
import assert from 'node:assert/strict';
import { keyFromKeyboard, parseEntry, pressKey } from '../src/counterEntry.js';

const type = keys => keys.reduce(pressKey, '');

test('typing an item number', () => {
  assert.equal(type(['1', '0', '5']), '105');
  assert.deepEqual(parseEntry('105'), { qty: 1, code: '105', qtyTyped: false });
  assert.equal(type(['0', '7']), '7', 'no leading zero');
  assert.equal(type(['1', '2', '3', '4', '5', '6']), '12345', 'at most 5 digits');
  assert.equal(type(['1', '0', '5', 'back']), '10');
  assert.equal(type(['1', '0', 'clear']), '');
});

test('quantity times item number', () => {
  const e = type(['3', '*', '1', '0', '5']);
  assert.equal(e, '3*105');
  assert.deepEqual(parseEntry(e), { qty: 3, code: '105', qtyTyped: true });
  assert.equal(type(['*']), '', 'no quantity sign before a number');
  assert.equal(type(['3', '*', '*']), '3*', 'only one quantity sign');
  assert.equal(parseEntry(type(['9', '9', '*', '1'])).qty, 20, 'quantity capped at 20');
  assert.deepEqual(parseEntry('3*'), { qty: 3, code: '', qtyTyped: true });
});

test('keyboard keys', () => {
  const k = (key, mods = {}) => keyFromKeyboard({ key, ...mods });
  assert.equal(k('7'), '7');
  assert.equal(k('*'), '*');
  assert.equal(k('x'), '*');
  assert.equal(k('Enter'), 'enter');
  assert.equal(k('Escape'), 'clear');
  assert.equal(k('Backspace'), 'back');
  assert.equal(k('a'), null);
  assert.equal(k('F9'), 'pay');
  assert.equal(k('/'), 'search');
  assert.equal(k('5', { ctrlKey: true }), null, 'leaves shortcuts alone');
});
