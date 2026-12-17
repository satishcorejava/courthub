// Email templates. Each returns { subject, text, html }. All user-supplied values are escaped in HTML.

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const money = (cents, currency = 'INR') => new Intl.NumberFormat('en-IN', { style: 'currency', currency }).format(cents / 100);
const day = iso => (iso ? new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' }) : '');

/** Builds an email from paragraphs and an optional button. `lines` are plain text; the button is a link. */
function build(subject, { hello, lines, button, footer }) {
  const text = [hello, '', ...lines, ...(button ? ['', `${button.label}: ${button.url}`] : []), '', footer || '— CourtHub'].join('\n');
  const html = `<!doctype html><html><body style="margin:0;background:#f6f5f2;font-family:Segoe UI,Arial,sans-serif;color:#1d1b18">
  <div style="max-width:560px;margin:0 auto;padding:24px">
    <div style="font-weight:800;font-size:18px;margin-bottom:16px">🍽️ Court<span style="color:#d9480f">Hub</span></div>
    <div style="background:#fff;border:1px solid #e2ded6;border-radius:12px;padding:24px">
      <p style="margin-top:0">${esc(hello)}</p>
      ${lines.map(l => `<p>${esc(l)}</p>`).join('')}
      ${button ? `<p style="margin:24px 0"><a href="${esc(button.url)}" style="background:#d9480f;color:#fff;text-decoration:none;padding:12px 20px;border-radius:8px;font-weight:600;display:inline-block">${esc(button.label)}</a></p>
      <p style="font-size:12px;color:#6b665e">If the button does not work, copy this link into your browser:<br>${esc(button.url)}</p>` : ''}
    </div>
    <p style="font-size:12px;color:#6b665e;margin-top:16px">${esc(footer || 'You are receiving this because of your CourtHub account.')}</p>
  </div></body></html>`;
  return { subject, text, html };
}

export const TEMPLATES = {
  welcome: d => build(`Welcome to CourtHub, confirm your email`, {
    hello: `Hi ${d.name},`,
    lines: [
      `${d.tenantName} is set up and your ${d.trialDays}-day free trial has started.`,
      'Please confirm your email address so we can reach you about your account and billing.',
      'Next steps: add your menu, upload your logo, and place a test order from your ordering page.',
    ],
    button: { label: 'Confirm my email', url: d.link },
  }),

  verify_email: d => build('Confirm your email for CourtHub', {
    hello: `Hi ${d.name},`,
    lines: ['Please confirm this is your email address. The link works for 48 hours.'],
    button: { label: 'Confirm my email', url: d.link },
  }),

  reset_password: d => build('Reset your CourtHub password', {
    hello: `Hi ${d.name},`,
    lines: [
      'Someone (hopefully you) asked to reset the password for your CourtHub account.',
      'The link works for 1 hour and can be used once. If you did not ask for this, you can ignore this email; your password stays the same.',
    ],
    button: { label: 'Choose a new password', url: d.link },
  }),

  account_ready: d => build(`Your ${d.tenantName} account on CourtHub`, {
    hello: `Hi ${d.name},`,
    lines: [
      `An account has been created for you at ${d.tenantName}${d.role ? ` (${d.role})` : ''}.`,
      'Choose your own password to sign in. The link works for 7 days.',
    ],
    button: { label: 'Set my password', url: d.link },
  }),

  password_changed: d => build('Your CourtHub password was changed', {
    hello: `Hi ${d.name},`,
    lines: [
      `Your password was changed on ${day(d.at)}. You have been signed out on your other devices.`,
      'If this was not you, reset your password straight away and contact support.',
    ],
    button: { label: 'Reset password', url: d.forgotLink },
  }),

  subscription_started: d => build(`Subscription confirmed: ${d.planName}`, {
    hello: `Hi ${d.name},`,
    lines: [
      `Thank you! ${d.tenantName} is subscribed to the ${d.planName} plan at ${money(d.amountCents, d.currency)} per month.`,
      d.firstChargeAt ? `Your first payment will be taken on ${day(d.firstChargeAt)}, when your free trial ends.` : 'Your first payment is being processed now.',
      'You can change plan or cancel any time on the Billing tab.',
    ],
    button: { label: 'View billing', url: d.billingLink },
  }),

  payment_receipt: d => build(`Payment received: ${money(d.amountCents, d.currency)}`, {
    hello: `Hi ${d.name},`,
    lines: [
      `We received ${money(d.amountCents, d.currency)} for ${d.tenantName}'s ${d.planName} plan.`,
      `Payment ID: ${d.paymentId}. Date: ${day(d.at)}.`,
      d.periodEnd ? `Your next payment is due around ${day(d.periodEnd)}.` : '',
    ].filter(Boolean),
    button: { label: 'View payment history', url: d.billingLink },
  }),

  payment_failed: d => build('Your CourtHub payment did not go through', {
    hello: `Hi ${d.name},`,
    lines: [
      `We could not take this month's payment for ${d.tenantName}. Razorpay will try again over the next few days.`,
      'Please check that your UPI AutoPay mandate or card is active and has enough balance. Your ordering page keeps working meanwhile.',
    ],
    button: { label: 'Open billing', url: d.billingLink },
  }),

  subscription_halted: d => build('Action needed: your CourtHub subscription has stopped', {
    hello: `Hi ${d.name},`,
    lines: [
      `Repeated payments for ${d.tenantName} have failed, so the subscription has stopped.`,
      `Online ordering will pause on ${day(d.pauseAt)} unless you subscribe again.`,
    ],
    button: { label: 'Subscribe again', url: d.billingLink },
  }),

  subscription_cancelled: d => build('Your CourtHub subscription is cancelled', {
    hello: `Hi ${d.name},`,
    lines: [
      `The subscription for ${d.tenantName} is cancelled and you will not be charged again.`,
      d.until ? `Online ordering stays on until ${day(d.until)}. You can subscribe again any time before or after that.` : 'You can subscribe again any time.',
    ],
    button: { label: 'Open billing', url: d.billingLink },
  }),

  trial_ending: d => build(`Your free trial ends in ${d.days} day${d.days === 1 ? '' : 's'}`, {
    hello: `Hi ${d.name},`,
    lines: [
      `The free trial for ${d.tenantName} ends on ${day(d.trialEndsAt)}.`,
      'Subscribe now to keep taking online orders without a break. You will only be charged from the day the trial ends.',
    ],
    button: { label: 'Choose a plan', url: d.billingLink },
  }),

  trial_ended: d => build('Your free trial has ended', {
    hello: `Hi ${d.name},`,
    lines: [
      `The free trial for ${d.tenantName} ended on ${day(d.trialEndsAt)}.`,
      `Subscribe by ${day(d.pauseAt)} to keep your online ordering running.`,
    ],
    button: { label: 'Subscribe now', url: d.billingLink },
  }),

  ordering_paused: d => build('Online ordering is paused', {
    hello: `Hi ${d.name},`,
    lines: [
      `Online ordering for ${d.tenantName} is paused because there is no active subscription. Customers can still see your menu.`,
      'You can still sign in and manage everything. Subscribe and ordering turns back on straight away.',
    ],
    button: { label: 'Subscribe now', url: d.billingLink },
  }),
};

export function render(template, data) {
  const t = TEMPLATES[template];
  if (!t) throw new Error(`Unknown email template "${template}"`);
  return t(data);
}
