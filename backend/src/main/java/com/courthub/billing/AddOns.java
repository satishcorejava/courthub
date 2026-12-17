package com.courthub.billing;

import static com.courthub.common.Rows.camel;
import static com.courthub.common.Rows.obj;

import com.courthub.common.ApiException;
import com.courthub.common.Check;
import com.courthub.config.AppProperties;
import com.courthub.email.Mailer;
import com.courthub.orders.OrderService;
import com.courthub.tenant.TenantRow;
import com.courthub.tenant.TenantService;
import java.time.Duration;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Owners paying for add-ons themselves: a one-time payment for 1, 3, 6 or 12 months (a year costs ten), in Checkout
 * on Billing or through a payment link the platform sends. Paid time switches the add-on on; nothing renews by itself.
 * Owners are reminded before paid time or a trial runs out, and paid time keeps working for a few grace days.
 */
@Service
public class AddOns {
  private static final Logger log = LoggerFactory.getLogger(AddOns.class);
  static final int LINK_DAYS = 7;

  private final JdbcClient jdbc;
  private final Features features;
  private final BillingService billing;
  private final TenantService tenants;
  private final OrderService orders;
  private final Mailer mailer;
  private final AppProperties props;

  public AddOns(JdbcClient jdbc, Features features, BillingService billing, TenantService tenants, OrderService orders, Mailer mailer,
                AppProperties props) {
    this.jdbc = jdbc;
    this.features = features;
    this.billing = billing;
    this.tenants = tenants;
    this.orders = orders;
    this.mailer = mailer;
    this.props = props;
  }

  record Row(UUID id, UUID tenantId, String feature, Integer months, Long amountCents, String currency, String via, String status,
             String orderId, String linkId, String linkUrl, String paymentId, UUID grantId, String note, String createdBy,
             OffsetDateTime createdAt, OffsetDateTime expiresAt, OffsetDateTime paidAt) {}

  public boolean canPay() {
    return billing.gateway() != null;
  }

  private SubscriptionGateway gateway() {
    SubscriptionGateway g = billing.gateway();
    if (g == null) throw ApiException.conflict("Online payments for add-ons are not set up yet. Ask CourtHub to switch it on.", "BILLING_OFF");
    return g;
  }

  /** The add-on, if this business can pay for it: not in the plan, and not already free with no end date. */
  private Features.Feature buyable(TenantRow t, String key) {
    Features.Feature f = features.feature(key);
    if (features.planIncludes(t.planId()).contains(key)) throw ApiException.conflict(f.name() + " is already part of the plan", "IN_PLAN");
    boolean freeForever = jdbc.sql("""
        SELECT EXISTS (SELECT 1 FROM feature_grants WHERE tenant_id = ? AND feature = ? AND kind IN ('free', 'legacy')
          AND ended_at IS NULL AND ends_at IS NULL)""").params(t.id(), key).query(Boolean.class).single();
    if (freeForever) throw ApiException.conflict(f.name() + " is free for this business with no end date", "FREE");
    return f;
  }

  private Row row(TenantRow t, String id) {
    UUID pid = OrderService.parseUuid(id);
    Row r = pid == null ? null : jdbc.sql("SELECT * FROM addon_payments WHERE id = ? AND tenant_id = ?").params(pid, t.id()).query(Row.class).optional().orElse(null);
    if (r == null) throw ApiException.notFound("Payment");
    return r;
  }

  // ---------------------------------------------------------------- owners paying on Billing

