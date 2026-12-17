package com.courthub.billing;

import static com.courthub.common.Rows.obj;

import com.courthub.common.ApiException;
import com.courthub.common.Http;
import com.courthub.config.AppProperties;
import com.courthub.email.Mailer;
import com.courthub.tenant.TenantRow;
import com.courthub.tenant.TenantService;
import java.time.Duration;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;

/**
 * Subscription billing rules. billing_status: manual (billed by the platform by hand, never paused), trialing,
 * authenticated (mandate set up, first charge at trial end), active, past_due (charge failed, retrying),
 * halted (retries failed), cancelled (runs to the end of the paid period).
 * A trial that ends without a subscription, or halted payments, get a grace period; then online ordering pauses.
 */
@Service
public class BillingService {
  private static final Logger log = LoggerFactory.getLogger(BillingService.class);
  public static final List<String> SUBSCRIBED = List.of("authenticated", "active", "past_due");

  private final JdbcClient jdbc;
  private final TenantService tenants;
  private final Mailer mailer;
  private final SubscriptionGateway gateway;
  private final int graceDays;

  private final Limits limits;

  public BillingService(JdbcClient jdbc, TenantService tenants, Mailer mailer, AppProperties props, Http http, Limits limits) {
    this.limits = limits;
    this.jdbc = jdbc;
    this.tenants = tenants;
    this.mailer = mailer;
    AppProperties.Billing b = props.billing();
    this.gateway = b == null ? null : switch (b.provider()) {
      case "razorpay" -> new SubscriptionGateway.Razorpay(b.keyId(), b.keySecret(), b.webhookSecret(), http);
      case "mock" -> new SubscriptionGateway.Mock();
      default -> null;
    };
    this.graceDays = b == null ? 3 : b.graceDays();
    log.info("Plan billing: {}", gateway == null ? "off (nothing charged or paused)" : gateway.name());
  }

  public SubscriptionGateway gateway() {
    return gateway;
  }

  public String provider() {
    return gateway == null ? "none" : gateway.name();
  }

  // ---------------------------------------------------------------- can this business take orders?

  public Map<String, Object> state(TenantRow t) {
    long now = System.currentTimeMillis();
    Long trialEnd = t.trialEndsAt() == null ? null : t.trialEndsAt().toInstant().toEpochMilli();
    Long periodEnd = t.currentPeriodEnd() == null ? null : t.currentPeriodEnd().toInstant().toEpochMilli();
    long grace = Duration.ofDays(graceDays).toMillis();
    String status = t.billingStatus();
    String level = "ok", message = "";
    Long lockAt = null;
    switch (status) {
      case "manual", "active" -> { }
      case "authenticated" -> {
        if (trialEnd != null && trialEnd > now) message = "Subscribed. Your first payment is taken when the trial ends in " + days(trialEnd - now) + " day(s).";
      }
      case "past_due" -> {
        level = "warn";
        message = "Your last subscription payment failed. Razorpay will retry it; make sure your UPI AutoPay or card is working.";
      }
      case "halted" -> {
        lockAt = (t.billingUpdatedAt() == null ? now : t.billingUpdatedAt().toInstant().toEpochMilli()) + grace;
        level = "warn";
        message = "Your subscription payments failed. Subscribe again within " + days(lockAt - now) + " day(s) to keep taking orders.";
      }
      case "cancelled" -> {
        lockAt = periodEnd != null ? periodEnd : trialEnd != null ? trialEnd : now;
        level = "warn";
        message = "Your subscription is cancelled. Online ordering stays on until " + Instant.ofEpochMilli(lockAt).toString().substring(0, 10) + ".";
      }
      default -> { // trialing
        if (trialEnd != null && now < trialEnd) {
          level = "info";
          message = "Free trial: " + days(trialEnd - now) + " day(s) left. Subscribe any time; you are only charged when the trial ends.";
        } else if (trialEnd != null) {
          lockAt = trialEnd + grace;
          level = "warn";
          message = "Your free trial has ended. Subscribe within " + days(lockAt - now) + " day(s) to keep taking orders.";
        }
      }
    }
    boolean locked = gateway != null && lockAt != null && now >= lockAt;
    return obj("status", status, "level", locked ? "locked" : level, "canTakeOrders", !locked,
        "message", locked ? "Online ordering is paused because the subscription is not active. Subscribe on the Billing tab to turn it back on." : message,
        "trialEndsAt", t.trialEndsAt(), "trialDaysLeft", trialEnd == null ? null : days(trialEnd - now),
        "currentPeriodEnd", t.currentPeriodEnd(), "enforced", gateway != null);
  }

  public boolean canTakeOrders(TenantRow t) {
    return Boolean.TRUE.equals(state(t).get("canTakeOrders"));
  }

  private static long days(long ms) {
    return Math.max(0, (long) Math.ceil(ms / 86_400_000.0));
  }

