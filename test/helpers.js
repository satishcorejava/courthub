import assert from 'node:assert/strict';
import { openDb } from '../server/db.js';
import { EventHub } from '../server/events.js';
import { makePayments } from '../server/payments.js';
import { makeBilling } from '../server/billing.js';
import { Mailer } from '../server/email.js';
import { Notifier } from '../server/notifications.js';
import { createApp } from '../server/app.js';
import { seedDemo, DEMO_ACCOUNTS, DEMO_PASSWORD } from '../server/seed.js';

/** A messaging provider that records messages and can be told to fail. */
export function captureProvider() {
  const p = {
    name: 'capture',
    sent: [],
    failWith: null,
    async send(msg) {
      if (p.failWith) throw new Error(p.failWith);
      p.sent.push(msg);
      return { ref: `cap_${p.sent.length}` };
    },
  };
  return p;
}

/**
 * Starts the app on a random port with a fresh in-memory database and demo data.
 * `fetchImpl` stands in for Razorpay's API; `paymentProvider` is 'mock' (simulated) or 'none' (cash only).
 */
export async function startServer({ fetchImpl, paymentProvider = 'mock', config: overrides = {} } = {}) {
  const db = openDb(':memory:');
  await seedDemo(db, { withHistory: false });
  const hub = new EventHub();
  const messages = captureProvider();
  const notifier = new Notifier({ db, provider: messages, retryBaseMs: 0, log: { warn() {} } });
  const config = {
    jwtSecret: 'test-secret', sessionHours: 1, cookieSecure: false, paymentProvider,
    trialDays: 14, signupEnabled: true, signupPerHour: 100, billing: { provider: 'mock', graceDays: 3 }, ...overrides,
  };
  const payments = makePayments({ config, fetchImpl });
  const billing = makeBilling({ config, fetchImpl });
  const emails = captureProvider();
  const mailer = new Mailer({ db, provider: emails, from: 'CourtHub <test@courthub.test>', baseUrl: 'http://app.test', retryBaseMs: 0, log: { warn() {} } });
  const server = createApp({ db, hub, payments, notifier, billing, mailer, config }).listen(0);
  await new Promise(r => server.once('listening', r));
  const base = `http://127.0.0.1:${server.address().port}/api`;
  return {
    db, hub, notifier, messages, mailer, emails, billing, config, base, port: server.address().port,
    client: () => client(base),
    stop() {
      hub.closeAll();
      server.close();
    },
  };
}

/** Minimal API client with its own cookie jar. */
export function client(base) {
  let cookie = '';
  const call = async (method, path, body, { raw = false, headers = {} } = {}) => {
    const res = await fetch(base + path, {
      method,
      headers: { ...(body !== undefined && !raw ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { cookie } : {}), ...headers },
      body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
    });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    const data = await res.json().catch(() => null);
    return { status: res.status, data };
  };
  return {
    get: p => call('GET', p),
    post: (p, b, o) => call('POST', p, b ?? {}, o),
    patch: (p, b) => call('PATCH', p, b),
    put: (p, b) => call('PUT', p, b),
    del: p => call('DELETE', p, {}),
    login: async who => {
      const r = await call('POST', '/auth/login', { email: DEMO_ACCOUNTS[who], password: DEMO_PASSWORD });
      assert.equal(r.status, 200, `login ${who}`);
      return r.data.user;
    },
  };
}