  /** Starts a one-time payment for some months of an add-on and returns what the browser needs to open Checkout. */
  @Transactional
  public Map<String, Object> checkout(TenantRow t, String name, String email, String key, Object monthsIn) {
    SubscriptionGateway g = gateway();
    Features.Feature f = buyable(t, key);
    // Off sale: nobody new can buy it, but a business that has it can renew.
    if (!f.sold() && !features.has(t, key)) throw ApiException.conflict(f.name() + " is not offered at the moment", "NOT_ON_SALE");
    int months = Check.integer(monthsIn, "Months", 1, 12);
    if (!Features.TERMS.containsKey(months)) throw ApiException.bad("Choose 1, 3, 6 or 12 months");
    long amount = Features.price(f, months);
    UUID id = UUID.randomUUID();
    String order = order(g, t, f, id, months, amount);
    jdbc.sql("""
        INSERT INTO addon_payments (id, tenant_id, feature, months, amount_cents, currency, via, order_id, created_by, expires_at)
        VALUES (?, ?, ?, ?, ?, ?, 'checkout', ?, ?, ?)""")
        .params(id, t.id(), key, months, amount, t.currency(), order, email, OffsetDateTime.now().plusDays(1)).update();
    return checkoutOut(g, t, f, id, order, months, amount, name, email);
  }

  /** Pays a payment link from Billing (the owner is signed in, so Checkout opens here instead of the link's page). */
  @Transactional
  public Map<String, Object> payPending(TenantRow t, String name, String email, String paymentId) {
    SubscriptionGateway g = gateway();
    Row r = row(t, paymentId);
    if (!"pending".equals(r.status()) || r.expiresAt().isBefore(OffsetDateTime.now())) {
      throw ApiException.conflict("This payment request is no longer open", "NOT_OPEN");
    }
    Features.Feature f = features.feature(r.feature());
    String order = order(g, t, f, r.id(), r.months(), r.amountCents());
    jdbc.sql("UPDATE addon_payments SET order_id = ? WHERE id = ?").params(order, r.id()).update();
    return checkoutOut(g, t, f, r.id(), order, r.months(), r.amountCents(), name, email);
  }

  private static String order(SubscriptionGateway g, TenantRow t, Features.Feature f, UUID id, int months, long amount) {
    try {
      return g.createOrder(amount, t.currency(), "addon-" + id.toString().substring(0, 8),
          Map.of("tenant", t.slug(), "feature", f.key(), "months", String.valueOf(months), "payment", id.toString()));
    } catch (IllegalStateException e) {
      throw new ApiException(502, "Could not start the payment: " + e.getMessage(), "BILLING_PROVIDER_ERROR");
    }
  }

  private Map<String, Object> checkoutOut(SubscriptionGateway g, TenantRow t, Features.Feature f, UUID id, String order, int months, long amount,
                                          String name, String email) {
    OffsetDateTime start = features.paidStart(t.id(), f.key());
    return obj("paymentId", id, "checkout", obj("provider", g.name(), "keyId", g.keyId(), "orderId", order, "name", "CourtHub",
        "description", f.name() + ", " + months + " month" + (months == 1 ? "" : "s"), "amountCents", amount, "currency", t.currency(),
        "startsAt", start, "endsAt", start.plusMonths(months), "prefill", obj("name", name, "email", email)));
  }

  /** The browser hands back Checkout's proof of payment. Webhooks confirm it again (once). */
  @Transactional
  public Row confirm(TenantRow t, String paymentId, Map<String, Object> payload) {
    SubscriptionGateway g = gateway();
    Row r = row(t, paymentId);
    if ("paid".equals(r.status())) return r;
    if (!"pending".equals(r.status()) || r.orderId() == null) throw ApiException.conflict("This payment is no longer open", "NOT_OPEN");
    if (!g.verifyOrder(r.orderId(), payload)) throw new ApiException(402, "The payment did not go through. Nothing was charged; you can try again.", "PAYMENT_FAILED");
    String pid = payload.get("razorpay_payment_id") instanceof String s ? s : "mock_pay_" + UUID.randomUUID().toString().substring(0, 12);
    markPaid(r.id(), pid);
    return jdbc.sql("SELECT * FROM addon_payments WHERE id = ?").param(r.id()).query(Row.class).single();
  }