  // ---------------------------------------------------------------- plans, invoices, plan changes

  /** Razorpay plan id for one of our plans, created on first use and again if the price changes. */
  public String providerPlanFor(Map<String, Object> plan) {
    String existing = (String) plan.get("razorpay_plan_id");
    long price = ((Number) plan.get("price_cents")).longValue();
    if (existing != null && !existing.isBlank() && ((Number) plan.get("razorpay_plan_amount")).longValue() == price) return existing;
    String id = gateway.createPlan("CourtHub " + plan.get("name"), price, (String) plan.get("currency"));
    jdbc.sql("UPDATE plans SET razorpay_plan_id = ?, razorpay_plan_amount = ? WHERE id = ?").params(id, price, plan.get("id")).update();
    return id;
  }

  public Map<String, Object> plan(String id) {
    return jdbc.sql("SELECT * FROM plans WHERE id = ?").param(id).query().listOfRows().stream().findFirst()
        .orElseThrow(() -> ApiException.bad("Unknown plan"));
  }

  public void recordInvoice(TenantRow t, String subscriptionId, SubscriptionGateway.Payment p) {
    jdbc.sql("""
        INSERT INTO billing_invoices (id, tenant_id, payment_id, subscription_id, plan_id, amount_cents, currency)
        VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (payment_id) DO NOTHING""")
        .params(UUID.randomUUID(), t.id(), p.id(), subscriptionId, t.subscriptionPlanId().isBlank() ? t.planId() : t.subscriptionPlanId(),
            p.amountCents(), p.currency()).update();
  }

  /** Checks stall limits, updates the Razorpay subscription if there is one, then records the new plan. */
  public void changePlan(TenantRow t, String planId) {
    Map<String, Object> p = plan(planId);
    checkFits(t, p);
    boolean subscribed = SUBSCRIBED.contains(t.billingStatus()) && !t.razorpaySubscriptionId().isBlank();
    if (subscribed && gateway != null) {
      try {
        gateway.changePlan(t.razorpaySubscriptionId(), providerPlanFor(p));
      } catch (IllegalStateException e) {
        throw new ApiException(502, "Could not change the subscription: " + e.getMessage(), "BILLING_PROVIDER_ERROR");
      }
    }
    jdbc.sql("UPDATE tenants SET plan_id = ?, subscription_plan_id = ?, billing_updated_at = now() WHERE id = ?")
        .params(planId, subscribed ? planId : t.subscriptionPlanId(), t.id()).update();
  }

  /** Refuses a plan whose limits this business is already over (stalls, staff, tables, menu items). */
  public void checkFits(TenantRow t, Map<String, Object> p) {
    var over = limits.overOn(t, (String) p.get("id"));
    if (!over.isEmpty()) {
      String what = over.stream().map(o -> o.get("used") + " " + String.valueOf(o.get("label")).toLowerCase() + " (allows " + o.get("limit") + ")")
          .collect(java.util.stream.Collectors.joining(", "));
      throw ApiException.conflict(t.name() + " has " + what + " on the " + p.get("name") + " plan. Remove some first.", "PLAN_LIMIT");
    }
  }

  public Limits limits() {
    return limits;
  }

  // ---------------------------------------------------------------- emails

  /** Billing emails to a business's owners, each sent once per event (dedupe keys). */
  public void email(UUID tenantId, String kind, Map<String, Object> extra) {
    TenantRow t = tenants.byId(tenantId).orElseThrow();
    Map<String, Object> p = plan(t.subscriptionPlanId().isBlank() ? t.planId() : t.subscriptionPlanId());
    Map<String, Object> d = new HashMap<>(Map.of("planName", p.get("name"), "amountCents", p.get("price_cents"), "currency", p.get("currency")));
    String sub = t.razorpaySubscriptionId();
    switch (kind) {
      case "started" -> {
        boolean trial = t.trialEndsAt() != null && t.trialEndsAt().isAfter(OffsetDateTime.now());
        if (trial) d.put("firstChargeAt", t.trialEndsAt());
        mailer.toOwners(t, "subscription_started", d, "started:" + sub);
      }
      case "receipt" -> {
        SubscriptionGateway.Payment pay = (SubscriptionGateway.Payment) extra.get("payment");
        d.putAll(Map.of("amountCents", pay.amountCents(), "currency", pay.currency(), "paymentId", pay.id(), "at", OffsetDateTime.now()));
        if (t.currentPeriodEnd() != null) d.put("periodEnd", t.currentPeriodEnd());
        mailer.toOwners(t, "payment_receipt", d, "receipt:" + pay.id());
      }
      case "failed" -> mailer.toOwners(t, "payment_failed", d, "failed:" + sub + ":" + java.time.LocalDate.now());
      case "halted" -> {
        d.put("pauseAt", OffsetDateTime.now().plusDays(graceDays));
        mailer.toOwners(t, "subscription_halted", d, "halted:" + sub);
      }
      case "cancelled" -> {
        Object until = t.currentPeriodEnd() != null ? t.currentPeriodEnd() : t.trialEndsAt();
        if (until != null) d.put("until", until);
        mailer.toOwners(t, "subscription_cancelled", d, "cancelled:" + sub);
      }
      default -> { }
    }
  }

