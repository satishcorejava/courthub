/**
 * Hourly job: emails owners before their trial ends, when it ends, and when online ordering pauses.
 * Each email has a dedupe key tied to the trial end date, so running the job again never re-sends,
 * but extending a trial (new end date) gives fresh reminders.
 */
const DAY = 86400e3;

export function runBillingReminders({ db, mailer, billing, config }) {
  if (!billing || !mailer) return 0;
  const grace = (config.billing?.graceDays ?? 3) * DAY;
  const at = Date.now();
  let queued = 0;
  const send = (t, template, data, key) => {
    mailer.toOwners(t, template, data, { dedupeKey: key });
    queued++;
  };

  for (const t of db.prepare(`SELECT * FROM tenants WHERE status = 'active' AND billing_status = 'trialing' AND trial_ends_at IS NOT NULL`).all()) {
    const end = Date.parse(t.trial_ends_at);
    if (end > at && end - at <= 3 * DAY) {
      send(t, 'trial_ending', { trialEndsAt: t.trial_ends_at, days: Math.ceil((end - at) / DAY) }, `trial_ending:${t.id}:${t.trial_ends_at}`);
    } else if (end <= at && at < end + grace) {
      send(t, 'trial_ended', { trialEndsAt: t.trial_ends_at, pauseAt: new Date(end + grace).toISOString() }, `trial_ended:${t.id}:${t.trial_ends_at}`);
    } else if (at >= end + grace) {
      send(t, 'ordering_paused', {}, `paused:${t.id}:trial:${t.trial_ends_at}`);
    }
  }

  for (const t of db.prepare(`SELECT * FROM tenants WHERE status = 'active' AND billing_status IN ('halted', 'cancelled')`).all()) {
    const pausedAt = t.billing_status === 'halted'
      ? Date.parse(t.billing_updated_at || 0) + grace
      : Date.parse(t.current_period_end || t.trial_ends_at || 0);
    if (pausedAt && at >= pausedAt) send(t, 'ordering_paused', {}, `paused:${t.id}:${t.billing_status}:${t.billing_updated_at}`);
  }
  return queued;
}
