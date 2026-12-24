package com.courthub.billing;

import static com.courthub.common.Rows.camel;

import com.courthub.common.ApiException;
import com.courthub.common.Check;
import com.courthub.email.Mailer;
import com.courthub.tenant.TenantRow;
import java.time.LocalDate;
import java.time.OffsetDateTime;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * What each business may use. A sellable feature is on when the business's plan includes it or a live grant
 * (paid, free or legacy) switches it on. Anything that is not a sellable feature is part of every plan.
 */
@Service
public class Features {
  public static final String TABLE_SERVICE = "table_service", KIOSK = "kiosk", BOOKINGS = "bookings", UPI_QR = "upi_qr",
      ITEM_OPTIONS = "item_options", CASH_SHIFTS = "cash_shifts", MENU_LANGUAGES = "menu_languages", SMART_MENU = "smart_menu",
      NOTIFICATIONS = "notifications", WHITE_LABEL = "white_label";

  /** A grant is live now (paid time includes its grace days). */
  static final String LIVE = "g.ended_at IS NULL AND g.starts_at <= now() AND (g.ends_at IS NULL OR COALESCE(g.grace_ends_at, g.ends_at) > now())";
  public static final int TRIAL_DAYS = 14;
  /** Months an owner can buy, and the months they pay for: a year costs ten. */
  public static final Map<Integer, Integer> TERMS = terms();

  private static Map<Integer, Integer> terms() {
    Map<Integer, Integer> m = new LinkedHashMap<>();
    m.put(1, 1);
    m.put(3, 3);
    m.put(6, 6);
    m.put(12, 10);
    return java.util.Collections.unmodifiableMap(m);
  }

  private final JdbcClient jdbc;
  private final Mailer mailer;
  private final int graceDays;

  public Features(JdbcClient jdbc, Mailer mailer, com.courthub.config.AppProperties props) {
    this.jdbc = jdbc;
    this.mailer = mailer;
    this.graceDays = props.billing() == null ? 3 : props.billing().graceDays();
  }

  public int graceDays() {
    return graceDays;
  }

  /** What a number of months costs when the owner buys it (a year is charged as ten months). */
  public static long price(Feature f, int months) {
    return f.priceCents() * TERMS.getOrDefault(months, months);
  }

  public record Feature(String key, String name, String blurb, String icon, Long priceCents, String requires, Integer sort, Boolean onSale) {
    public boolean sold() {
      return !Boolean.FALSE.equals(onSale);
    }
  }

  public List<Feature> all() {
    return jdbc.sql("SELECT * FROM features ORDER BY sort").query(Feature.class).list();
  }

  public Feature feature(String key) {
    return jdbc.sql("SELECT * FROM features WHERE key = ?").param(key == null ? "" : key).query(Feature.class).optional()
        .orElseThrow(() -> ApiException.notFound("Feature"));
  }

  public boolean has(UUID tenantId, String key) {
    return Boolean.TRUE.equals(jdbc.sql("SELECT has_feature(?, ?)").params(tenantId, key).query(Boolean.class).single());
  }

  public boolean has(TenantRow t, String key) {
    return has(t.id(), key);
  }

  /** Refuses with 402 FEATURE_LOCKED when the business does not have the feature. */
  public void require(TenantRow t, String key) {
    if (!has(t, key)) {
      Feature f = feature(key);
      throw new ApiException(402, f.name() + " is not part of your plan. The owner can add it under Billing.", "FEATURE_LOCKED");
    }
  }

  /** Every sellable feature that is on for a business. */
  public Set<String> on(UUID tenantId) {
    return new LinkedHashSet<>(jdbc.sql("SELECT key FROM features f WHERE has_feature(?, f.key) ORDER BY sort")
        .param(tenantId).query(String.class).list());
  }

  public Set<String> planIncludes(String planId) {
    return new LinkedHashSet<>(jdbc.sql("SELECT feature FROM plan_features WHERE plan_id = ?").param(planId).query(String.class).list());
  }

  // ---------------------------------------------------------------- what a business has, and why

  record Grant(UUID id, String feature, String kind, OffsetDateTime startsAt, OffsetDateTime endsAt, Integer months, Long amountCents,
               String reference, String note, String createdBy, OffsetDateTime createdAt, OffsetDateTime endedAt, String endedBy, String endedReason,
               OffsetDateTime graceEndsAt) {
    OffsetDateTime liveTo() {
      return graceEndsAt != null ? graceEndsAt : endsAt;
    }
  }

