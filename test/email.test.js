import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { startServer } from './helpers.js';
import { resendEmail } from '../server/email.js';
import { runBillingReminders } from '../server/reminders.js';
import { applyBillingEvent } from '../server/billing.js';

let app;
before(async () => { app = await startServer(); });
after(() => app.stop());
beforeEach(async () => {
  await app.mailer.kick();
  app.emails.sent.length = 0;
  app.emails.failWith = null;
});

let n = 0;
const DAY = 86400e3;
const sent = async () => { await app.mailer.kick(); return app.emails.sent; };
const to = async addr => (await sent()).filter(m => m.to === addr);
const linkIn = (mail, kind) => mail.text.match(new RegExp(`http://app\\.test/#/${kind}/([A-Za-z0-9_-]+)`))?.[1];

async function signup(extra = {}) {
  n++;
  const c = app.client();
  const body = { businessType: 'restaurant', name: `Mail Test ${n}`, slug: `mail-test-${n}`, planId: 'solo', ownerName: 'Ria', email: `ria${n}@mailtest.test`, password: 'password123', ...extra };
  const r = await c.post('/signup', body);
  assert.equal(r.status, 201);
  return { c, body, tenant: r.data.tenant };
}

test('sign-up sends a welcome email with a working, one-time confirmation link', async () => {
  const { c, body } = await signup();
  const [mail] = await to(body.email);
  assert.match(mail.subject, /Welcome to CourtHub/);
  assert.match(mail.text, /14-day free trial/);
  assert.match(mail.html, /Confirm my email/);
  assert.equal((await c.get('/auth/me')).data.user.emailVerified, false);

  const token = linkIn(mail, 'verify');
  assert.ok(token);
  const v = await app.client().post('/auth/verify', { token });
  assert.equal(v.status, 200);
  assert.equal((await c.get('/auth/me')).data.user.emailVerified, true);
  assert.equal((await app.client().post('/auth/verify', { token })).status, 400, 'link works once');
  assert.equal((await c.post('/auth/resend-verification', {})).status, 409, 'already confirmed');
});

test('forgot password: same answer for unknown emails; reset link works once and signs out other devices', async () => {
  const { c: oldSession, body } = await signup();
  await sent();
  app.emails.sent.length = 0;

  const unknown = await app.client().post('/auth/forgot', { email: 'nobody@nowhere.test' });
  assert.equal(unknown.status, 200);
  assert.equal((await sent()).length, 0, 'no email, but the same reply');

  assert.equal((await app.client().post('/auth/forgot', { email: body.email })).status, 200);
  const [mail] = await to(body.email);
  assert.match(mail.subject, /Reset your CourtHub password/);
  const token = linkIn(mail, 'reset');

  const reset = app.client();
  assert.equal((await reset.post('/auth/reset', { token, password: 'short' })).status, 400);
  const ok = await reset.post('/auth/reset', { token, password: 'brand-new-pass' });
  assert.equal(ok.status, 200, 'a too-short password does not use up the link');
  assert.equal((await reset.get('/auth/me')).status, 200, 'signed in after reset');
  assert.equal((await oldSession.get('/auth/me')).status, 401, 'old sessions are signed out');
  assert.equal((await app.client().post('/auth/login', { email: body.email, password: body.password })).status, 401);
  assert.equal((await app.client().post('/auth/login', { email: body.email, password: 'brand-new-pass' })).status, 200);
  assert.equal((await app.client().post('/auth/reset', { token, password: 'another-pass-1' })).status, 400, 'link works once');
  assert.ok((await to(body.email)).some(m => /password was changed/.test(m.subject)), 'security notice sent');
});

test('reset links expire after an hour, and a new reset cancels older links', async () => {
  const { body } = await signup();
  await app.client().post('/auth/forgot', { email: body.email });
  await app.client().post('/auth/forgot', { email: body.email });
  const links = (await to(body.email)).filter(m => /Reset/.test(m.subject)).map(m => linkIn(m, 'reset'));
  app.db.prepare("UPDATE auth_tokens SET expires_at = ? WHERE token_hash = ?")
    .run(new Date(Date.now() - 1000).toISOString(), crypto.createHash('sha256').update(links[0]).digest('hex'));
  assert.equal((await app.client().post('/auth/reset', { token: links[0], password: 'password456' })).status, 400, 'expired');
  assert.equal((await app.client().post('/auth/reset', { token: links[1], password: 'password456' })).status, 200);
  assert.equal((await app.client().post('/auth/reset', { token: 'made-up-token', password: 'password456' })).status, 400);
});

test('change password needs the current one and keeps this device signed in', async () => {
  const { c, body } = await signup();
  const other = app.client();
  await other.post('/auth/login', { email: body.email, password: body.password });
  assert.equal((await c.post('/auth/change-password', { currentPassword: 'wrong-one', newPassword: 'password999' })).status, 400);
  assert.equal((await c.post('/auth/change-password', { currentPassword: body.password, newPassword: 'password999' })).status, 200);
  assert.equal((await c.get('/auth/me')).status, 200);
  assert.equal((await other.get('/auth/me')).status, 401);
});

