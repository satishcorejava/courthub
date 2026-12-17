-- Counter billing: a Cashier role, sales taken at the counter, and what the closing report needs.
ALTER TABLE users DROP CONSTRAINT users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('platform_admin','court_admin','stall_staff','cashier'));

-- source: 'online' (customer's phone) or 'counter' (billed by staff, paid on the spot)
ALTER TABLE orders ADD COLUMN source TEXT NOT NULL DEFAULT 'online' CHECK (source IN ('online','counter'));
ALTER TABLE orders ADD COLUMN cash_tendered_cents BIGINT;            -- cash handed over, for the change on the receipt
ALTER TABLE orders ADD COLUMN taken_by UUID REFERENCES users(id);    -- who took the money at the counter
ALTER TABLE orders ADD COLUMN refunded_at TIMESTAMPTZ;
CREATE INDEX orders_tenant_paid ON orders(tenant_id, paid_at);

-- The business's UPI ID (e.g. sindus@okaxis): the counter shows a QR code for the exact amount.
ALTER TABLE tenants ADD COLUMN upi_id TEXT NOT NULL DEFAULT '';
