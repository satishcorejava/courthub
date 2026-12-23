package com.courthub.billing;

import static com.courthub.common.Rows.obj;

import com.courthub.auth.Auth;
import com.courthub.common.ApiException;
import com.courthub.common.Check;
import com.courthub.orders.OrderService;
import com.courthub.tenant.TenantRow;
import com.courthub.tenant.TenantService;
import jakarta.servlet.http.HttpServletRequest;
import java.util.Map;
import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;

/**
 * Plans and add-ons. Owners see what they have and ask for more; the platform switches add-ons on (paid or free)
 * and off for any business.
 */
@RestController
public class FeaturesController {
  private final Features features;
  private final TenantService tenants;
  private final OrderService orders;
  private final JdbcClient jdbc;
  private final AddOns addOns;
  private final Limits limits;
  private final PlatformLog log;

  public FeaturesController(Features features, TenantService tenants, OrderService orders, JdbcClient jdbc, AddOns addOns, Limits limits,
                            PlatformLog log) {
    this.log = log;
    this.limits = limits;
    this.addOns = addOns;
    this.features = features;
    this.tenants = tenants;
    this.orders = orders;
    this.jdbc = jdbc;
  }

  private Map<String, Object> plan(TenantRow t) {
    return jdbc.sql("SELECT id, name, price_cents AS \"priceCents\", currency FROM plans WHERE id = ?").param(t.planId()).query().singleRow();
  }

  private Map<String, Object> ownerView(TenantRow t) {
    // Add-ons taken off sale disappear for businesses that do not have them.
    var list = features.forTenant(t, false).stream().filter(f -> !Boolean.FALSE.equals(f.get("onSale")) || Boolean.TRUE.equals(f.get("on"))).toList();
    long addOns = jdbc.sql("""
        SELECT COALESCE(SUM(amount_cents / NULLIF(months, 0)), 0) FROM feature_grants g
        WHERE tenant_id = ? AND kind = 'paid' AND""" + " " + Features.LIVE).param(t.id()).query(Long.class).single();
    return obj("plan", plan(t), "features", list, "addOnMonthlyCents", addOns, "canPay", this.addOns.canPay(),
        "trialDays", Features.TRIAL_DAYS, "graceDays", features.graceDays(), "terms", terms(), "waiting", this.addOns.waiting(t.id()));
  }

  private static java.util.List<Map<String, Object>> terms() {
    return Features.TERMS.entrySet().stream().map(e -> obj("months", e.getKey(), "payFor", e.getValue())).toList();
  }

  // ---------------------------------------------------------------- owners

  @GetMapping("/api/admin/features")
  public Map<String, Object> mine(HttpServletRequest req) {
    return ownerView(Auth.require(req, "court_admin").tenant());
  }

  /** "Ask to turn on": CourtHub sees the request and gets in touch. */
  @PostMapping("/api/admin/features/{key}/request")
  public Map<String, Object> request(@PathVariable String key, HttpServletRequest req) {
    var cu = Auth.require(req, "court_admin");
    features.request(cu.tenant(), key, cu.user().email());
    return ownerView(cu.tenant());
  }

  @DeleteMapping("/api/admin/features/{key}/request")
  public Map<String, Object> cancelRequest(@PathVariable String key, HttpServletRequest req) {
    TenantRow t = Auth.require(req, "court_admin").tenant();
    features.cancelRequest(t, key);
    return ownerView(t);
  }

  /** The one free trial of an add-on. */
  @PostMapping("/api/admin/features/{key}/trial")
  public Map<String, Object> trial(@PathVariable String key, HttpServletRequest req) {
    var cu = Auth.require(req, "court_admin");
    features.startTrial(cu.tenant(), key, cu.user().email());
    orders.menuChanged(cu.tenant().id());
    return ownerView(cu.tenant());
  }

  /** Pay for {months: 1, 3, 6 or 12} of an add-on: returns what the browser needs to open Checkout. */
  @PostMapping("/api/admin/features/{key}/checkout")
  public Map<String, Object> checkout(@PathVariable String key, @RequestBody(required = false) Map<String, Object> body, HttpServletRequest req) {
    var cu = Auth.require(req, "court_admin");
    return addOns.checkout(cu.tenant(), cu.user().name(), cu.user().email(), key, Check.body(body).get("months"));
  }

  /** Pay a payment link the platform sent, from Billing. */
  @PostMapping("/api/admin/addon-payments/{id}/pay")
  public Map<String, Object> payLink(@PathVariable String id, HttpServletRequest req) {
    var cu = Auth.require(req, "court_admin");
    return addOns.payPending(cu.tenant(), cu.user().name(), cu.user().email(), id);
  }

  /** Checkout's proof of payment. */
  @PostMapping("/api/admin/addon-payments/{id}/confirm")
  public Map<String, Object> confirm(@PathVariable String id, @RequestBody(required = false) Map<String, Object> body, HttpServletRequest req) {
    TenantRow t = Auth.require(req, "court_admin").tenant();
    addOns.confirm(t, id, Check.body(body));
    return obj("payment", addOns.one(t, id), "features", ownerView(t));
  }

