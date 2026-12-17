import { config } from './config.js';
import { openDb } from './db.js';
import { EventHub } from './events.js';
import { makePayments } from './payments.js';
import { expireStale } from './checkout.js';
import { makeBilling } from './billing.js';
import { getEmailProvider, Mailer } from './email.js';
import { runBillingReminders } from './reminders.js';
import { getMessagingProvider } from './messaging.js';
import { Notifier } from './notifications.js';
import { createApp } from './app.js';
import { seedDemo } from './seed.js';

const db = openDb(config.dbPath);
if (config.seedDemo && (await seedDemo(db))) console.log('[seed] Demo data created (see README for demo logins)');

const hub = new EventHub();
const provider = getMessagingProvider(config);
const notifier = new Notifier({ db, provider });
notifier.start();
console.log(`[notify] SMS/WhatsApp provider: ${provider.name}`);

const payments = makePayments({ config });
console.log(`[payments] food courts without Razorpay: ${payments.devMock ? 'simulated card/UPI (development)' : 'cash only'}`);
const expiry = setInterval(() => expireStale(db, config.awaitingPaymentMinutes), 60e3);
expiry.unref();

const billing = makeBilling({ config });
console.log(`[billing] plan fees: ${billing ? billing.name : 'off (nothing charged or locked)'}`);

const emailProvider = getEmailProvider(config.email);
const mailer = new Mailer({ db, provider: emailProvider, from: config.email.from, baseUrl: config.publicUrl });
mailer.start();
console.log(`[email] provider: ${emailProvider ? emailProvider.name : 'none (emails are not sent)'}; links point to ${config.publicUrl}`);

// Trial-ending / trial-ended / ordering-paused emails, checked every hour.
const remind = () => {
  try { runBillingReminders({ db, mailer, billing, config }); } catch (err) { console.error('[reminders]', err); }
};
remind();
const reminders = setInterval(remind, 3600e3);
reminders.unref();

const app = createApp({ db, hub, payments, notifier, billing, mailer, config });
const server = app.listen(config.port, () => {
  console.log(`CourtHub running at http://localhost:${config.port}`);
});

function shutdown() {
  clearInterval(expiry);
  clearInterval(reminders);
  mailer.stop();
  notifier.stop();
  hub.closeAll();
  server.close(() => {
    db.close();
    process.exit(0);
  });
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
