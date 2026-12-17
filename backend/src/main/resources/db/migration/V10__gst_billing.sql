-- GST-ready bills: a tax rate per item, CGST/SGST split, prices with or without tax, service charge on table bills,
-- packaging charge on parcels, and round-off to the rupee.

-- tax_mode: 'simple' (one "Tax" line per rate) or 'gst' (Indian GST: GSTIN on the bill, CGST + SGST halves).
ALTER TABLE tenants ADD COLUMN tax_mode TEXT NOT NULL DEFAULT 'simple' CHECK (tax_mode IN ('simple', 'gst'));
ALTER TABLE tenants ADD COLUMN gstin TEXT NOT NULL DEFAULT '';
ALTER TABLE tenants ADD COLUMN legal_name TEXT NOT NULL DEFAULT '';
ALTER TABLE tenants ADD COLUMN prices_include_tax BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE tenants ADD COLUMN service_charge_bp INT NOT NULL DEFAULT 0 CHECK (service_charge_bp BETWEEN 0 AND 2000);
ALTER TABLE tenants ADD COLUMN round_off BOOLEAN NOT NULL DEFAULT FALSE;

-- NULL: the business's usual rate.
ALTER TABLE menu_items ADD COLUMN tax_rate_bp INT CHECK (tax_rate_bp BETWEEN 0 AND 5000);
ALTER TABLE menu_items ADD COLUMN packaging_cents BIGINT NOT NULL DEFAULT 0 CHECK (packaging_cents BETWEEN 0 AND 100000);

-- Each line keeps the rate and packaging it was sold with, so later menu changes never alter an old bill.
ALTER TABLE order_lines ADD COLUMN tax_rate_bp INT;
ALTER TABLE order_lines ADD COLUMN packaging_cents BIGINT NOT NULL DEFAULT 0;

ALTER TABLE orders ADD COLUMN parcel BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE orders ADD COLUMN service_charge_cents BIGINT NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN packaging_cents BIGINT NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN round_off_cents BIGINT NOT NULL DEFAULT 0;
-- The tax worked out for the bill: {"mode","inclusive","gstin","legalName","rates":[{"rateBp","taxableCents","taxCents"}]}.
-- NULL on bills from before this change (one tax line).
ALTER TABLE orders ADD COLUMN taxes JSONB;
