import test from 'node:test';
import assert from 'node:assert/strict';
import { pageTitle } from '../src/titles.js';

test('the tab names the screen and the business', () => {
  assert.equal(pageTitle('/staff/menu', "Sindu's"), "Menu · Sindu's");
  assert.equal(pageTitle('/console/plans'), 'Plans · CourtHub Console');
  assert.equal(pageTitle('/console'), 'CourtHub Console');
  assert.equal(pageTitle('/c/metro-mall', 'Metro Mall'), 'Metro Mall');
  assert.equal(pageTitle('/'), 'CourtHub');
  assert.equal(pageTitle('/staff/unknown', 'X'), 'X');
});
