-- Item numbers for classic counter billing (type 105 on the keypad). Unique within a business among items
-- still on the menu. Existing items are numbered at startup by ItemCodes (stall 1 → 101, 102…; stall 2 → 201…).
ALTER TABLE menu_items ADD COLUMN code INT;
CREATE UNIQUE INDEX menu_items_code ON menu_items(tenant_id, code) WHERE NOT archived AND code IS NOT NULL;
