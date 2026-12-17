package com.courthub.billing;

import static com.courthub.common.Rows.camel;
import static com.courthub.common.Rows.obj;

import com.courthub.common.ApiException;
import com.courthub.common.Check;
import com.courthub.orders.OrderService;
import com.courthub.tenant.TenantRow;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * The platform's editor for plans and add-ons: what each plan costs, includes and allows, and each add-on's name,
 * description, price and whether it is on sale. A plan change is previewed first (who loses what, who goes over a
 * limit); businesses on the plan keep features it stops including unless the platform says otherwise.
 */
@Service
public class Catalog {
  private static final ObjectMapper JSON = new ObjectMapper();
  private final JdbcClient jdbc;
  private final Features features;
  private final Limits limits;
  private final OrderService orders;

  public Catalog(JdbcClient jdbc, Features features, Limits limits, OrderService orders) {
    this.jdbc = jdbc;
    this.features = features;
    this.limits = limits;
    this.orders = orders;
  }

  /** Plans (with limits, what they include, how many businesses use them), add-ons, and recent changes. */
  public Map<String, Object> view() {
    List<Map<String, Object>> plans = new ArrayList<>();
    for (Map<String, Object> p : camel(jdbc.sql("""
        SELECT p.id, p.name, p.price_cents, p.currency, p.max_stalls, p.max_staff, p.max_tables, p.max_items, p.max_messages, p.features AS bullets, p.sort,
               (SELECT COUNT(*) FROM tenants t WHERE t.plan_id = p.id) AS businesses,
               (SELECT COUNT(*) FROM tenants t WHERE t.plan_id = p.id AND t.billing_status IN ('authenticated', 'active', 'past_due')) AS subscribed
        FROM plans p ORDER BY p.sort""").query().listOfRows())) {
      if (((Number) p.get("maxStalls")).intValue() >= Limits.UNLIMITED_STALLS) p.put("maxStalls", null);
      p.put("includes", new ArrayList<>(features.planIncludes((String) p.get("id"))));
      plans.add(p);
    }
    List<Map<String, Object>> addOns = camel(jdbc.sql("""
        SELECT f.key, f.name, f.blurb, f.icon, f.price_cents, f.requires, f.on_sale, f.sort,
               (SELECT COUNT(DISTINCT g.tenant_id) FROM feature_grants g WHERE g.feature = f.key AND g.kind = 'paid' AND""" + " " + Features.LIVE + """
               ) AS paying,
               (SELECT COUNT(DISTINCT g.tenant_id) FROM feature_grants g WHERE g.feature = f.key AND g.kind = 'trial' AND""" + " " + Features.LIVE + """
               ) AS trying
        FROM features f ORDER BY f.sort""").query().listOfRows());
    List<Map<String, Object>> kinds = Limits.KINDS.stream().map(k -> obj("key", k.key(), "label", k.label())).toList();
    return obj("plans", plans, "features", addOns, "limitKinds", kinds,
        "history", camel(jdbc.sql("SELECT kind, ref, summary, changed_by, changed_at FROM catalog_changes ORDER BY changed_at DESC LIMIT 40").query().listOfRows()));
  }

  // ---------------------------------------------------------------- plans

  record PlanEdit(String name, long priceCents, Map<String, Integer> limits, List<String> bullets, Set<String> includes, boolean keep) {}

  private static final Map<String, String> LIMIT_FIELDS = Map.of("stalls", "maxStalls", "staff", "maxStaff", "tables", "maxTables",
      "items", "maxItems", "messages", "maxMessages");

  private PlanEdit read(Map<String, Object> b) {
    String name = Check.str(b.get("name"), "Plan name", 40).trim();
    if (name.isEmpty()) throw ApiException.bad("Enter the plan's name");
    long price = Check.longInt(b.get("priceCents"), "Price", 0, 100_000_000L);
    Map<String, Integer> lim = new HashMap<>();
    for (Limits.Kind k : Limits.KINDS) {
      Object v = b.get(LIMIT_FIELDS.get(k.key()));
      lim.put(k.key(), v == null || "".equals(v) ? null
          : Check.integer(v, k.label(), k.key().equals("stalls") || k.key().equals("staff") ? 1 : 0, k.key().equals("stalls") ? Limits.UNLIMITED_STALLS - 1 : 1_000_000));
    }
    List<String> bullets = new ArrayList<>();
    if (b.get("bullets") instanceof List<?> l) {
      if (l.size() > 10) throw ApiException.bad("At most 10 lines on a plan card");
      for (Object o : l) {
        String s = Check.str(o, "Plan card line", 100, true).trim();
        if (!s.isEmpty()) bullets.add(s);
      }
    }
    Set<String> keys = new LinkedHashSet<>(jdbc.sql("SELECT key FROM features").query(String.class).list());
    Set<String> includes = new LinkedHashSet<>();
    if (b.get("includes") instanceof List<?> l) {
      for (Object o : l) includes.add(Check.oneOf(o, "Add-on", keys));
    }
    boolean keep = b.get("keepForExisting") == null || Check.bool(b.get("keepForExisting"), "keepForExisting");
    return new PlanEdit(name, price, lim, bullets, includes, keep);
  }