test('owners added by the platform and staff added by an owner get a "set your password" invitation', async () => {
  const p = app.client();
  await p.login('platform');
  const created = await p.post('/platform/tenants', {
    businessType: 'restaurant', name: 'Invite Diner', slug: 'invite-diner', planId: 'solo', adminName: 'Ivy', adminEmail: 'ivy@invitediner.test',
  });
  assert.equal(created.status, 201, 'no password needed');
  const [invite] = await to('ivy@invitediner.test');
  assert.match(invite.subject, /Your Invite Diner account/);
  const ivy = app.client();
  assert.equal((await ivy.post('/auth/reset', { token: linkIn(invite, 'reset'), password: 'ivy-password' })).status, 200);
  assert.equal((await ivy.get('/auth/me')).data.user.emailVerified, true, 'setting the password proves the email');

  const staff = await ivy.post('/admin/users', { name: 'Sam', email: 'sam@invitediner.test', role: 'stall_staff', stallId: (await ivy.get('/admin/stalls')).data.stalls[0].id });
  assert.equal(staff.status, 201);
  const [sInvite] = await to('sam@invitediner.test');
  assert.match(sInvite.text, /kitchen screen for Kitchen/);
  const sam = app.client();
  assert.equal((await sam.post('/auth/reset', { token: linkIn(sInvite, 'reset'), password: 'sam-password' })).status, 200);
  assert.equal((await sam.get('/kitchen/stalls')).status, 200);
});

test('billing emails: started, receipt (once per payment), failed, halted, cancelled', async () => {
  const { c, body, tenant } = await signup();
  b: {
    await c.post('/billing/subscribe', { planId: 'solo' });
    await c.post('/billing/confirm', { mockResult: 'success' });
  }
  let mails = await to(body.email);
  assert.ok(mails.some(m => /Subscription confirmed: Solo Restaurant/.test(m.subject) && /first payment will be taken on/.test(m.text)));

  const sub = app.db.prepare('SELECT razorpay_subscription_id AS s FROM tenants WHERE id = ?').get(tenant.id).s;
  const ev = (event, extra = {}) => applyBillingEvent(app.db, { event, subscriptionId: sub, currentEnd: null, payment: null, ...extra }, { mailer: app.mailer });
  const payment = { id: 'pay_mail_1', amountCents: 299900, currency: 'INR' };
  ev('subscription.charged', { payment });
  ev('subscription.charged', { payment });
  ev('subscription.activated'); // same subscription: no second "confirmed" email
  ev('subscription.pending');
  ev('subscription.halted');
  ev('subscription.cancelled');
  mails = await to(body.email);
  const count = re => mails.filter(m => re.test(m.subject)).length;
  assert.equal(count(/Payment received: ₹2,999/), 1);
  assert.equal(count(/Subscription confirmed/), 1);
  assert.equal(count(/did not go through/), 1);
  assert.equal(count(/subscription has stopped/), 1);
  assert.equal(count(/is cancelled/), 1);
  assert.match(mails.find(m => /Payment received/.test(m.subject)).text, /pay_mail_1/);
});

test('trial reminders go out once each: ending soon, ended, ordering paused', async () => {
  const { body, tenant } = await signup();
  await sent();
  const setEnd = ms => app.db.prepare('UPDATE tenants SET trial_ends_at = ? WHERE id = ?').run(new Date(Date.now() + ms).toISOString(), tenant.id);
  const run = () => runBillingReminders({ db: app.db, mailer: app.mailer, billing: app.billing, config: app.config });

  setEnd(2 * DAY);
  run(); run();
  setEnd(-1 * DAY);
  run(); run();
  setEnd(-5 * DAY);
  run(); run();
  const subjects = (await to(body.email)).map(m => m.subject);
  assert.equal(subjects.filter(s => /trial ends in 2 days/.test(s)).length, 1);
  assert.equal(subjects.filter(s => /trial has ended/.test(s)).length, 1);
  assert.equal(subjects.filter(s => /Online ordering is paused/.test(s)).length, 1);
});

test('failed sends are retried, then marked failed', async () => {
  app.emails.failWith = 'mail server down';
  const { body } = await signup();
  for (let i = 0; i < 3; i++) await app.mailer.kick();
  const row = app.db.prepare('SELECT * FROM emails WHERE to_email = ?').get(body.email);
  assert.equal(row.status, 'failed');
  assert.equal(row.attempts, 3);
  assert.equal(row.error, 'mail server down');
});

test('platform email log', async () => {
  const p = app.client();
  await p.login('platform');
  const r = await p.get('/platform/emails');
  assert.equal(r.status, 200);
  assert.ok(r.data.emails.length > 0);
  assert.equal(r.data.showBodies, false, 'bodies (with sign-in links) hidden unless email is in development mode');
  assert.equal(r.data.emails[0].text, undefined);
  const owner = app.client();
  await owner.login('metroAdmin');
  assert.equal((await owner.get('/platform/emails')).status, 403);
});

test('Resend provider sends the right request', async () => {
  const calls = [];
  const fetchImpl = async (url, opts) => {
    calls.push({ url, opts });
    return new Response(JSON.stringify({ id: 'email_123' }), { status: 200 });
  };
  const r = resendEmail({ apiKey: 're_test', fetchImpl });
  assert.equal((await r.send({ from: 'A <a@x.test>', to: 'b@x.test', subject: 'Hi', text: 't', html: '<p>h</p>' })).ref, 'email_123');
  assert.equal(calls[0].url, 'https://api.resend.com/emails');
  assert.equal(calls[0].opts.headers.Authorization, 'Bearer re_test');
  assert.deepEqual(JSON.parse(calls[0].opts.body), { from: 'A <a@x.test>', to: ['b@x.test'], subject: 'Hi', text: 't', html: '<p>h</p>' });
  const bad = resendEmail({ apiKey: 're_test', fetchImpl: async () => new Response(JSON.stringify({ message: 'Invalid from' }), { status: 422 }) });
  await assert.rejects(bad.send({ from: 'x', to: 'y', subject: 's', text: 't', html: 'h' }), /Resend 422: Invalid from/);
});
