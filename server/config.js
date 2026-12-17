import path from 'node:path';
import { fileURLToPath } from 'node:url';

const env = process.env;
export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

let jwtSecret = env.JWT_SECRET;
if (!jwtSecret) {
  if (env.NODE_ENV === 'production') throw new Error('JWT_SECRET must be set in production');
  jwtSecret = 'dev-only-insecure-secret-change-me';
  console.warn('[config] JWT_SECRET not set - using an insecure development secret');
}
if (env.NODE_ENV === 'production') {
  if (!env.APP_ENCRYPTION_KEY) throw new Error('APP_ENCRYPTION_KEY must be set in production');
  if (env.PAYMENT_PROVIDER === 'mock') throw new Error('PAYMENT_PROVIDER=mock is not allowed in production');
  if (env.BILLING_PROVIDER === 'mock') throw new Error('BILLING_PROVIDER=mock is not allowed in production');
  // The mock provider writes emails (including password-reset links) to the log, so it is never used live.
  if (env.EMAIL_PROVIDER === 'mock') throw new Error('EMAIL_PROVIDER=mock is not allowed in production');
  if (!env.PUBLIC_URL) console.warn('[config] PUBLIC_URL is not set; links in emails will point to localhost');
}
if (env.BILLING_PROVIDER === 'razorpay' && !(env.BILLING_RAZORPAY_KEY_ID && env.BILLING_RAZORPAY_KEY_SECRET)) {
  throw new Error('BILLING_PROVIDER=razorpay needs BILLING_RAZORPAY_KEY_ID and BILLING_RAZORPAY_KEY_SECRET');
}

export const config = {
  port: Number(env.PORT) || 3000,
  dbPath: env.DB_PATH || path.join(ROOT, 'data', 'courthub.db'),
  jwtSecret,
  sessionHours: Number(env.SESSION_HOURS) || 12,
  cookieSecure: env.NODE_ENV === 'production',
  seedDemo: env.SEED_DEMO !== 'false',
  // 'mock' simulates card/UPI for food courts that haven't connected Razorpay (development only);
  // 'none' means those food courts can take cash only.
  paymentProvider: env.PAYMENT_PROVIDER || (env.NODE_ENV === 'production' ? 'none' : 'mock'),
  encryptionKey: env.APP_ENCRYPTION_KEY,
  awaitingPaymentMinutes: Number(env.AWAITING_PAYMENT_MINUTES) || 30,
  trialDays: env.TRIAL_DAYS === undefined ? 14 : Number(env.TRIAL_DAYS),
  // Address of this site, used for links in emails (e.g. https://app.courthub.in).
  publicUrl: env.PUBLIC_URL || `http://localhost:${Number(env.PORT) || 3000}`,
  email: {
    provider: env.EMAIL_PROVIDER || (env.NODE_ENV === 'production' ? (env.RESEND_API_KEY ? 'resend' : 'none') : 'mock'),
    from: env.EMAIL_FROM || 'CourtHub <no-reply@courthub.test>',
    resendApiKey: env.RESEND_API_KEY,
  },
  // Plan fees paid by businesses to the platform. 'razorpay' needs the platform's own Razorpay keys;
  // 'mock' simulates it (development only); 'none' switches billing off (nothing charged or locked).
  billing: {
    provider: env.BILLING_PROVIDER || (env.NODE_ENV === 'production' ? (env.BILLING_RAZORPAY_KEY_ID ? 'razorpay' : 'none') : 'mock'),
    keyId: env.BILLING_RAZORPAY_KEY_ID,
    keySecret: env.BILLING_RAZORPAY_KEY_SECRET,
    webhookSecret: env.BILLING_RAZORPAY_WEBHOOK_SECRET,
    graceDays: env.BILLING_GRACE_DAYS === undefined ? 3 : Number(env.BILLING_GRACE_DAYS),
  },
  signupEnabled: env.SIGNUP_ENABLED !== 'false',
  notifyProvider: env.NOTIFY_PROVIDER || 'mock',
  twilio: {
    accountSid: env.TWILIO_ACCOUNT_SID,
    authToken: env.TWILIO_AUTH_TOKEN,
    smsFrom: env.TWILIO_SMS_FROM,
    whatsappFrom: env.TWILIO_WHATSAPP_FROM,
    whatsappReadyContentSid: env.TWILIO_WHATSAPP_READY_CONTENT_SID,
  },
};