  // ---------------------------------------------------------------- webhooks

  /** Applies a Razorpay subscription webhook to the business it belongs to. */
  public String applyEvent(SubscriptionGateway.Event ev) {
    if (ev.subscriptionId() == null) return "ignored";
    TenantRow t = jdbc.sql("SELECT * FROM tenants WHERE razorpay_subscription_id = ?").param(ev.subscriptionId()).query(TenantRow.class).optional().orElse(null);
    if (t == null) return "ignored";
    String plan = t.subscriptionPlanId().isBlank() ? t.planId() : t.subscriptionPlanId();
    String result;
    switch (ev.event()) {
      case "subscription.authenticated" -> {
        jdbc.sql("UPDATE tenants SET billing_status = 'authenticated', plan_id = ?, billing_updated_at = now() WHERE id = ?").params(plan, t.id()).update();
        result = "authenticated";
      }
      case "subscription.activated", "subscription.charged" -> {
        jdbc.sql("UPDATE tenants SET billing_status = 'active', plan_id = ?, current_period_end = COALESCE(?, current_period_end), billing_updated_at = now() WHERE id = ?")
            .params(plan, ev.currentEnd(), t.id()).update();
        result = ev.event().endsWith("charged") ? "charged" : "active";
        if (ev.event().endsWith("charged") && ev.payment() != null) {
          recordInvoice(tenants.byId(t.id()).orElseThrow(), ev.subscriptionId(), ev.payment());
          email(t.id(), "receipt", Map.of("payment", ev.payment()));
        }
      }
      case "subscription.pending" -> {
        jdbc.sql("UPDATE tenants SET billing_status = 'past_due', billing_updated_at = now() WHERE id = ?").param(t.id()).update();
        result = "past_due";
      }
      case "subscription.halted" -> {
        jdbc.sql("UPDATE tenants SET billing_status = 'halted', billing_updated_at = now() WHERE id = ?").param(t.id()).update();
        result = "halted";
      }
      case "subscription.cancelled", "subscription.completed" -> {
        jdbc.sql("UPDATE tenants SET billing_status = 'cancelled', current_period_end = COALESCE(?, current_period_end), billing_updated_at = now() WHERE id = ?")
            .params(ev.currentEnd(), t.id()).update();
        result = "cancelled";
      }
      default -> {
        return "ignored";
      }
    }
    switch (result) {
      case "authenticated", "active" -> email(t.id(), "started", Map.of());
      case "past_due" -> email(t.id(), "failed", Map.of());
      case "halted" -> email(t.id(), "halted", Map.of());
      case "cancelled" -> email(t.id(), "cancelled", Map.of());
      default -> { }
    }
    return result;
  }

  // ---------------------------------------------------------------- reminders

  /** Hourly: trial ends soon, trial ended, ordering paused. Each email once per trial end date. */
  @Scheduled(fixedRate = 3_600_000, initialDelay = 60_000)
  public void reminders() {
    if (gateway == null) return;
    long now = System.currentTimeMillis(), grace = Duration.ofDays(graceDays).toMillis();
    for (TenantRow t : jdbc.sql("SELECT * FROM tenants WHERE status = 'active' AND billing_status = 'trialing' AND trial_ends_at IS NOT NULL").query(TenantRow.class).list()) {
      long end = t.trialEndsAt().toInstant().toEpochMilli();
      String key = t.id() + ":" + t.trialEndsAt().toInstant();
      if (end > now && end - now <= Duration.ofDays(3).toMillis()) {
        mailer.toOwners(t, "trial_ending", obj("trialEndsAt", t.trialEndsAt(), "days", days(end - now)), "trial_ending:" + key);
      } else if (end <= now && now < end + grace) {
        mailer.toOwners(t, "trial_ended", obj("trialEndsAt", t.trialEndsAt(), "pauseAt", Instant.ofEpochMilli(end + grace).atOffset(java.time.ZoneOffset.UTC)), "trial_ended:" + key);
      } else if (now >= end + grace) {
        mailer.toOwners(t, "ordering_paused", Map.of(), "paused:trial:" + key);
      }
    }
    for (TenantRow t : jdbc.sql("SELECT * FROM tenants WHERE status = 'active' AND billing_status IN ('halted','cancelled')").query(TenantRow.class).list()) {
      if (!canTakeOrders(t)) mailer.toOwners(t, "ordering_paused", Map.of(), "paused:" + t.id() + ":" + t.billingStatus() + ":" + t.billingUpdatedAt());
    }
  }
}