  /**
   * One row per sellable feature: whether it is on, where that comes from (plan, paid, free, legacy or none), until when,
   * which plans include it, and any open request. With history, every grant ever made is listed too.
   */
  public List<Map<String, Object>> forTenant(TenantRow t, boolean history) {
    Set<String> inPlan = planIncludes(t.planId());
    List<Grant> grants = jdbc.sql("SELECT * FROM feature_grants WHERE tenant_id = ? ORDER BY created_at DESC").param(t.id()).query(Grant.class).list();
    Map<String, OffsetDateTime> requested = new HashMap<>();
    jdbc.sql("SELECT feature, created_at FROM feature_requests WHERE tenant_id = ? AND handled_at IS NULL").param(t.id())
        .query((rs, i) -> requested.put(rs.getString(1), rs.getObject(2, OffsetDateTime.class))).list();
    Map<String, List<String>> plansWith = new HashMap<>();
    jdbc.sql("SELECT pf.feature, p.name FROM plan_features pf JOIN plans p ON p.id = pf.plan_id ORDER BY p.sort")
        .query((rs, i) -> plansWith.computeIfAbsent(rs.getString(1), k -> new ArrayList<>()).add(rs.getString(2))).list();
    OffsetDateTime now = OffsetDateTime.now();
    List<Map<String, Object>> out = new ArrayList<>();
    for (Feature f : all()) {
      Map<String, Object> m = new LinkedHashMap<>();
      m.put("key", f.key());
      m.put("name", f.name());
      m.put("blurb", f.blurb());
      m.put("icon", f.icon());
      m.put("priceCents", f.priceCents());
      m.put("requires", f.requires());
      m.put("onSale", f.sold());
      m.put("plans", plansWith.getOrDefault(f.key(), List.of()));
      List<Grant> mine = grants.stream().filter(g -> g.feature().equals(f.key())).toList();
      List<Grant> live = mine.stream().filter(g -> g.endedAt() == null && !g.startsAt().isAfter(now) && (g.endsAt() == null || g.liveTo().isAfter(now))).toList();
      // Paid time bought ahead (a renewal starting when the current one ends) still counts towards "until".
      List<Grant> upcoming = mine.stream().filter(g -> g.endedAt() == null && (g.endsAt() == null || g.endsAt().isAfter(now))).toList();
      String source;
      if (inPlan.contains(f.key())) source = "plan";
      else if (live.isEmpty()) source = "none";
      else {
        String best = live.stream().map(Grant::kind).sorted((a, b) -> rank(a) - rank(b)).findFirst().orElse("none");
        // Paid during a trial or free time: it shows as paid, starting when that time ends.
        source = upcoming.stream().anyMatch(g -> "paid".equals(g.kind())) && !"legacy".equals(best) ? "paid" : best;
        upcoming.stream().filter(g -> "paid".equals(g.kind()) && g.startsAt().isAfter(now)).map(Grant::startsAt)
            .min(OffsetDateTime::compareTo).filter(x -> !"paid".equals(best)).ifPresent(x -> m.put("paidFrom", x));
      }
      m.put("on", !"none".equals(source));
      m.put("source", source);
      if (!"plan".equals(source) && !"none".equals(source)) {
        boolean forever = upcoming.stream().anyMatch(g -> g.endsAt() == null);
        m.put("until", forever ? null : upcoming.stream().map(Grant::endsAt).max(OffsetDateTime::compareTo).orElse(null));
        Grant g = live.stream().filter(x -> x.kind().equals(source)).findFirst().orElse(live.get(0));
        m.put("note", g.note());
        m.put("reference", g.reference());
        // Only grace days are left: the paid time has run out but nothing stops yet.
        if (live.stream().allMatch(x -> x.endsAt() != null && !x.endsAt().isAfter(now))) {
          m.put("grace", true);
          m.put("graceUntil", live.stream().map(Grant::liveTo).max(OffsetDateTime::compareTo).orElse(null));
        }
      }
      m.put("trialUsed", mine.stream().anyMatch(g -> "trial".equals(g.kind())));
      if (requested.containsKey(f.key())) m.put("requestedAt", requested.get(f.key()));
      if (history) m.put("history", camel(mine.stream().map(Features::grantOut).toList()));
      out.add(m);
    }
    return out;
  }

  private static int rank(String kind) {
    return switch (kind) { case "paid" -> 0; case "free" -> 1; case "trial" -> 2; default -> 3; };
  }

