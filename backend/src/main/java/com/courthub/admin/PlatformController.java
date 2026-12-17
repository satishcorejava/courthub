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

  public PlatformController(JdbcClient jdbc, TenantService tenants, TenantCreator creator, OrderService orders,
                            com.courthub.billing.BillingService billing, com.courthub.email.Mailer mailer,
                            com.courthub.billing.Features features) {
    this.features = features;
    this.billing = billing;
    this.mailer = mailer;
    this.jdbc = jdbc;
    this.tenants = tenants;
    this.creator = creator;
    this.orders = orders;
  }

  private List<Map<String, Object>> plans() {
    return camel(jdbc.sql("SELECT id, name, price_cents, currency, max_stalls, notifications, white_label, features FROM plans ORDER BY sort")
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

  /** Onboard a business. Until email arrives (phase 3) the platform admin sets the owner's first password. */
  @PostMapping("/tenants")
  @ResponseStatus(HttpStatus.CREATED)
  public Map<String, Object> create(@RequestBody(required = false) Map<String, Object> body, HttpServletRequest req) {
    Auth.require(req, "platform_admin");
    var created = creator.create(Check.body(body), "platform", 0);
    return obj("tenant", tenants.tenantOut(created.tenant()));
  }

  @PatchMapping("/tenants/{id}")
  @Transactional
  public Map<String, Object> update(@PathVariable String id, @RequestBody(required = false) Map<String, Object> body, HttpServletRequest req) {
    Auth.require(req, "platform_admin");
    UUID tid = OrderService.parseUuid(id);
    TenantRow t = tid == null ? null : tenants.byId(tid).orElse(null);
    if (t == null) throw ApiException.notFound("Business");
    Map<String, Object> b = Check.body(body);
    if (b.containsKey("planId")) {
      String planId = Check.oneOf(b.get("planId"), "Plan", jdbc.sql("SELECT id FROM plans").query(String.class).list());
      billing.changePlan(t, planId); // also moves a live Razorpay subscription to the new price
    }
    if (b.containsKey("status")) {
      jdbc.sql("UPDATE tenants SET status = ? WHERE id = ?").params(Check.oneOf(b.get("status"), "Status", List.of("active", "suspended")), t.id()).update();
      orders.menuChanged(t.id());
    }
    if (b.containsKey("extendTrialDays")) {
      int days = Check.integer(b.get("extendTrialDays"), "Days", 1, 365);
      OffsetDateTime from = t.trialEndsAt() != null && t.trialEndsAt().isAfter(OffsetDateTime.now()) ? t.trialEndsAt() : OffsetDateTime.now();
      // A business that is already subscribed keeps its status; the trial date only moves its first charge in our records.
      jdbc.sql("""
          UPDATE tenants SET trial_ends_at = ?, billing_updated_at = now(),
            billing_status = CASE WHEN billing_status IN ('authenticated','active','past_due') THEN billing_status ELSE 'trialing' END
          WHERE id = ?""").params(from.plusDays(days), t.id()).update();
    }
    return obj("tenant", tenants.tenantOut(tenants.byId(t.id()).orElseThrow()));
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
