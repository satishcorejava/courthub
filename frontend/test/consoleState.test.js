import test from 'node:test';
import assert from 'node:assert/strict';
import { daysTo, needsAttention, stateOf } from '../src/pages/console/state.js';

const now = Date.parse('2026-12-23T10:00:00Z');
const at = d => new Date(now + d * 86400000).toISOString();

test('a suspended business shows as suspended whatever its billing says', () => {
  assert.equal(stateOf({ status: 'suspended', billingStatus: 'past_due' }, now), 'suspended');
});

test('trials: running, ended, and subscribed before the end', () => {
  assert.equal(stateOf({ status: 'active', billingStatus: 'trialing', trialEndsAt: at(3) }, now), 'trial');
  assert.equal(stateOf({ status: 'active', billingStatus: 'trialing', trialEndsAt: at(-1) }, now), 'ended');
  assert.equal(stateOf({ status: 'active', billingStatus: 'authenticated', trialEndsAt: at(3) }, now), 'active');
  assert.equal(stateOf({ status: 'active', billingStatus: 'manual' }, now), 'active');
});

test('attention list: failed payments, then ended trials, then trials ending within 5 days', () => {
  const t = (name, billingStatus, trialEndsAt, status = 'active') => ({ name, billingStatus, trialEndsAt, status });
  const list = needsAttention([t('later', 'trialing', at(9)), t('soon', 'trialing', at(2)), t('over', 'trialing', at(-2)), t('unpaid', 'past_due'),
    t('fine', 'active'), t('off', 'past_due', null, 'suspended')], now);
  assert.deepEqual(list.map(x => x.tenant.name), ['unpaid', 'over', 'soon']);
  assert.equal(list[2].why, 'Free trial ends in 2 days');
  assert.equal(daysTo(at(1), now), 1);
});
