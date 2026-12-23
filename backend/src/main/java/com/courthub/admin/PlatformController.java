package com.courthub.admin;

import static com.courthub.common.Rows.camel;
import static com.courthub.common.Rows.obj;

import com.courthub.auth.Auth;
import com.courthub.common.ApiException;
import com.courthub.common.Check;
import com.courthub.orders.OrderService;
import com.courthub.tenant.TenantCreator;
import com.courthub.tenant.TenantRow;
import com.courthub.tenant.TenantService;
import jakarta.servlet.http.HttpServletRequest;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

/** The SaaS owner: all businesses, plans, revenue, onboarding, suspending, trials. */
@RestController
@RequestMapping("/api/platform")
public class PlatformController {
  private final JdbcClient jdbc;
  private final TenantService tenants;
  private final TenantCreator creator;
  private final OrderService orders;

  private final com.courthub.billing.BillingService billing;
  private final com.courthub.email.Mailer mailer;
  private final com.courthub.billing.Features features;
  private final com.courthub.billing.PlatformLog log;
  private final com.courthub.auth.TokenService tokens;

  public PlatformController(JdbcClient jdbc, TenantService tenants, TenantCreator creator, OrderService orders,
                            com.courthub.billing.BillingService billing, com.courthub.email.Mailer mailer,
                            com.courthub.billing.Features features, com.courthub.billing.PlatformLog log,
                            com.courthub.auth.TokenService tokens) {
    this.log = log;
    this.tokens = tokens;
    this.features = features;
    this.billing = billing;
    this.mailer = mailer;
    this.jdbc = jdbc;
    this.tenants = tenants;
    this.creator = creator;
    this.orders = orders;
  }

  private List<Map<String, Object>> plans() {
    return camel(jdbc.sql("SELECT id, name, price_cents, currency, max_stalls, notifications, white_label, features, on_sale, audience FROM plans ORDER BY sort")
        .query().listOfRows());
  }

  @GetMapping("/plans")
  public Map<String, Object> listPlans(HttpServletRequest req) {
    Auth.require(req, "platform_admin");
    return obj("plans", plans());
  }

  @GetMapping("/overview")
  public Map<String, Object> overview(HttpServletRequest req) {
    Auth.require(req, "platform_admin");
    var rows = camel(jdbc.sql("""
        SELECT t.id, t.slug, t.name, t.location, t.plan_id, t.status, t.business_type, t.currency, t.custom_domain,
               t.trial_ends_at, t.signup_source, t.billing_status, t.created_at,
               p.name AS plan_name, p.price_cents AS plan_price_cents,
               (SELECT COUNT(*) FROM stalls s WHERE s.tenant_id = t.id AND NOT s.archived) AS stall_count,
               (SELECT COUNT(*) FROM orders o WHERE o.tenant_id = t.id) AS order_count,
               (SELECT COALESCE(SUM(total_cents), 0) FROM orders o WHERE o.tenant_id = t.id AND o.payment_status IN ('pending','paid')) AS gmv_cents,
               (SELECT email FROM users u WHERE u.tenant_id = t.id AND u.role = 'court_admin' ORDER BY u.created_at LIMIT 1) AS admin_email
        FROM tenants t JOIN plans p ON p.id = t.plan_id ORDER BY t.created_at""").query().listOfRows());
    var addOns = features.addOnsByTenant();
    var requests = features.openRequests();
    for (var r : rows) {
      long[] a = addOns.getOrDefault((UUID) r.get("id"), new long[] {0, 0});
      r.put("addOns", a[0]);
      r.put("addOnMonthlyCents", a[1]);
      r.put("requests", requests.stream().filter(q -> r.get("id").equals(q.get("tenantId"))).count());
    }
    long addOnMrr = addOns.values().stream().mapToLong(a -> a[1]).sum();
    OffsetDateTime now = OffsetDateTime.now();
    var active = rows.stream().filter(t -> "active".equals(t.get("status"))).toList();
    var onTrial = rows.stream().filter(t -> t.get("trialEndsAt") instanceof OffsetDateTime d && d.isAfter(now)).toList();
    // Monthly revenue counts businesses past any free trial (subscription billing arrives in phase 3).
    long mrr = active.stream().filter(t -> !onTrial.contains(t)).mapToLong(t -> ((Number) t.get("planPriceCents")).longValue()).sum();
    long selfSignups = rows.stream().filter(t -> "self".equals(t.get("signupSource"))
        && t.get("createdAt") instanceof OffsetDateTime d && d.isAfter(now.minusDays(30))).count();
    return obj(
        "kpis", obj("tenants", rows.size(), "activeTenants", active.size(), "paying", active.size() - onTrial.size(), "mrrCents", mrr,
            "arrCents", mrr * 12, "onTrial", onTrial.size(), "selfSignups30d", selfSignups,
            "stalls", rows.stream().mapToLong(t -> ((Number) t.get("stallCount")).longValue()).sum(),
            "orders", rows.stream().mapToLong(t -> ((Number) t.get("orderCount")).longValue()).sum(),
            "addOnMrrCents", addOnMrr, "requests", requests.size()),
        "tenants", rows, "plans", plans(), "requests", requests);
  }