  private Map<String, Object> planRow(String id) {
    return jdbc.sql("SELECT * FROM plans WHERE id = ?").param(id).query().listOfRows().stream().findFirst()
        .orElseThrow(() -> ApiException.notFound("Plan"));
  }

  private List<TenantRow> on(String planId) {
    return jdbc.sql("SELECT * FROM tenants WHERE plan_id = ? ORDER BY name").param(planId).query(TenantRow.class).list();
  }

  private String name(String key) {
    return features.feature(key).name();
  }

  /** What saving would do: features gained and lost, businesses affected, and who would be over a new limit. */
  public Map<String, Object> preview(String id, Map<String, Object> body) {
    Map<String, Object> p = planRow(id);
    PlanEdit e = read(Check.body(body));
    Set<String> before = features.planIncludes(id);
    List<String> losing = before.stream().filter(k -> !e.includes().contains(k)).toList();
    List<String> gaining = e.includes().stream().filter(k -> !before.contains(k)).toList();
    List<TenantRow> businesses = on(id);
    List<Map<String, Object>> over = new ArrayList<>();
    for (TenantRow t : businesses) {
      for (Map<String, Object> o : limits.over(t, e.limits())) {
        Map<String, Object> row = new LinkedHashMap<>(o);
        row.put("business", t.name());
        over.add(row);
      }
    }
    long oldPrice = ((Number) p.get("price_cents")).longValue();
    int subscribed = (int) businesses.stream().filter(t -> BillingService.SUBSCRIBED.contains(t.billingStatus())).count();
    return obj("businesses", businesses.size(), "names", businesses.stream().limit(8).map(TenantRow::name).toList(),
        "losing", losing.stream().map(this::name).toList(), "gaining", gaining.stream().map(this::name).toList(),
        "over", over, "price", obj("from", oldPrice, "to", e.priceCents(), "subscribed", subscribed), "keep", e.keep());
  }

  /** Saves a plan. Businesses on it keep features it no longer includes (free, as before), unless keepForExisting is false. */
  @Transactional
  public Map<String, Object> savePlan(String id, Map<String, Object> body, String by) {
    Map<String, Object> p = planRow(id);
    PlanEdit e = read(Check.body(body));
    Set<String> before = features.planIncludes(id);
    List<String> losing = before.stream().filter(k -> !e.includes().contains(k)).toList();
    List<String> gaining = e.includes().stream().filter(k -> !before.contains(k)).toList();
    List<TenantRow> businesses = on(id);
    int kept = 0;
    if (e.keep()) {
      for (String key : losing) {
        for (TenantRow t : businesses) {
          if (features.has(t, key) && !liveGrant(t.id(), key)) {
            jdbc.sql("INSERT INTO feature_grants (id, tenant_id, feature, kind, note, created_by) VALUES (?, ?, ?, 'legacy', ?, ?)")
                .params(UUID.randomUUID(), t.id(), key, "Kept when it left the " + e.name() + " plan", by).update();
            kept++;
          }
        }
      }
    }
    Integer stalls = e.limits().get("stalls");
    String bullets;
    try {
      bullets = JSON.writeValueAsString(e.bullets());
    } catch (Exception ex) {
      throw new IllegalStateException(ex);
    }
    jdbc.sql("""
        UPDATE plans SET name = ?, price_cents = ?, max_stalls = ?, max_staff = ?, max_tables = ?, max_items = ?, max_messages = ?,
          features = ?::jsonb, notifications = ?, white_label = ? WHERE id = ?""")
        .params(e.name(), e.priceCents(), stalls == null ? Limits.UNLIMITED_STALLS : stalls, e.limits().get("staff"), e.limits().get("tables"),
            e.limits().get("items"), e.limits().get("messages"), bullets, e.includes().contains(Features.NOTIFICATIONS),
            e.includes().contains(Features.WHITE_LABEL), id).update();
    jdbc.sql("DELETE FROM plan_features WHERE plan_id = ?").param(id).update();
    for (String k : e.includes()) jdbc.sql("INSERT INTO plan_features (plan_id, feature) VALUES (?, ?)").params(id, k).update();

    // The change log, in words.
    List<String> what = new ArrayList<>();
    if (!Objects.equals(p.get("name"), e.name())) what.add("renamed from " + p.get("name"));
    long oldPrice = ((Number) p.get("price_cents")).longValue();
    if (oldPrice != e.priceCents()) what.add("price " + oldPrice / 100 + " → " + e.priceCents() / 100);
    for (Limits.Kind k : Limits.KINDS) {
      Integer was = planLimitBefore(p, k);
      Integer now = e.limits().get(k.key());
      if (!Objects.equals(was, now)) what.add(k.label().toLowerCase() + " " + (was == null ? "no limit" : was) + " → " + (now == null ? "no limit" : now));
    }
    if (!gaining.isEmpty()) what.add("now includes " + String.join(", ", gaining.stream().map(this::name).toList()));
    if (!losing.isEmpty()) what.add("no longer includes " + String.join(", ", losing.stream().map(this::name).toList())
        + (e.keep() ? " (kept free for " + kept + " business" + (kept == 1 ? "" : "es") + " already on it)" : ""));
    if (!Objects.equals(String.valueOf(p.get("features")).replace(" ", ""), bullets.replace(" ", ""))) what.add("plan card text edited");
    if (!what.isEmpty()) log("plan", id, e.name() + ": " + String.join("; ", what), by);
    businesses.forEach(t -> orders.menuChanged(t.id())); // open screens pick up what changed
    return view();
  }

