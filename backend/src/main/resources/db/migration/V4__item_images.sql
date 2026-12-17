-- Menu item photos. Stored small (resized in the browser to 640×480), served with a long cache from
-- /api/public/items/{id}/image?v={image_version}; the version changes whenever the photo does.
ALTER TABLE menu_items ADD COLUMN image BYTEA;
ALTER TABLE menu_items ADD COLUMN image_type TEXT NOT NULL DEFAULT '';
ALTER TABLE menu_items ADD COLUMN image_version INT NOT NULL DEFAULT 0;
