// How a business stands, worked out from its status, billing and trial.
export const STATES = {
  suspended: ['Suspended', 'bad'], payment: ['Payment problem', 'bad'], ended: ['Trial ended', 'warn'], cancelled: ['Cancelled', 'warn'],
  trial: ['On trial', 'info'], active: ['Active', 'ok'],
};

export function stateOf(t, now = Date.now()) {
  if (t.status !== 'active') return 'suspended';
  if (['past_due', 'halted'].includes(t.billingStatus)) return 'payment';
  if (t.billingStatus === 'cancelled') return 'cancelled';
  if (t.billingStatus === 'trialing' && t.trialEndsAt) return new Date(t.trialEndsAt).getTime() > now ? 'trial' : 'ended';
  return 'active';
}

export const daysTo = (iso, now = Date.now()) => Math.ceil((new Date(iso).getTime() - now) / 86400000);

/** Businesses that need someone to look at them, most urgent first: [{ tenant, why }]. */
export function needsAttention(tenants, now = Date.now()) {
  const rank = { payment: 0, ended: 1, trial: 2 };
  return tenants.map(t => ({ tenant: t, state: stateOf(t, now) }))
    .filter(x => x.state in rank && (x.state !== 'trial' || daysTo(x.tenant.trialEndsAt, now) <= 5))
    .sort((a, b) => rank[a.state] - rank[b.state])
    .map(x => {
      const n = x.state === 'trial' ? daysTo(x.tenant.trialEndsAt, now) : 0;
      return { ...x, why: x.state === 'payment' ? 'Subscription payment failed' : x.state === 'ended' ? 'Free trial has ended without a subscription' : `Free trial ends in ${n} day${n === 1 ? '' : 's'}` };
    });
}