  private TenantRow business(String id) {
    UUID tid = OrderService.parseUuid(id);
    TenantRow t = tid == null ? null : tenants.byId(tid).orElse(null);
    if (t == null) throw ApiException.notFound("Business");
    return t;
  }

  /** One business: details, plan and billing, its managers' accounts, payments and what the platform changed. */
  @GetMapping("/tenants/{id}")
  public Map<String, Object> one(@PathVariable String id, HttpServletRequest req) {
    Auth.require(req, "platform_admin");
    return detail(business(id));
  }

  private Map<String, Object> detail(TenantRow t) {
    Map<String, Object> out = new java.util.LinkedHashMap<>(tenants.tenantOut(t));
    out.put("signupSource", t.signupSource());
    out.put("currentPeriodEnd", t.currentPeriodEnd());
    out.putAll(camel(jdbc.sql("""
        SELECT (SELECT COUNT(*) FROM orders WHERE tenant_id = :id) AS order_count,
               (SELECT COUNT(*) FROM orders WHERE tenant_id = :id AND created_at > now() - interval '30 days') AS orders_30d,
               (SELECT COALESCE(SUM(total_cents), 0) FROM orders WHERE tenant_id = :id AND payment_status IN ('pending','paid')) AS gmv_cents,
               (SELECT MAX(created_at) FROM orders WHERE tenant_id = :id) AS last_order_at""").param("id", t.id()).query().singleRow()));
    return obj("tenant", out, "billing", billing.state(t), "plans", plans(),
        "managers", camel(jdbc.sql("""
            SELECT id, name, email, is_active, email_verified_at IS NOT NULL AS email_verified, created_at FROM users
            WHERE tenant_id = ? AND role = 'court_admin' ORDER BY created_at""").param(t.id()).query().listOfRows()),
        "invoices", camel(jdbc.sql("""
            SELECT i.payment_id, i.plan_id, f.name AS feature_name, i.months, i.amount_cents, i.currency, i.paid_at
            FROM billing_invoices i LEFT JOIN features f ON f.key = i.feature WHERE i.tenant_id = ? ORDER BY i.paid_at DESC LIMIT 24""")
            .param(t.id()).query().listOfRows()),
        "activity", log.recent(null, t.id(), 30));
  }

  /** Emails a manager a link to choose a new password. The platform never sees or sets one. */
  @PostMapping("/tenants/{id}/managers/{userId}/sign-in-link")
  public Map<String, Object> signInLink(@PathVariable String id, @PathVariable String userId, HttpServletRequest req) {
    var cu = Auth.require(req, "platform_admin");
    TenantRow t = business(id);
    UUID uid = OrderService.parseUuid(userId);
    var u = uid == null ? null : jdbc.sql("SELECT * FROM users WHERE id = ? AND tenant_id = ? AND role = 'court_admin' AND is_active")
        .params(uid, t.id()).query(com.courthub.auth.UserRow.class).optional().orElse(null);
    if (u == null) throw ApiException.notFound("Manager");
    tokens.revoke(u.id(), "reset_password");
    String token = tokens.create(u.id(), "reset_password", java.time.Duration.ofHours(1));
    mailer.send("reset_password", u.email(), obj("name", u.name(), "link", mailer.link("reset/" + token)), t.id(), null);
    log.add("business", t, "password link sent to " + u.email(), cu.user().email());
    return detail(t);
  }

  /** The platform's change log: ?kind= and ?limit= (at most 500). */
  @GetMapping("/activity")
  public Map<String, Object> activity(@org.springframework.web.bind.annotation.RequestParam(required = false) String kind,
                                      @org.springframework.web.bind.annotation.RequestParam(defaultValue = "100") int limit, HttpServletRequest req) {
    Auth.require(req, "platform_admin");
    String k = kind == null || kind.isBlank() ? null : Check.oneOf(kind, "Kind", com.courthub.billing.PlatformLog.KINDS);
    return obj("activity", log.recent(k, null, Math.max(1, Math.min(limit, 500))));
  }

