package com.courthub.billing;

import static com.courthub.common.Rows.obj;

import com.courthub.common.ApiException;
import com.courthub.email.Mailer;
import com.courthub.tenant.TenantRow;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;

/**
 * Usage limits. Each plan sets how many stalls, staff accounts, tables, menu items and SMS/WhatsApp messages a month
 * a business may have (no value: no limit); the platform can set a different limit for one business. Limits stop
 * adding more; nothing that already exists is removed.
 */
@Service
public class Limits {
  public record Kind(String key, String column, String label, String unit, String countSql) {}

  public static final List<Kind> KINDS = List.of(
      new Kind("stalls", "max_stalls", "Stalls or kitchen stations", "stalls", "SELECT COUNT(*) FROM stalls WHERE tenant_id = ? AND NOT archived"),
      new Kind("staff", "max_staff", "Staff accounts", "staff accounts", "SELECT COUNT(*) FROM users WHERE tenant_id = ? AND is_active"),
      new Kind("tables", "max_tables", "Tables", "tables", "SELECT COUNT(*) FROM dining_tables WHERE tenant_id = ? AND NOT archived"),
      new Kind("items", "max_items", "Menu items", "menu items", "SELECT COUNT(*) FROM menu_items WHERE tenant_id = ? AND NOT archived"),
      new Kind("messages", "max_messages", "SMS and WhatsApp this month", "messages a month",
          "SELECT COUNT(*) FROM notifications WHERE tenant_id = ? AND created_at >= ?"));
  public static final List<String> KEYS = KINDS.stream().map(Kind::key).toList();

  private static final ZoneId ZONE = ZoneId.of("Asia/Kolkata");
  private final JdbcClient jdbc;
  private final Mailer mailer;

  public Limits(JdbcClient jdbc, Mailer mailer) {
    this.jdbc = jdbc;
    this.mailer = mailer;
  }

  public static Kind kind(String key) {
    return KINDS.stream().filter(k -> k.key().equals(key)).findFirst().orElseThrow(() -> ApiException.notFound("Limit"));
  }

  private static java.time.OffsetDateTime monthStart() {
    return LocalDate.now(ZONE).withDayOfMonth(1).atStartOfDay(ZONE).toOffsetDateTime();
  }

  public int used(UUID tenantId, String key) {
    Kind k = kind(key);
    var q = jdbc.sql(k.countSql()).param(tenantId);
    if (k.key().equals("messages")) q = jdbc.sql(k.countSql()).params(tenantId, monthStart());
    return q.query(Integer.class).single();
  }

  /** What a plan allows (null: no limit). */
  public Integer planLimit(String planId, String key) {
    Object raw = jdbc.sql("SELECT " + kind(key).column() + " AS v FROM plans WHERE id = ?").param(planId).query().listOfRows()
        .stream().findFirst().map(r -> r.get("v")).orElse(null);
    Integer v = raw == null ? null : ((Number) raw).intValue();
    return key.equals("stalls") && v != null && v >= UNLIMITED_STALLS ? null : v; // stalls keep the old "999 = unlimited" convention
  }

  /** plans.max_stalls cannot be empty; this many means no limit. */
  public static final int UNLIMITED_STALLS = 999;

  record Override(String key, Integer value, String note) {}

  private Map<String, Override> overrides(UUID tenantId) {
    Map<String, Override> m = new LinkedHashMap<>();
    jdbc.sql("SELECT key, value, note FROM tenant_limits WHERE tenant_id = ?").param(tenantId).query(Override.class).list().forEach(o -> m.put(o.key(), o));
    return m;
  }

  /** The limit that applies to this business: its own if the platform set one, otherwise its plan's. */
  public Integer limit(TenantRow t, String key) {
    Override o = overrides(t.id()).get(key);
    return o != null ? o.value() : planLimit(t.planId(), key);
  }

