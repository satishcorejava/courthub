-- Menu categories, phase 2: when and where a category shows, and its photo or colour.
--   channels: where it is offered: any of online (the ordering page), kiosk, table (QR at the table and the Floor), counter.
--   hours:    NULL = all day, every day; else {"days":[1..7 (Mon=1)], "times":[{"from":"07:00","to":"11:00"}, …]}
--             in the business's time zone. Guests do not see it outside those hours; staff see it greyed and can still sell it.
--   color:    a #rrggbb tile colour; image: a photo, served at /api/public/categories/{id}/image?v={image_version}.
ALTER TABLE menu_categories ADD COLUMN channels JSONB NOT NULL DEFAULT '["online","kiosk","table","counter"]';
ALTER TABLE menu_categories ADD COLUMN hours JSONB;
ALTER TABLE menu_categories ADD COLUMN color TEXT;
ALTER TABLE menu_categories ADD COLUMN image BYTEA;
ALTER TABLE menu_categories ADD COLUMN image_type TEXT NOT NULL DEFAULT '';
ALTER TABLE menu_categories ADD COLUMN image_version INT NOT NULL DEFAULT 0;
