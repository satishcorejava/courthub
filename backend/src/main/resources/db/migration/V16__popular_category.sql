-- Menu categories, phase 3: the automatic "Popular" section (top sellers of the last 14 days) on guest menus.
-- The owner can turn it off.
ALTER TABLE tenants ADD COLUMN popular_category BOOLEAN NOT NULL DEFAULT TRUE;
