package com.courthub.billing;

import static com.courthub.common.Rows.camel;

import com.courthub.tenant.TenantRow;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;

/** Who changed what on the platform, in plain words: plans, add-ons, limits, businesses, entitlements and the team. */
@Service
public class PlatformLog {
  public static final List<String> KINDS = List.of("business", "entitlement", "limit", "plan", "feature", "team");
  private final JdbcClient jdbc;

  public PlatformLog(JdbcClient jdbc) {
    this.jdbc = jdbc;
  }

  /** A change to the catalogue or the team. */
  public void add(String kind, String ref, String summary, String by) {
    insert(kind, ref, null, summary, by);
  }

  /** A change to one business; its name goes in front. */
  public void add(String kind, TenantRow t, String summary, String by) {
    insert(kind, t.slug(), t.id(), t.name() + ": " + summary, by);
  }

  private void insert(String kind, String ref, UUID tenantId, String summary, String by) {
    jdbc.sql("INSERT INTO catalog_changes (id, kind, ref, tenant_id, summary, changed_by) VALUES (?, ?, ?, ?, ?, ?)")
        .params(UUID.randomUUID(), kind, ref, tenantId, summary, by).update();
  }

  /** Newest first; kind and tenant are optional filters. */
  public List<Map<String, Object>> recent(String kind, UUID tenantId, int limit) {
    return camel(jdbc.sql("""
        SELECT id, kind, ref, tenant_id, summary, changed_by, changed_at FROM catalog_changes
        WHERE (CAST(:kind AS TEXT) IS NULL OR kind = :kind) AND (CAST(:tenant AS UUID) IS NULL OR tenant_id = :tenant)
        ORDER BY changed_at DESC LIMIT :n""").param("kind", kind).param("tenant", tenantId).param("n", limit).query().listOfRows());
  }
}
