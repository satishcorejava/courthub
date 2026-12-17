// Map database rows (snake_case, 0/1 booleans) to API objects (camelCase, real booleans).
export const tenantOut = t => ({
  id: t.id, slug: t.slug, name: t.name, location: t.location, planId: t.plan_id,
  status: t.status, taxRateBp: t.tax_rate_bp, currency: t.currency, createdAt: t.created_at,
  phoneCountryCode: t.phone_country_code, smsEnabled: !!t.sms_enabled, whatsappEnabled: !!t.whatsapp_enabled,
  notifyOnPlaced: !!t.notify_on_placed,
  businessType: t.business_type, brandColor: t.brand_color, logo: t.logo_data, tagline: t.tagline, customDomain: t.custom_domain || '',
  trialEndsAt: t.trial_ends_at || null, signupSource: t.signup_source,
  billingStatus: t.billing_status, currentPeriodEnd: t.current_period_end || null,
});

/** Branding a customer-facing page needs. `whiteLabel` hides "Powered by CourtHub". */
export function brandOut(db, t) {
  const plan = db.prepare('SELECT white_label FROM plans WHERE id = ?').get(t.plan_id);
  return {
    slug: t.slug, name: t.name, location: t.location, businessType: t.business_type,
    color: t.brand_color, logo: t.logo_data, tagline: t.tagline, whiteLabel: !!plan?.white_label,
  };
}

export const publicTenantOut = t => ({
  slug: t.slug, name: t.name, location: t.location, taxRateBp: t.tax_rate_bp, currency: t.currency,
  businessType: t.business_type, tagline: t.tagline, logo: t.logo_data, color: t.brand_color,
});
export const stallOut = s => ({ id: s.id, name: s.name, emoji: s.emoji, cuisine: s.cuisine, isOpen: !!s.is_open });
export const itemOut = i => ({
  id: i.id, stallId: i.stall_id, name: i.name, description: i.description,
  priceCents: i.price_cents, isVeg: !!i.is_veg, isAvailable: !!i.is_available,
});
export const userOut = u => ({
  id: u.id, email: u.email, name: u.name, role: u.role, tenantId: u.tenant_id,
  stallId: u.stall_id, isActive: !!u.is_active, createdAt: u.created_at, emailVerified: !!u.email_verified_at,
});
export const planOut = p => ({
  id: p.id, name: p.name, priceCents: p.price_cents, currency: p.currency, maxStalls: p.max_stalls, notifications: !!p.notifications,
  whiteLabel: !!p.white_label, features: JSON.parse(p.features),
});