  private static Map<String, Object> grantOut(Grant g) {
    Map<String, Object> m = new LinkedHashMap<>();
    m.put("id", g.id());
    m.put("kind", g.kind());
    m.put("startsAt", g.startsAt());
    m.put("endsAt", g.endsAt());
    m.put("graceEndsAt", g.graceEndsAt());
    m.put("months", g.months());
    m.put("amountCents", g.amountCents());
    m.put("reference", g.reference());
    m.put("note", g.note());
    m.put("createdBy", g.createdBy());
    m.put("createdAt", g.createdAt());
    m.put("endedAt", g.endedAt());
    m.put("endedBy", g.endedBy());
    m.put("endedReason", g.endedReason());
    return m;
  }

  // ---------------------------------------------------------------- platform: switching features on and off

  /**
   * Switches a feature on for a business.
   * <ul>
   *   <li>{kind:"paid", months:1–24, amountCents?, reference}: payment already received (UPI, bank, cash). Runs for that
   *   many months, starting when any paid time already bought ends. The amount defaults to the price × months.</li>
   *   <li>{kind:"free", until?: "yyyy-mm-dd", note}: no end date means it stays on until stopped.</li>
   * </ul>
   */
  @Transactional
  public Map<String, Object> grant(TenantRow t, String key, Map<String, Object> b, String by) {
    Feature f = feature(key);
    if (planIncludes(t.planId()).contains(key)) throw ApiException.conflict(f.name() + " is already part of this business's plan", "IN_PLAN");
    String kind = Check.oneOf(b.get("kind"), "How it is paid", List.of("paid", "free"));
    String note = Check.str(b.get("note"), "Note", 200, true);
    OffsetDateTime now = OffsetDateTime.now();
    ZoneId zone = ZoneId.of("Asia/Kolkata");
    UUID id = UUID.randomUUID();
    if ("paid".equals(kind)) {
      int months = Check.integer(b.get("months"), "Months", 1, 24);
      long amount = b.get("amountCents") == null ? f.priceCents() * months : Check.longInt(b.get("amountCents"), "Amount", 0, 100_000_000_00L);
      String reference = Check.str(b.get("reference"), "Payment reference (UPI, bank or receipt number)", 80);
      Paid p = addPaid(t, f, months, amount, reference, note, by);
      id = p.id();
      OffsetDateTime end = p.endsAt();
      mailer.toOwners(t, "feature_on", Map.of("featureName", f.name(), "paid", true, "amountCents", amount, "currency", t.currency(),
          "months", months, "until", end, "reference", reference), "feature_on:" + id);
    } else {
      OffsetDateTime end = null;
      if (b.get("until") != null && !String.valueOf(b.get("until")).isBlank()) {
        LocalDate d;
        try {
          d = LocalDate.parse(String.valueOf(b.get("until")));
        } catch (Exception e) {
          throw ApiException.bad("Free until must be a date");
        }
        end = d.plusDays(1).atStartOfDay(zone).toOffsetDateTime();
        if (!end.isAfter(now)) throw ApiException.bad("Free until must be in the future");
        if (end.isAfter(now.plusYears(3))) throw ApiException.bad("Free until can be at most 3 years away");
      }
      if (note.isBlank()) throw ApiException.bad("Say why it is free (a pilot, goodwill…)");
      jdbc.sql("INSERT INTO feature_grants (id, tenant_id, feature, kind, ends_at, note, created_by) VALUES (?, ?, ?, 'free', ?, ?, ?)")
          .params(id, t.id(), key, end, note, by).update();
      Map<String, Object> d = new HashMap<>(Map.of("featureName", f.name(), "paid", false));
      if (end != null) d.put("until", end);
      mailer.toOwners(t, "feature_on", d, "feature_on:" + id);
    }
    jdbc.sql("UPDATE feature_requests SET handled_at = now() WHERE tenant_id = ? AND feature = ? AND handled_at IS NULL").params(t.id(), key).update();
    return Map.of("id", id);
  }

  public record Paid(UUID id, OffsetDateTime startsAt, OffsetDateTime endsAt) {}

  /** When paid time bought now would start: after any paid, free or trial time still to run, so nothing is lost by paying early. */
  public OffsetDateTime paidStart(UUID tenantId, String key) {
    OffsetDateTime now = OffsetDateTime.now();
    OffsetDateTime to = jdbc.sql("""
        SELECT MAX(ends_at) FROM feature_grants WHERE tenant_id = ? AND feature = ? AND kind IN ('paid', 'free', 'trial')
          AND ended_at IS NULL AND ends_at > now()""").params(tenantId, key).query(OffsetDateTime.class).optional().orElse(null);
    return to != null && to.isAfter(now) ? to : now;
  }

