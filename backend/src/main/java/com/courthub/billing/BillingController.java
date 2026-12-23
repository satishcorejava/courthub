package com.courthub.billing;

import static com.courthub.common.Rows.camel;
import static com.courthub.common.Rows.obj;

import com.courthub.auth.Auth;
import com.courthub.common.ApiException;
import com.courthub.common.Check;
import com.courthub.tenant.TenantRow;
import com.courthub.tenant.TenantService;
import jakarta.servlet.http.HttpServletRequest;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.util.Map;
import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/** The owner's Billing tab: subscribe (UPI AutoPay / card mandate), change plan, cancel, payment history. */
@RestController
@RequestMapping("/api/admin/billing")
public class BillingController {
  private final JdbcClient jdbc;
  private final TenantService tenants;
  private final BillingService billing;

  public BillingController(JdbcClient jdbc, TenantService tenants, BillingService billing) {
    this.jdbc = jdbc;
    this.tenants = tenants;
    this.billing = billing;
  }

  private Auth.CurrentUser owner(HttpServletRequest req) {
    return Auth.require(req, "court_admin");
  }

  private SubscriptionGateway gateway() {
    SubscriptionGateway g = billing.gateway();
    if (g == null) throw ApiException.conflict("Online subscription billing is not set up on this platform yet", "BILLING_OFF");
    return g;
  }

  private Map<String, Object> out(TenantRow t) {
    boolean subscribed = BillingService.SUBSCRIBED.contains(t.billingStatus());
    return obj("state", billing.state(t), "provider", billing.provider(), "planId", t.planId(),
        "subscription", obj("id", t.razorpaySubscriptionId(), "planId", t.subscriptionPlanId(), "subscribed", subscribed,
            "currentPeriodEnd", t.currentPeriodEnd()),
        "plans", plans(t),
        "usage", billing.limits().usage(t),
        "stallCount", jdbc.sql("SELECT COUNT(*) FROM stalls WHERE tenant_id = ? AND NOT archived").param(t.id()).query(Integer.class).single(),
        "invoices", camel(jdbc.sql("SELECT i.payment_id, i.plan_id, (SELECT name FROM plans WHERE id = i.plan_id) AS plan_name, i.feature, f.name AS feature_name, i.months, i.amount_cents, i.currency, i.paid_at FROM billing_invoices i LEFT JOIN features f ON f.key = i.feature WHERE i.tenant_id = ? ORDER BY i.paid_at DESC LIMIT 50")
            .param(t.id()).query().listOfRows()));
  }

  /** Every plan with its limits, and what this business would be over on each. */
  private java.util.List<Map<String, Object>> plans(TenantRow t) {
    var list = camel(jdbc.sql("SELECT id, name, price_cents, currency, max_stalls, max_staff, max_tables, max_items, max_messages, notifications, white_label, features FROM plans WHERE on_sale OR id = ? ORDER BY sort")
        .param(t.planId()).query().listOfRows());
    for (Map<String, Object> p : list) p.put("over", billing.limits().overOn(t, (String) p.get("id")));
    return list;
  }

  /** Plans this owner may choose: those on sale, and the one they are already on. */
  private java.util.List<String> offered(TenantRow t) {
    return jdbc.sql("SELECT id FROM plans WHERE on_sale OR id = ?").param(t.planId()).query(String.class).list();
  }

  @GetMapping
  public Map<String, Object> get(HttpServletRequest req) {
    return out(owner(req).tenant());
  }

  /**
   * Starts a subscription. During a trial the first charge is scheduled for the day the trial ends; the owner only
   * authorises the mandate now. Returns what the browser needs to open Razorpay Checkout.
   */
  @PostMapping("/subscribe")
  public Map<String, Object> subscribe(@RequestBody(required = false) Map<String, Object> body, HttpServletRequest req) {
    Auth.CurrentUser cu = owner(req);
    TenantRow t = cu.tenant();
    SubscriptionGateway g = gateway();
    if ("manual".equals(t.billingStatus())) throw ApiException.conflict("Your plan is billed by the platform directly. Contact support to change it.", "MANUAL_BILLING");
    if (BillingService.SUBSCRIBED.contains(t.billingStatus())) throw ApiException.conflict("You already have a subscription. Use Change plan instead.", "ALREADY_SUBSCRIBED");
    String planId = Check.oneOf(Check.body(body).getOrDefault("planId", t.planId()), "Plan", offered(t));
    Map<String, Object> plan = billing.plan(planId);
    billing.checkFits(t, plan);
    Instant startAt = t.trialEndsAt() != null && t.trialEndsAt().isAfter(OffsetDateTime.now().plusMinutes(10)) ? t.trialEndsAt().toInstant() : null;
    String subId;
    try {
      subId = g.createSubscription(billing.providerPlanFor(plan), startAt, Map.of("tenant", t.slug(), "plan", planId));
    } catch (IllegalStateException e) {
      throw new ApiException(502, "Could not start the subscription: " + e.getMessage(), "BILLING_PROVIDER_ERROR");
    }
    jdbc.sql("UPDATE tenants SET razorpay_subscription_id = ?, subscription_plan_id = ? WHERE id = ?").params(subId, planId, t.id()).update();
    return obj("checkout", obj("provider", g.name(), "keyId", g.keyId(), "subscriptionId", subId, "name", "CourtHub " + plan.get("name"),
        "description", t.name() + ": " + plan.get("name") + " plan, monthly", "amountCents", plan.get("price_cents"), "currency", plan.get("currency"),
        "firstChargeAt", startAt, "prefill", obj("name", cu.user().name(), "email", cu.user().email())));
  }