  /** Onboard a business. With no adminPassword the owner is emailed a link to choose their own (valid 7 days). */
  @PostMapping("/tenants")
  @ResponseStatus(HttpStatus.CREATED)
  @Transactional
  public Map<String, Object> create(@RequestBody(required = false) Map<String, Object> body, HttpServletRequest req) {
    var cu = Auth.require(req, "platform_admin");
    Map<String, Object> b = Check.body(body);
    int trial = b.get("trialDays") == null ? 0 : Check.integer(b.get("trialDays"), "Trial days", 0, 365);
    var created = creator.create(b, "platform", trial);
    TenantRow t = created.tenant();
    boolean invited = b.get("adminPassword") == null || "".equals(b.get("adminPassword"));
    if (invited) {
      String token = tokens.create(created.user().id(), "reset_password", java.time.Duration.ofDays(7));
      mailer.send("account_ready", created.user().email(), obj("name", created.user().name(), "tenantName", t.name(), "role", "owner",
          "link", mailer.link("reset/" + token)), t.id(), null);
    }
    log.add("business", t, "added on the " + planName(t.planId()) + " plan" + (trial > 0 ? " with a " + trial + "-day trial" : ""), cu.user().email());
    return obj("tenant", tenants.tenantOut(t), "invited", invited);
  }

  @PatchMapping("/tenants/{id}")
  @Transactional
  public Map<String, Object> update(@PathVariable String id, @RequestBody(required = false) Map<String, Object> body, HttpServletRequest req) {
    String by = Auth.require(req, "platform_admin").user().email();
    TenantRow t = business(id);
    Map<String, Object> b = Check.body(body);
    if (b.containsKey("name") || b.containsKey("location")) {
      String name = b.containsKey("name") ? Check.str(b.get("name"), "Business name", 80).trim() : t.name();
      String location = b.containsKey("location") ? Check.str(b.get("location"), "Location", 120, true).trim() : t.location();
      if (name.isEmpty()) throw ApiException.bad("Enter the business name");
      if (!name.equals(t.name()) || !location.equals(t.location())) {
        jdbc.sql("UPDATE tenants SET name = ?, location = ? WHERE id = ?").params(name, location, t.id()).update();
        log.add("business", t, name.equals(t.name()) ? "location changed to " + (location.isEmpty() ? "(empty)" : location) : "renamed to " + name, by);
        orders.menuChanged(t.id());
      }
    }
    if (b.containsKey("planId")) {
      String planId = Check.oneOf(b.get("planId"), "Plan", jdbc.sql("SELECT id FROM plans").query(String.class).list());
      if (!planId.equals(t.planId())) {
        billing.changePlan(t, planId); // also moves a live Razorpay subscription to the new price
        log.add("business", t, "plan changed from " + planName(t.planId()) + " to " + planName(planId), by);
        orders.menuChanged(t.id());
      }
    }
    if (b.containsKey("status")) {
      String status = Check.oneOf(b.get("status"), "Status", List.of("active", "suspended"));
      String reason = Check.str(b.get("reason"), "Reason", 200, true).trim();
      if (!status.equals(t.status())) {
        jdbc.sql("UPDATE tenants SET status = ? WHERE id = ?").params(status, t.id()).update();
        log.add("business", t, ("suspended".equals(status) ? "suspended" : "reactivated") + (reason.isEmpty() ? "" : " (" + reason + ")"), by);
        orders.menuChanged(t.id());
      }
    }
    if (b.containsKey("extendTrialDays")) {
      int days = Check.integer(b.get("extendTrialDays"), "Days", 1, 365);
      OffsetDateTime from = t.trialEndsAt() != null && t.trialEndsAt().isAfter(OffsetDateTime.now()) ? t.trialEndsAt() : OffsetDateTime.now();
      // A business that is already subscribed keeps its status; the trial date only moves its first charge in our records.
      jdbc.sql("""
          UPDATE tenants SET trial_ends_at = ?, billing_updated_at = now(),
            billing_status = CASE WHEN billing_status IN ('authenticated','active','past_due') THEN billing_status ELSE 'trialing' END
          WHERE id = ?""").params(from.plusDays(days), t.id()).update();
      log.add("business", t, "trial extended by " + days + " days", by);
    }
    return obj("tenant", tenants.tenantOut(tenants.byId(t.id()).orElseThrow()));
  }

  private String planName(String id) {
    return jdbc.sql("SELECT name FROM plans WHERE id = ?").param(id).query(String.class).single();
  }

  /** Recent emails. With the development mailer the text is included, so links (reset, confirm) can be followed. */
  @GetMapping("/emails")
  public Map<String, Object> emails(HttpServletRequest req) {
    Auth.require(req, "platform_admin");
    boolean showBody = "mock".equals(mailer.provider());
    List<Map<String, Object>> rows = camel(jdbc.sql("""
        SELECT e.id, e.to_email, e.template, e.subject, e.status, e.attempts, e.error, e.created_at, e.sent_at, e.body_text, t.name AS tenant_name
        FROM emails e LEFT JOIN tenants t ON t.id = e.tenant_id ORDER BY e.created_at DESC LIMIT 100""").query().listOfRows());
    if (!showBody) rows.forEach(r -> r.remove("bodyText"));
    return obj("provider", mailer.provider(), "emails", rows);
  }
}