  /** Records a payment once: switches the add-on on, adds it to the payment history and emails a receipt. */
  boolean markPaid(UUID id, String gatewayPaymentId) {
    int n = jdbc.sql("UPDATE addon_payments SET status = 'paid', paid_at = now(), payment_id = ? WHERE id = ? AND status IN ('pending', 'expired')")
        .params(gatewayPaymentId, id).update();
    if (n == 0) return false;
    Row r = jdbc.sql("SELECT * FROM addon_payments WHERE id = ?").param(id).query(Row.class).single();
    TenantRow t = tenants.byId(r.tenantId()).orElseThrow();
    Features.Feature f = features.feature(r.feature());
    Features.Paid p = features.addPaid(t, f, r.months(), r.amountCents(), gatewayPaymentId,
        "link".equals(r.via()) ? "Payment link" : "Paid online", r.createdBy());
    jdbc.sql("UPDATE addon_payments SET grant_id = ? WHERE id = ?").params(p.id(), id).update();
    jdbc.sql("""
        INSERT INTO billing_invoices (id, tenant_id, payment_id, plan_id, amount_cents, currency, feature, months)
        VALUES (?, ?, ?, NULL, ?, ?, ?, ?) ON CONFLICT (payment_id) DO NOTHING""")
        .params(UUID.randomUUID(), t.id(), gatewayPaymentId, r.amountCents(), r.currency(), f.key(), r.months()).update();
    mailer.toOwners(t, "addon_receipt", Map.of("featureName", f.name(), "amountCents", r.amountCents(), "currency", r.currency(),
        "months", r.months(), "startsAt", p.startsAt(), "until", p.endsAt(), "paymentId", gatewayPaymentId), "addon_receipt:" + id);
    orders.menuChanged(t.id());
    log.info("Add-on paid: {} {} for {} month(s)", t.slug(), f.key(), r.months());
    return true;
  }

  /** Razorpay says an add-on order or payment link was paid. */
  @Transactional
  public String applyEvent(SubscriptionGateway.Event ev) {
    String sql = ev.linkId() != null ? "SELECT id FROM addon_payments WHERE link_id = ?" : ev.orderId() != null ? "SELECT id FROM addon_payments WHERE order_id = ?" : null;
    if (sql == null || ev.payment() == null) return "ignored";
    UUID id = jdbc.sql(sql).param(ev.linkId() != null ? ev.linkId() : ev.orderId()).query(UUID.class).optional().orElse(null);
    if (id == null) return "ignored";
    return markPaid(id, ev.payment().id()) ? "addon_paid" : "duplicate";
  }

  // ---------------------------------------------------------------- the platform sending a payment link