  private static Integer planLimitBefore(Map<String, Object> p, Limits.Kind k) {
    Object v = p.get(k.column());
    if (v == null) return null;
    int n = ((Number) v).intValue();
    return k.key().equals("stalls") && n >= Limits.UNLIMITED_STALLS ? null : n;
  }

  private boolean liveGrant(UUID tenantId, String key) {
    return jdbc.sql("SELECT EXISTS (SELECT 1 FROM feature_grants g WHERE g.tenant_id = ? AND g.feature = ? AND " + Features.LIVE + ")")
        .params(tenantId, key).query(Boolean.class).single();
  }

  // ---------------------------------------------------------------- add-ons

  /** {name, blurb, icon, priceCents, onSale}. A new price applies to new trials, purchases and links; time already paid is unchanged. */
  @Transactional
  public Map<String, Object> saveFeature(String key, Map<String, Object> body, String by) {
    Features.Feature f = features.feature(key);
    Map<String, Object> b = Check.body(body);
    String name = Check.str(b.get("name"), "Name", 40).trim();
    String blurb = Check.str(b.get("blurb"), "Description", 200).trim();
    String icon = Check.str(b.get("icon"), "Icon", 8, true).trim();
    long price = Check.longInt(b.get("priceCents"), "Monthly price", 100, 100_000_000L);
    boolean onSale = b.get("onSale") == null ? f.sold() : Check.bool(b.get("onSale"), "On sale");
    if (name.isEmpty() || blurb.isEmpty()) throw ApiException.bad("Enter a name and a description");
    jdbc.sql("UPDATE features SET name = ?, blurb = ?, icon = ?, price_cents = ?, on_sale = ? WHERE key = ?")
        .params(name, blurb, icon.isEmpty() ? f.icon() : icon, price, onSale, key).update();
    List<String> what = new ArrayList<>();
    if (!f.name().equals(name)) what.add("renamed from " + f.name());
    if (!f.blurb().equals(blurb)) what.add("description edited");
    if (!icon.isEmpty() && !f.icon().equals(icon)) what.add("icon " + icon);
    if (f.priceCents() != price) what.add("price " + f.priceCents() / 100 + " → " + price / 100 + " a month");
    if (f.sold() != onSale) what.add(onSale ? "back on sale" : "taken off sale");
    if (!what.isEmpty()) log("feature", key, name + ": " + String.join("; ", what), by);
    return view();
  }

  private void log(String kind, String ref, String summary, String by) {
    jdbc.sql("INSERT INTO catalog_changes (id, kind, ref, summary, changed_by) VALUES (?, ?, ?, ?, ?)")
        .params(UUID.randomUUID(), kind, ref, summary, by).update();
  }
}