  /** One payment's state (after coming back from a payment link). */
  @GetMapping("/api/admin/addon-payments/{id}")
  public Map<String, Object> payment(@PathVariable String id, HttpServletRequest req) {
    return addOns.one(Auth.require(req, "court_admin").tenant(), id);
  }

  // ---------------------------------------------------------------- platform

  /** The catalogue, what each plan includes, and open requests from businesses. */
  @GetMapping("/api/platform/features")
  public Map<String, Object> catalogue(HttpServletRequest req) {
    Auth.require(req, "platform_admin");
    return obj("features", features.all(), "matrix", features.matrix(), "requests", features.openRequests());
  }

  /** Every business against every feature: {features, tenants: [{id, name, planName, status, on: {feature: {source, until}}}]}. */
  @GetMapping("/api/platform/entitlements")
  public Map<String, Object> entitlements(HttpServletRequest req) {
    Auth.require(req, "platform_admin");
    var on = features.entitlements();
    var rows = com.courthub.common.Rows.camel(jdbc.sql("""
        SELECT t.id, t.name, t.slug, t.status, t.business_type, t.plan_id, p.name AS plan_name FROM tenants t JOIN plans p ON p.id = t.plan_id
        ORDER BY lower(t.name)""").query().listOfRows());
    rows.forEach(r -> r.put("on", on.getOrDefault((UUID) r.get("id"), Map.of())));
    return obj("features", features.all(), "tenants", rows, "requests", features.openRequests());
  }

  private TenantRow business(String id) {
    UUID tid = OrderService.parseUuid(id);
    TenantRow t = tid == null ? null : tenants.byId(tid).orElse(null);
    if (t == null) throw ApiException.notFound("Business");
    return t;
  }

  private Map<String, Object> platformView(TenantRow t) {
    return obj("tenant", obj("id", t.id(), "name", t.name(), "slug", t.slug(), "currency", t.currency(), "plan", plan(t)),
        "features", features.forTenant(t, true), "usage", limits.usage(t), "payments", addOns.recent(t.id()), "canSendLinks", addOns.canPay(), "terms", terms());
  }

  @GetMapping("/api/platform/tenants/{id}/features")
  public Map<String, Object> forBusiness(@PathVariable String id, HttpServletRequest req) {
    Auth.require(req, "platform_admin");
    return platformView(business(id));
  }

  /** Switch an add-on on: {kind:"paid", months, amountCents?, reference, note?} or {kind:"free", until?, note}. */
  @PostMapping("/api/platform/tenants/{id}/features/{key}")
  public Map<String, Object> enable(@PathVariable String id, @PathVariable String key, @RequestBody(required = false) Map<String, Object> body,
                                    HttpServletRequest req) {
    var cu = Auth.require(req, "platform_admin");
    TenantRow t = business(id);
    Map<String, Object> b = Check.body(body);
    features.grant(t, key, b, cu.user().email());
    log.add("entitlement", t, features.feature(key).name() + ("paid".equals(b.get("kind")) ? " on, paid for " + b.get("months") + " month(s)"
        : " on, free " + (b.get("until") == null || String.valueOf(b.get("until")).isBlank() ? "with no end date" : "until " + b.get("until"))), cu.user().email());
    orders.menuChanged(t.id()); // open menus and staff screens pick it up
    return platformView(t);
  }

  /** Switch an add-on off now: {reason?}. */
  @PostMapping("/api/platform/tenants/{id}/features/{key}/stop")
  public Map<String, Object> stop(@PathVariable String id, @PathVariable String key, @RequestBody(required = false) Map<String, Object> body,
                                  HttpServletRequest req) {
    var cu = Auth.require(req, "platform_admin");
    TenantRow t = business(id);
    Object reason = body == null ? null : body.get("reason");
    String why = reason == null ? "" : Check.str(reason, "Reason", 200, true).trim();
    features.stop(t, key, why, cu.user().email());
    log.add("entitlement", t, features.feature(key).name() + " stopped" + (why.isEmpty() ? "" : " (" + why + ")"), cu.user().email());
    orders.menuChanged(t.id());
    return platformView(t);
  }

  /** Email the owner a payment link: {months, amountCents?, note?}. Paying it switches the add-on on. */
  @PostMapping("/api/platform/tenants/{id}/features/{key}/link")
  public Map<String, Object> sendLink(@PathVariable String id, @PathVariable String key, @RequestBody(required = false) Map<String, Object> body,
                                     HttpServletRequest req) {
    var cu = Auth.require(req, "platform_admin");
    TenantRow t = business(id);
    addOns.sendLink(t, key, Check.body(body), cu.user().email());
    log.add("entitlement", t, "payment link sent for " + features.feature(key).name(), cu.user().email());
    return platformView(t);
  }

  @PostMapping("/api/platform/tenants/{id}/addon-payments/{paymentId}/cancel")
  public Map<String, Object> cancelLink(@PathVariable String id, @PathVariable String paymentId, HttpServletRequest req) {
    var cu = Auth.require(req, "platform_admin");
    TenantRow t = business(id);
    addOns.cancelLink(t, paymentId, cu.user().email());
    log.add("entitlement", t, "payment link cancelled", cu.user().email());
    return platformView(t);
  }
}