  /** Records paid time (no email). It keeps working for the grace days after it ends. Clears any open request. */
  @Transactional
  public Paid addPaid(TenantRow t, Feature f, int months, long amount, String reference, String note, String by) {
    UUID id = UUID.randomUUID();
    OffsetDateTime start = paidStart(t.id(), f.key());
    OffsetDateTime end = start.plusMonths(months);
    jdbc.sql("""
        INSERT INTO feature_grants (id, tenant_id, feature, kind, starts_at, ends_at, grace_ends_at, months, amount_cents, reference, note, created_by)
        VALUES (?, ?, ?, 'paid', ?, ?, ?, ?, ?, ?, ?, ?)""")
        .params(id, t.id(), f.key(), start, end, end.plusDays(graceDays), months, amount, reference, note == null ? "" : note, by).update();
    jdbc.sql("UPDATE feature_requests SET handled_at = now() WHERE tenant_id = ? AND feature = ? AND handled_at IS NULL").params(t.id(), f.key()).update();
    return new Paid(id, start, end);
  }

  /** Starts the one free trial a business gets of an add-on. */
  @Transactional
  public Paid startTrial(TenantRow t, String key, String by) {
    Feature f = feature(key);
    if (planIncludes(t.planId()).contains(key)) throw ApiException.conflict(f.name() + " is already part of your plan", "IN_PLAN");
    if (has(t, key)) throw ApiException.conflict(f.name() + " is already on", "ALREADY_ON");
    if (!f.sold()) throw ApiException.conflict(f.name() + " is not offered at the moment", "NOT_ON_SALE");
    if (f.requires() != null && jdbc.sql("SELECT 1 FROM features WHERE key = ?").param(f.requires()).query().listOfRows().size() > 0 && !has(t, f.requires())) {
      throw ApiException.conflict(f.name() + " needs " + feature(f.requires()).name() + " switched on first", "NEEDS_FEATURE");
    }
    boolean used = jdbc.sql("SELECT EXISTS (SELECT 1 FROM feature_grants WHERE tenant_id = ? AND feature = ? AND kind = 'trial')")
        .params(t.id(), key).query(Boolean.class).single();
    if (used) throw ApiException.conflict("You have already tried " + f.name() + ". You can add it from Billing.", "TRIAL_USED");
    UUID id = UUID.randomUUID();
    OffsetDateTime end = OffsetDateTime.now().plusDays(TRIAL_DAYS);
    jdbc.sql("INSERT INTO feature_grants (id, tenant_id, feature, kind, ends_at, note, created_by) VALUES (?, ?, ?, 'trial', ?, ?, ?)")
        .params(id, t.id(), key, end, TRIAL_DAYS + "-day free trial", by).update();
    jdbc.sql("UPDATE feature_requests SET handled_at = now() WHERE tenant_id = ? AND feature = ? AND handled_at IS NULL").params(t.id(), key).update();
    mailer.toOwners(t, "addon_trial_started", Map.of("featureName", f.name(), "until", end, "priceCents", f.priceCents(), "currency", t.currency()),
        "addon_trial:" + id);
    return new Paid(id, OffsetDateTime.now(), end);
  }

  /** Stops every grant of a feature for a business now. Features in the plan cannot be stopped here. */
  @Transactional
  public int stop(TenantRow t, String key, String reason, String by) {
    Feature f = feature(key);
    if (planIncludes(t.planId()).contains(key)) throw ApiException.conflict(f.name() + " is part of this business's plan. Change the plan instead.", "IN_PLAN");
    int n = jdbc.sql("""
        UPDATE feature_grants SET ended_at = now(), ended_by = ?, ended_reason = ?
        WHERE tenant_id = ? AND feature = ? AND ended_at IS NULL AND (ends_at IS NULL OR COALESCE(grace_ends_at, ends_at) > now())""")
        .params(by, reason == null ? "" : reason, t.id(), key).update();
    if (n == 0) throw ApiException.conflict(f.name() + " is not switched on for this business", "NOT_ON");
    return n;
  }

  // ---------------------------------------------------------------- owners asking for a feature

