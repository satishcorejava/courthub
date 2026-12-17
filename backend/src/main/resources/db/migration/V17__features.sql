-- Plans and add-ons, phase 1.
--   features:        what can be sold on its own. Anything not listed here (ordering page, counter, kitchen…) is
--                    part of every plan.
--   plan_features:   what each plan includes.
--   feature_grants:  a feature switched on for one business outside its plan: paid (with the payment's reference),
--                    free (pilots, goodwill) or legacy (kept from before add-ons existed). A grant is live while
--                    starts_at <= now < ends_at (no ends_at = no end) and it has not been stopped (ended_at).
--   feature_requests: an owner asking for a feature; handled when the platform turns it on.
CREATE TABLE features (
  key               TEXT PRIMARY KEY,
  name              TEXT NOT NULL,
  blurb             TEXT NOT NULL,
  icon              TEXT NOT NULL DEFAULT '',
  price_cents       BIGINT NOT NULL,
  requires          TEXT NOT NULL DEFAULT '',
  sort              INT NOT NULL
);

CREATE TABLE plan_features (
  plan_id   TEXT NOT NULL REFERENCES plans(id) ON DELETE CASCADE,
  feature   TEXT NOT NULL REFERENCES features(key) ON DELETE CASCADE,
  PRIMARY KEY (plan_id, feature)
);

CREATE TABLE feature_grants (
  id            UUID PRIMARY KEY,
  tenant_id     UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  feature       TEXT NOT NULL REFERENCES features(key) ON DELETE CASCADE,
  kind          TEXT NOT NULL CHECK (kind IN ('paid', 'free', 'legacy')),
  starts_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  ends_at       TIMESTAMPTZ,
  months        INT,
  amount_cents  BIGINT,
  reference     TEXT NOT NULL DEFAULT '',
  note          TEXT NOT NULL DEFAULT '',
  created_by    TEXT NOT NULL DEFAULT '',
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  ended_at      TIMESTAMPTZ,
  ended_by      TEXT NOT NULL DEFAULT '',
  ended_reason  TEXT NOT NULL DEFAULT ''
);
CREATE INDEX feature_grants_tenant ON feature_grants (tenant_id, feature);

CREATE TABLE feature_requests (
  id            UUID PRIMARY KEY,
  tenant_id     UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  feature       TEXT NOT NULL REFERENCES features(key) ON DELETE CASCADE,
  requested_by  TEXT NOT NULL DEFAULT '',
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  handled_at    TIMESTAMPTZ
);
CREATE UNIQUE INDEX feature_requests_open ON feature_requests (tenant_id, feature) WHERE handled_at IS NULL;

INSERT INTO features (key, name, blurb, icon, price_cents, requires, sort) VALUES
  ('table_service',  'Table service',            'A floor plan, waiters taking rounds, QR codes on tables and split bills.', '🍽️', 79900, '', 1),
  ('kiosk',          'Self-order kiosk',         'Guests order and pay on a tablet at the entrance; orders go straight to the kitchen.', '📱', 99900, '', 2),
  ('bookings',       'Table bookings',           'Guests book a table from your page, get reminders, and you seat them in one tap.', '📅', 49900, 'table_service', 3),
  ('upi_qr',         'UPI that confirms itself', 'Show a UPI QR at the counter or table; the bill is marked paid by itself when the money arrives.', '🔳', 39900, 'razorpay', 4),
  ('item_options',   'Sizes and add-ons',        'Half or full, extra cheese, spice level: choices with their own prices on any item.', '🧀', 29900, '', 5),
  ('cash_shifts',    'Cash drawer shifts',       'Open and close the drawer with a count, record cash in and out, and see every difference.', '💵', 29900, '', 6),
  ('menu_languages', 'Menu languages',           'Show your menu in Hindi, Tamil, Telugu and more, and let guests switch.', '🌐', 29900, '', 7),
  ('smart_menu',     'Smart menu',               'Breakfast-only or kiosk-only categories, photo tiles, an automatic Popular section and ready-made templates.', '✨', 39900, '', 8),
  ('notifications',  'SMS and WhatsApp alerts',  'Tell guests by SMS or WhatsApp when their order is ready.', '💬', 49900, '', 9),
  ('white_label',    'Your own brand and web address', 'Your logo and colours everywhere, no CourtHub branding, and your own domain.', '🏷️', 149900, '', 10);

INSERT INTO plan_features (plan_id, feature) VALUES
  ('solo', 'table_service'), ('solo', 'item_options'), ('solo', 'notifications'), ('solo', 'white_label'),
  ('pro', 'table_service'), ('pro', 'kiosk'), ('pro', 'bookings'), ('pro', 'upi_qr'), ('pro', 'item_options'),
  ('pro', 'cash_shifts'), ('pro', 'menu_languages'), ('pro', 'smart_menu'), ('pro', 'notifications');
INSERT INTO plan_features (plan_id, feature) SELECT 'enterprise', key FROM features;

-- Is a feature on for a business? Keys that are not sellable features are part of every plan.
CREATE FUNCTION has_feature(t UUID, f TEXT) RETURNS BOOLEAN LANGUAGE sql STABLE AS $$
  SELECT NOT EXISTS (SELECT 1 FROM features WHERE key = f)
      OR EXISTS (SELECT 1 FROM tenants tt JOIN plan_features pf ON pf.plan_id = tt.plan_id AND pf.feature = f WHERE tt.id = t)
      OR EXISTS (SELECT 1 FROM feature_grants g WHERE g.tenant_id = t AND g.feature = f AND g.ended_at IS NULL
                   AND g.starts_at <= now() AND (g.ends_at IS NULL OR g.ends_at > now()))
$$;

-- Nobody loses a feature they already use on the day add-ons start.
INSERT INTO feature_grants (id, tenant_id, feature, kind, note, created_by)
SELECT gen_random_uuid(), u.tenant_id, u.feature, 'legacy', 'Kept from before add-ons started', 'system'
FROM (
  SELECT id AS tenant_id, 'table_service' AS feature FROM tenants WHERE COALESCE(table_service, business_type = 'restaurant')
  UNION SELECT DISTINCT tenant_id, 'kiosk' FROM orders WHERE source = 'kiosk'
  UNION SELECT id, 'bookings' FROM tenants WHERE booking_online
  UNION SELECT DISTINCT tenant_id, 'bookings' FROM reservations
  UNION SELECT id, 'upi_qr' FROM tenants WHERE razorpay_key_id IS NOT NULL AND razorpay_key_id <> ''
  UNION SELECT DISTINCT tenant_id, 'upi_qr' FROM table_upi_qrs
  UNION SELECT DISTINCT tenant_id, 'item_options' FROM item_option_groups
  UNION SELECT DISTINCT tenant_id, 'cash_shifts' FROM shifts
  UNION SELECT id, 'menu_languages' FROM tenants WHERE menu_languages <> ''
  UNION SELECT DISTINCT tenant_id, 'smart_menu' FROM menu_categories
        WHERE jsonb_array_length(channels) < 4 OR hours IS NOT NULL OR color IS NOT NULL OR image IS NOT NULL
) u
WHERE NOT has_feature(u.tenant_id, u.feature);