  /** The browser hands back Checkout's proof that the mandate was authorised. Webhooks confirm it again later. */
  @PostMapping("/confirm")
  public Map<String, Object> confirm(@RequestBody(required = false) Map<String, Object> body, HttpServletRequest req) {
    TenantRow t = owner(req).tenant();
    SubscriptionGateway g = gateway();
    if (t.razorpaySubscriptionId().isBlank()) throw ApiException.conflict("Start the subscription first", "NOT_STARTED");
    if (BillingService.SUBSCRIBED.contains(t.billingStatus())) return out(t);
    if (!g.verifyCheckout(t.razorpaySubscriptionId(), Check.body(body))) {
      throw new ApiException(402, "The subscription was not authorised. You can try again.", "PAYMENT_FAILED");
    }
    boolean trial = t.trialEndsAt() != null && t.trialEndsAt().isAfter(OffsetDateTime.now());
    String planId = t.subscriptionPlanId().isBlank() ? t.planId() : t.subscriptionPlanId();
    if (trial || !"mock".equals(g.name())) {
      // Razorpay: the first charge (now, or at trial end) is reported by the subscription.charged webhook.
      jdbc.sql("UPDATE tenants SET billing_status = 'authenticated', plan_id = ?, billing_updated_at = now() WHERE id = ?").params(planId, t.id()).update();
    } else {
      // Development stand-in: behave as if the first month was charged straight away.
      jdbc.sql("UPDATE tenants SET billing_status = 'active', plan_id = ?, current_period_end = ?, billing_updated_at = now() WHERE id = ?")
          .params(planId, OffsetDateTime.now().plusMonths(1), t.id()).update();
      Map<String, Object> plan = billing.plan(planId);
      SubscriptionGateway.Payment p = new SubscriptionGateway.Payment("mock_pay_" + UUID.randomUUID().toString().substring(0, 12),
          ((Number) plan.get("price_cents")).longValue(), (String) plan.get("currency"));
      billing.recordInvoice(tenants.byId(t.id()).orElseThrow(), t.razorpaySubscriptionId(), p);
      billing.email(t.id(), "receipt", Map.of("payment", p));
    }
    billing.email(t.id(), "started", Map.of());
    return out(tenants.byId(t.id()).orElseThrow());
  }

  @PostMapping("/change-plan")
  public Map<String, Object> changePlan(@RequestBody(required = false) Map<String, Object> body, HttpServletRequest req) {
    TenantRow t = owner(req).tenant();
    if (!BillingService.SUBSCRIBED.contains(t.billingStatus()) && !"trialing".equals(t.billingStatus())) {
      throw ApiException.conflict("Subscribe first, then you can change plan here", "NOT_SUBSCRIBED");
    }
    String planId = Check.oneOf(Check.body(body).get("planId"), "Plan", offered(t));
    billing.changePlan(t, planId);
    return out(tenants.byId(t.id()).orElseThrow());
  }

  /** Cancels at the end of the paid period (or straight away during a trial: nothing has been charged). */
  @PostMapping("/cancel")
  public Map<String, Object> cancel(HttpServletRequest req) {
    TenantRow t = owner(req).tenant();
    SubscriptionGateway g = gateway();
    if (!BillingService.SUBSCRIBED.contains(t.billingStatus())) throw ApiException.conflict("There is no active subscription to cancel", "NOT_SUBSCRIBED");
    boolean charged = t.currentPeriodEnd() != null;
    try {
      g.cancel(t.razorpaySubscriptionId(), charged);
    } catch (IllegalStateException e) {
      throw new ApiException(502, "Could not cancel: " + e.getMessage(), "BILLING_PROVIDER_ERROR");
    }
    jdbc.sql("UPDATE tenants SET billing_status = 'cancelled', billing_updated_at = now() WHERE id = ?").param(t.id()).update();
    billing.email(t.id(), "cancelled", Map.of());
    return out(tenants.byId(t.id()).orElseThrow());
  }
}