  /** Records an owner's request (once while it is open). Returns the request time. */
  public OffsetDateTime request(TenantRow t, String key, String by) {
    Feature f = feature(key);
    if (has(t, key)) throw ApiException.conflict(f.name() + " is already on", "ALREADY_ON");
    jdbc.sql("""
        INSERT INTO feature_requests (id, tenant_id, feature, requested_by) VALUES (?, ?, ?, ?)
        ON CONFLICT (tenant_id, feature) WHERE handled_at IS NULL DO NOTHING""").params(UUID.randomUUID(), t.id(), key, by).update();
    return jdbc.sql("SELECT created_at FROM feature_requests WHERE tenant_id = ? AND feature = ? AND handled_at IS NULL")
        .params(t.id(), key).query(OffsetDateTime.class).single();
  }

  public void cancelRequest(TenantRow t, String key) {
    jdbc.sql("DELETE FROM feature_requests WHERE tenant_id = ? AND feature = ? AND handled_at IS NULL").params(t.id(), feature(key).key()).update();
  }

  // ---------------------------------------------------------------- platform summary

  /** Open requests across all businesses, newest first. */
  public List<Map<String, Object>> openRequests() {
    return camel(jdbc.sql("""
        SELECT r.tenant_id, t.name AS tenant_name, r.feature, f.name AS feature_name, f.price_cents, r.requested_by, r.created_at
        FROM feature_requests r JOIN tenants t ON t.id = r.tenant_id JOIN features f ON f.key = r.feature
        WHERE r.handled_at IS NULL ORDER BY r.created_at DESC""").query().listOfRows());
  }

  /** Per business: live add-ons (outside the plan) and their monthly value (paid ones only). */
  public Map<UUID, long[]> addOnsByTenant() {
    Map<UUID, long[]> out = new HashMap<>();
    jdbc.sql("""
        SELECT g.tenant_id, COUNT(DISTINCT g.feature) AS n,
               COALESCE(SUM(CASE WHEN g.kind = 'paid' AND g.months > 0 THEN g.amount_cents / g.months END), 0) AS monthly
        FROM feature_grants g JOIN tenants t ON t.id = g.tenant_id
        WHERE""" + " " + LIVE + """
          AND NOT EXISTS (SELECT 1 FROM plan_features pf WHERE pf.plan_id = t.plan_id AND pf.feature = g.feature)
        GROUP BY g.tenant_id""").query((rs, i) -> out.put(rs.getObject(1, UUID.class), new long[] {rs.getLong(2), rs.getLong(3)})).list();
    return out;
  }

  /** Where a business's entitlement to a feature comes from, and until when (null: no end, or it is part of the plan). */
  public record Entitlement(String source, OffsetDateTime until) {}

  /** Every business's live entitlements: tenant → feature → entitlement. Features that are off are left out. */
  public Map<UUID, Map<String, Entitlement>> entitlements() {
    Map<UUID, Map<String, Entitlement>> out = new HashMap<>();
    jdbc.sql("""
        SELECT g.tenant_id, g.feature, g.kind, (SELECT CASE WHEN bool_or(x.ends_at IS NULL) THEN NULL ELSE MAX(x.ends_at) END
            FROM feature_grants x WHERE x.tenant_id = g.tenant_id AND x.feature = g.feature AND x.ended_at IS NULL
              AND (x.ends_at IS NULL OR COALESCE(x.grace_ends_at, x.ends_at) > now())) AS until
        FROM feature_grants g WHERE""" + " " + LIVE).query((rs, i) -> {
          var mine = out.computeIfAbsent(rs.getObject(1, UUID.class), k -> new HashMap<>());
          Entitlement was = mine.get(rs.getString(2));
          if (was == null || rank(rs.getString(3)) < rank(was.source())) {
            mine.put(rs.getString(2), new Entitlement(rs.getString(3), rs.getObject(4, OffsetDateTime.class)));
          }
          return null;
        }).list();
    // The plan wins: a grant for something the plan includes changes nothing.
    jdbc.sql("SELECT t.id, pf.feature FROM tenants t JOIN plan_features pf ON pf.plan_id = t.plan_id")
        .query((rs, i) -> out.computeIfAbsent(rs.getObject(1, UUID.class), k -> new HashMap<>()).put(rs.getString(2), new Entitlement("plan", null))).list();
    return out;
  }

  /** The plan × feature table. */
  public Map<String, List<String>> matrix() {
    Map<String, List<String>> m = new LinkedHashMap<>();
    jdbc.sql("SELECT p.id, pf.feature FROM plans p LEFT JOIN plan_features pf ON pf.plan_id = p.id ORDER BY p.sort")
        .query((rs, i) -> {
          List<String> l = m.computeIfAbsent(rs.getString(1), k -> new ArrayList<>());
          if (rs.getString(2) != null) l.add(rs.getString(2));
          return null;
        }).list();
    return m;
  }
}
