-- Table reservations: taken by staff (phone, walk-in) or by guests on the online booking page.
-- status: requested (online, waiting for the business to confirm), booked, seated (guests arrived: the table's bill
-- is order_id), cancelled, no_show. A booking holds its table from starts_at for `minutes`.

-- The business's own time zone: booking times, opening hours and reminders are local to it.
ALTER TABLE tenants ADD COLUMN time_zone TEXT NOT NULL DEFAULT 'Asia/Kolkata';

-- Online booking settings. hours: opening times per weekday, 1 = Monday … 7 = Sunday, e.g.
-- {"1": ["12:00-15:00", "19:00-23:00"], …}; a missing or empty day is closed.
ALTER TABLE tenants ADD COLUMN booking_online BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE tenants ADD COLUMN booking_confirm BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE tenants ADD COLUMN booking_hours JSONB NOT NULL DEFAULT
  '{"1":["12:00-15:00","19:00-23:00"],"2":["12:00-15:00","19:00-23:00"],"3":["12:00-15:00","19:00-23:00"],"4":["12:00-15:00","19:00-23:00"],"5":["12:00-15:00","19:00-23:00"],"6":["12:00-23:00"],"7":["12:00-23:00"]}';
ALTER TABLE tenants ADD COLUMN booking_slot_minutes INT NOT NULL DEFAULT 30 CHECK (booking_slot_minutes IN (15, 30, 60));
ALTER TABLE tenants ADD COLUMN booking_minutes INT NOT NULL DEFAULT 90 CHECK (booking_minutes BETWEEN 30 AND 360);
ALTER TABLE tenants ADD COLUMN booking_max_party INT NOT NULL DEFAULT 8 CHECK (booking_max_party BETWEEN 1 AND 50);
ALTER TABLE tenants ADD COLUMN booking_days_ahead INT NOT NULL DEFAULT 30 CHECK (booking_days_ahead BETWEEN 1 AND 180);
ALTER TABLE tenants ADD COLUMN booking_notice_minutes INT NOT NULL DEFAULT 60 CHECK (booking_notice_minutes BETWEEN 0 AND 2880);
ALTER TABLE tenants ADD COLUMN booking_reminder_minutes INT NOT NULL DEFAULT 120 CHECK (booking_reminder_minutes BETWEEN 0 AND 2880);

CREATE TABLE reservations (
  id             UUID PRIMARY KEY,
  tenant_id      UUID NOT NULL REFERENCES tenants(id),
  number         INT NOT NULL,
  guest_name     TEXT NOT NULL,
  phone          TEXT NOT NULL DEFAULT '',
  party          INT NOT NULL CHECK (party BETWEEN 1 AND 50),
  starts_at      TIMESTAMPTZ NOT NULL,
  minutes        INT NOT NULL CHECK (minutes BETWEEN 15 AND 720),
  table_id       UUID REFERENCES dining_tables(id),
  notes          TEXT NOT NULL DEFAULT '',
  status         TEXT NOT NULL CHECK (status IN ('requested','booked','seated','cancelled','no_show')),
  source         TEXT NOT NULL CHECK (source IN ('staff','online')),
  notify_channel TEXT NOT NULL DEFAULT 'none',
  token          TEXT NOT NULL UNIQUE,            -- secret in the guest's link to see or cancel the booking
  order_id       UUID REFERENCES orders(id),      -- the table's bill once the guests are seated
  created_by     UUID REFERENCES users(id),
  reminded_at    TIMESTAMPTZ,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, number)
);
CREATE INDEX reservations_tenant_start ON reservations(tenant_id, starts_at);
CREATE INDEX reservations_table_start ON reservations(table_id, starts_at);

-- Booking messages go through the same SMS / WhatsApp queue as order alerts.
ALTER TABLE notifications ALTER COLUMN order_id DROP NOT NULL;
ALTER TABLE notifications ADD COLUMN reservation_id UUID REFERENCES reservations(id);
ALTER TABLE notifications DROP CONSTRAINT notifications_event_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_event_check
  CHECK (event IN ('placed','ready','booking_requested','booking_confirmed','booking_reminder','booking_cancelled'));
ALTER TABLE notifications ADD CONSTRAINT notifications_subject CHECK ((order_id IS NULL) <> (reservation_id IS NULL));
CREATE UNIQUE INDEX notifications_reservation_event ON notifications(reservation_id, event, channel) WHERE reservation_id IS NOT NULL;
