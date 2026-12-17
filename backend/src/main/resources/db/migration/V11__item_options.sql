-- Sizes and add-ons. An item has option groups ("Size": pick 1, required; "Extras": pick up to 3); each choice adds
-- its price to the item's (0 for the base size). The kitchen and the bill show the chosen options with the item.
CREATE TABLE item_option_groups (
  id          UUID PRIMARY KEY,
  tenant_id   UUID NOT NULL REFERENCES tenants(id),
  item_id     UUID NOT NULL REFERENCES menu_items(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  min_choices INT NOT NULL DEFAULT 0 CHECK (min_choices BETWEEN 0 AND 20),
  max_choices INT NOT NULL DEFAULT 1 CHECK (max_choices BETWEEN 1 AND 20),
  sort        INT NOT NULL DEFAULT 0,
  CHECK (min_choices <= max_choices)
);
CREATE INDEX item_option_groups_item ON item_option_groups(item_id, sort);

CREATE TABLE item_option_choices (
  id           UUID PRIMARY KEY,
  group_id     UUID NOT NULL REFERENCES item_option_groups(id) ON DELETE CASCADE,
  name         TEXT NOT NULL,
  price_cents  BIGINT NOT NULL DEFAULT 0 CHECK (price_cents BETWEEN 0 AND 10000000),
  is_available BOOLEAN NOT NULL DEFAULT TRUE,
  sort         INT NOT NULL DEFAULT 0
);
CREATE INDEX item_option_choices_group ON item_option_choices(group_id, sort);

-- What was chosen, as sold ("Large · Extra cheese"); unit_price_cents already includes the choices.
ALTER TABLE order_lines ADD COLUMN options TEXT NOT NULL DEFAULT '';