  /** Every limit with how much is used, for Billing and the platform. */
  public List<Map<String, Object>> usage(TenantRow t) {
    Map<String, Override> own = overrides(t.id());
    List<Map<String, Object>> out = new ArrayList<>();
    for (Kind k : KINDS) {
      Integer plan = planLimit(t.planId(), k.key());
      Override o = own.get(k.key());
      Map<String, Object> m = new LinkedHashMap<>();
      m.put("key", k.key());
      m.put("label", k.label());
      m.put("used", used(t.id(), k.key()));
      m.put("limit", o != null ? o.value() : plan);
      m.put("planLimit", plan);
      m.put("custom", o != null);
      if (o != null && !o.note().isBlank()) m.put("note", o.note());
      out.add(m);
    }
    return out;
  }

  /** Refuses with 402 PLAN_LIMIT when adding this many would go over the limit. */
  public void check(TenantRow t, String key, int adding) {
    Integer max = limit(t, key);
    if (max == null) return;
    int used = used(t.id(), key);
    if (used + adding > max) {
      String plan = jdbc.sql("SELECT name FROM plans WHERE id = ?").param(t.planId()).query(String.class).single();
      Kind k = kind(key);
      throw new ApiException(402, "Your " + plan + " plan allows " + max + " " + k.unit() + " (you have " + used + "). "
          + "Upgrade the plan under Billing, or ask CourtHub for more.", "PLAN_LIMIT");
    }
  }

  /**
   * May one more SMS or WhatsApp message go out this month? When the monthly limit is reached the owners are told
   * once that month, and order and booking pages keep working without the messages.
   */
  public boolean messageAllowed(TenantRow t) {
    Integer max = limit(t, "messages");
    if (max == null || used(t.id(), "messages") < max) return true;
    mailer.toOwners(t, "message_limit", Map.of("limit", max), "message_limit:" + t.id() + ":" + LocalDate.now(ZONE).withDayOfMonth(1));
    return false;
  }

  /** What would be over the limits of another plan (for plan changes): label, used and that plan's limit. */
  public List<Map<String, Object>> overOn(TenantRow t, String planId) {
    Map<String, Integer> plan = new java.util.HashMap<>();
    for (Kind k : KINDS) plan.put(k.key(), planLimit(planId, k.key()));
    return over(t, plan);
  }

  /** What would be over these plan limits (key → limit, null: none); the business's own limits still win. */
  public List<Map<String, Object>> over(TenantRow t, Map<String, Integer> plan) {
    Map<String, Override> own = overrides(t.id());
    List<Map<String, Object>> out = new ArrayList<>();
    for (Kind k : KINDS) {
      if (k.key().equals("messages")) continue; // a monthly allowance, not something to remove
      Integer max = own.containsKey(k.key()) ? own.get(k.key()).value() : plan.get(k.key());
      int used = used(t.id(), k.key());
      if (max != null && used > max) out.add(obj("key", k.key(), "label", k.label(), "used", used, "limit", max));
    }
    return out;
  }

  /** The platform sets this business's own limit (value null: no limit), or with reset goes back to the plan's. */
  public void set(TenantRow t, String key, boolean reset, Integer value, String note, String by) {
    Kind k = kind(key);
    if (reset) {
      jdbc.sql("DELETE FROM tenant_limits WHERE tenant_id = ? AND key = ?").params(t.id(), key).update();
    } else {
      jdbc.sql("""
          INSERT INTO tenant_limits (tenant_id, key, value, note, set_by) VALUES (?, ?, ?, ?, ?)
          ON CONFLICT (tenant_id, key) DO UPDATE SET value = EXCLUDED.value, note = EXCLUDED.note, set_by = EXCLUDED.set_by, set_at = now()""")
          .params(t.id(), key, value, note, by).update();
    }
    String summary = t.name() + ": " + k.label().toLowerCase() + " " + (reset ? "back to the plan's limit" : value == null ? "set to no limit" : "set to " + value)
        + (note.isBlank() ? "" : " (" + note + ")");
    jdbc.sql("INSERT INTO catalog_changes (id, kind, ref, summary, changed_by) VALUES (?, 'limit', ?, ?, ?)")
        .params(UUID.randomUUID(), t.slug(), summary, by).update();
  }
}
