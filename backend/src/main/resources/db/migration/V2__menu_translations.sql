-- Menu names and descriptions in Indian languages.
-- translations: {"te": {"name": "...", "description": "..."}, "ta": {...}, "hi": {...}, "kn": {...}}
-- English (name, description) stays the main text: kitchens, orders and receipts use it.
ALTER TABLE menu_items ADD COLUMN translations JSONB NOT NULL DEFAULT '{}';

-- Languages a business offers on its ordering page besides English, comma-separated codes (e.g. 'te,hi').
ALTER TABLE tenants ADD COLUMN menu_languages TEXT NOT NULL DEFAULT '';
