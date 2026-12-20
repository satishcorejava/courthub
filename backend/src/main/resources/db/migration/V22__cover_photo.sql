-- A business's cover photo, shown across the top of its ordering page.
-- Kept apart from tenants so the many SELECT * FROM tenants reads don't carry the image.
CREATE TABLE tenant_covers (
  tenant_id  UUID PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  image      BYTEA NOT NULL,
  image_type TEXT NOT NULL,
  -- Part of the public link (?v=), so browsers can cache each photo for good.
  version    BIGINT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