  /** {months 1–24, amountCents?, note?}: a payment link emailed to the owners. Paying it switches the add-on on. */
  @Transactional
  public UUID sendLink(TenantRow t, String key, Map<String, Object> b, String by) {
    SubscriptionGateway g = gateway();
    Features.Feature f = buyable(t, key);
    int months = Check.integer(b.get("months"), "Months", 1, 24);
    long amount = b.get("amountCents") == null ? Features.price(f, months) : Check.longInt(b.get("amountCents"), "Amount", 100, 100_000_000_00L);
    String note = Check.str(b.get("note"), "Note", 200, true);
    boolean waiting = jdbc.sql("SELECT EXISTS (SELECT 1 FROM addon_payments WHERE tenant_id = ? AND feature = ? AND via = 'link' AND status = 'pending' AND expires_at > now())")
        .params(t.id(), key).query(Boolean.class).single();
    if (waiting) throw ApiException.conflict("A payment link for " + f.name() + " is already waiting. Cancel it first to send a new one.", "LINK_PENDING");
    record Owner(String name, String email) {}
    Owner o = jdbc.sql("SELECT name, email FROM users WHERE tenant_id = ? AND role = 'court_admin' AND is_active ORDER BY created_at LIMIT 1")
        .param(t.id()).query(Owner.class).optional().orElseThrow(() -> ApiException.conflict("This business has no owner to send the link to", "NO_OWNER"));
    UUID id = UUID.randomUUID();
    OffsetDateTime expires = OffsetDateTime.now().plusDays(LINK_DAYS);
    String back = props.publicUrl().replaceAll("/$", "") + "/staff/billing?pay=" + id;
    SubscriptionGateway.Link link;
    try {
      link = g.createLink(amount, t.currency(), "CourtHub " + f.name() + " for " + t.name() + ", " + months + " month" + (months == 1 ? "" : "s"),
          o.name(), o.email(), Map.of("tenant", t.slug(), "feature", key, "payment", id.toString()), expires.toInstant(), back);
    } catch (IllegalStateException e) {
      throw new ApiException(502, "Could not create the payment link: " + e.getMessage(), "BILLING_PROVIDER_ERROR");
    }
    jdbc.sql("""
        INSERT INTO addon_payments (id, tenant_id, feature, months, amount_cents, currency, via, link_id, link_url, note, created_by, expires_at)
        VALUES (?, ?, ?, ?, ?, ?, 'link', ?, ?, ?, ?, ?)""")
        .params(id, t.id(), key, months, amount, t.currency(), link.id(), link.url(), note, by, expires).update();
    Map<String, Object> d = new HashMap<>(Map.of("featureName", f.name(), "amountCents", amount, "currency", t.currency(), "months", months,
        "url", link.url(), "expiresAt", expires));
    if (!note.isBlank()) d.put("note", note);
    mailer.toOwners(t, "addon_payment_link", d, "addon_link:" + id);
    return id;
  }

  @Transactional
  public void cancelLink(TenantRow t, String paymentId, String by) {
    Row r = row(t, paymentId);
    if (!"pending".equals(r.status())) throw ApiException.conflict("This payment is no longer open", "NOT_OPEN");
    if (r.linkId() != null && billing.gateway() != null) {
      try {
        billing.gateway().cancelLink(r.linkId());
      } catch (IllegalStateException e) {
        throw new ApiException(502, "Could not cancel the link: " + e.getMessage(), "BILLING_PROVIDER_ERROR");
      }
    }
    jdbc.sql("UPDATE addon_payments SET status = 'cancelled', closed_at = now(), closed_by = ? WHERE id = ?").params(by, r.id()).update();
  }

  // ---------------------------------------------------------------- lists

  private static final String COLS = """
      p.id, p.feature, f.name AS feature_name, p.months, p.amount_cents, p.currency, p.via, p.status, p.link_url, p.note,
      p.created_by, p.created_at, p.expires_at, p.paid_at, p.payment_id""";

  /** Payment links waiting for the owner. */
  public List<Map<String, Object>> waiting(UUID tenantId) {
    return camel(jdbc.sql("SELECT " + COLS + " FROM addon_payments p JOIN features f ON f.key = p.feature"
        + " WHERE p.tenant_id = ? AND p.via = 'link' AND p.status = 'pending' AND p.expires_at > now() ORDER BY p.created_at DESC")
        .param(tenantId).query().listOfRows());
  }

  /** Recent add-on payments of a business (links and checkouts that were paid or are still open), for the platform. */
  public List<Map<String, Object>> recent(UUID tenantId) {
    return camel(jdbc.sql("SELECT " + COLS + " FROM addon_payments p JOIN features f ON f.key = p.feature"
        + " WHERE p.tenant_id = ? AND (p.via = 'link' OR p.status = 'paid') ORDER BY p.created_at DESC LIMIT 30")
        .param(tenantId).query().listOfRows());
  }

  public Map<String, Object> one(TenantRow t, String paymentId) {
    Row r = row(t, paymentId);
    return obj("id", r.id(), "status", r.status(), "feature", r.feature(), "featureName", features.feature(r.feature()).name(),
        "months", r.months(), "amountCents", r.amountCents(), "currency", r.currency(), "via", r.via(), "expiresAt", r.expiresAt());
  }

  // ---------------------------------------------------------------- reminders

  /**
   * Hourly. Closes payments nobody finished, then emails owners (each once per grant): paid or free time ending within
   * 7 days (a trial within 3), paid time in its grace days, and an add-on that has just switched off.
   * Only the last grant of each add-on counts, so a renewal stops the reminders.
   */
  @Scheduled(fixedRate = 3_600_000, initialDelay = 90_000)
  public int remind() {
    jdbc.sql("UPDATE addon_payments SET status = 'expired', closed_at = now() WHERE status = 'pending' AND expires_at <= now()").update();
    record Last(UUID id, UUID tenantId, String feature, String kind, OffsetDateTime endsAt, OffsetDateTime graceEndsAt) {}
    List<Last> last = jdbc.sql("""
        SELECT DISTINCT ON (g.tenant_id, g.feature) g.id, g.tenant_id, g.feature, g.kind, g.ends_at, g.grace_ends_at
        FROM feature_grants g JOIN tenants t ON t.id = g.tenant_id
        WHERE g.ended_at IS NULL AND g.kind IN ('paid', 'free', 'trial') AND t.status = 'active'
          AND NOT EXISTS (SELECT 1 FROM plan_features pf WHERE pf.plan_id = t.plan_id AND pf.feature = g.feature)
          AND NOT EXISTS (SELECT 1 FROM feature_grants x WHERE x.tenant_id = g.tenant_id AND x.feature = g.feature
                            AND x.ended_at IS NULL AND x.ends_at IS NULL)
          AND COALESCE(g.grace_ends_at, g.ends_at) > now() - interval '3 days'
        ORDER BY g.tenant_id, g.feature, g.ends_at DESC""").query(Last.class).list();
    OffsetDateTime now = OffsetDateTime.now();
    int sent = 0;
    List<UUID> menus = new ArrayList<>();
    for (Last g : last) {
      TenantRow t = tenants.byId(g.tenantId()).orElse(null);
      if (t == null) continue;
      Features.Feature f = features.feature(g.feature());
      OffsetDateTime liveTo = g.graceEndsAt() != null ? g.graceEndsAt() : g.endsAt();
      Map<String, Object> d = new HashMap<>(Map.of("featureName", f.name(), "kind", g.kind(), "until", g.endsAt(),
          "priceCents", f.priceCents(), "currency", t.currency(), "canPay", canPay()));
      long ahead = "trial".equals(g.kind()) ? 3 : 7;
      if (g.endsAt().isAfter(now)) {
        if (Duration.between(now, g.endsAt()).toDays() < ahead) {
          d.put("days", Math.max(1, (long) Math.ceil(Duration.between(now, g.endsAt()).toHours() / 24.0)));
          if (remindOnce(t, "addon_ending", d, "addon_ending:" + g.id())) sent++;
        }
      } else if (liveTo.isAfter(now)) {
        d.put("graceUntil", liveTo);
        if (remindOnce(t, "addon_grace", d, "addon_grace:" + g.id())) sent++;
      } else if (!features.has(t, g.feature())) {
        if (remindOnce(t, "addon_off", d, "addon_off:" + g.id())) {
          sent++;
          menus.add(t.id());
        }
      }
    }
    menus.forEach(orders::menuChanged); // open screens drop what just switched off
    return sent;
  }

  /** Sends unless this reminder was already sent (the dedupe key is kept for good). */
  private boolean remindOnce(TenantRow t, String template, Map<String, Object> d, String key) {
    boolean already = jdbc.sql("SELECT EXISTS (SELECT 1 FROM emails WHERE dedupe_key LIKE ?)").param(key + ":%").query(Boolean.class).single();
    if (already) return false;
    mailer.toOwners(t, template, d, key);
    return true;
  }
}
