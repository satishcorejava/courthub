package com.courthub.orders;

import static com.courthub.common.Rows.obj;

import com.courthub.auth.Auth;
import com.courthub.common.ApiException;
import com.courthub.common.Check;
import com.courthub.common.Rows;
import com.courthub.menu.MenuLanguages;
import com.courthub.orders.OrderViews.Order;
import com.courthub.tenant.TenantRow;
import com.courthub.tenant.TenantService;
import jakarta.servlet.http.HttpServletRequest;
import java.time.DateTimeException;
import java.time.LocalDate;
import java.time.OffsetDateTime;
import java.time.ZoneId;
import java.time.format.DateTimeParseException;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

/**
 * Counter billing, for owners/managers and cashiers: bill walk-in customers (paid on the spot), take payment for phone
 * orders marked "pay at counter", and the end-of-day closing report.
 */
@RestController
@RequestMapping("/api/counter")
public class CounterController {
  private final JdbcClient jdbc;
  private final OrderService orders;
  private final TenantService tenants;
  private final SalesReport sales;
  private final com.courthub.payments.Payments payments;

  private final com.courthub.menu.MenuCategories categories;

  public CounterController(JdbcClient jdbc, OrderService orders, TenantService tenants, SalesReport sales,
                           com.courthub.payments.Payments payments, com.courthub.menu.MenuCategories categories) {
    this.categories = categories;
    this.payments = payments;
    this.jdbc = jdbc;
    this.orders = orders;
    this.tenants = tenants;
    this.sales = sales;
  }

  static Auth.CurrentUser cashier(HttpServletRequest req) {
    Auth.CurrentUser cu = Auth.require(req, "court_admin", "cashier");
    // The counter keeps working whatever the platform billing state: it is the business's own till.
    return cu;
  }

  /** Everything the counter screen needs: the menu, phone orders waiting for payment, and today's recent counter sales. */
  @GetMapping
  public Map<String, Object> counter(HttpServletRequest req) {
    TenantRow t = tenants.byId(cashier(req).tenant().id()).orElseThrow();
    List<String> langs = tenants.langs(t);
    Map<String, Object> biz = new LinkedHashMap<>();
    biz.put("name", t.name());
    biz.put("location", t.location());
    biz.put("businessType", t.businessType());
    biz.put("currency", t.currency());
    biz.put("taxRateBp", t.taxRateBp());
    biz.putAll(tenants.taxOut(t.id()));
    biz.put("upiId", t.upiId() == null ? "" : t.upiId());
    // UPI by one-time QR that confirms itself ("test" when it is the development simulator).
    if (orders.upiQrAvailable(t)) biz.put("upiQr", payments.devMock() && !t.razorpayConnected() ? "test" : "razorpay");
    biz.put("logo", t.logoData());
    biz.put("menuLanguages", langs);
    List<Map<String, Object>> stalls = Rows.camel(jdbc.sql("""
        SELECT id, name, emoji, is_open FROM stalls WHERE tenant_id = ? AND NOT archived ORDER BY created_at, id""").param(t.id()).query().listOfRows());
    List<Map<String, Object>> items = Rows.camel(jdbc.sql("""
        SELECT mi.id, mi.stall_id, mi.name, mi.code, mi.price_cents, mi.is_veg, (mi.is_available AND COALESCE(c.is_available, TRUE)) AS is_available, mi.category_id, mi.sort, mi.translations,
               COALESCE(mi.tax_rate_bp, (SELECT tn.tax_rate_bp FROM tenants tn WHERE tn.id = mi.tenant_id)) AS tax_rate_bp, mi.packaging_cents,
               (mi.image IS NOT NULL) AS has_image, mi.image_version
        FROM menu_items mi JOIN stalls s ON s.id = mi.stall_id
        LEFT JOIN menu_categories c ON c.id = mi.category_id AND NOT c.archived
        WHERE mi.tenant_id = ? AND NOT mi.archived AND NOT s.archived ORDER BY c.sort NULLS LAST, mi.sort, mi.code NULLS LAST, mi.name""").param(t.id()).query().listOfRows());
    items.forEach(i -> i.put("imageUrl", com.courthub.menu.ItemImages.url(i.get("id"), Boolean.TRUE.equals(i.remove("hasImage")), i.remove("imageVersion"))));
    orders.itemOptions().decorate(items);
    var view = categories.view(t, langs, "counter", true); // out-of-hours sections come greyed (openNow false), still sellable
    return obj("business", biz, "stalls", stalls, "items", view.items(items), "categories", view.categories(),
        "waiting", waiting(t), "recent", recent(t));
  }

  private List<Order> waiting(TenantRow t) {
    return ids("""
        SELECT id FROM orders WHERE tenant_id = ? AND created_at > now() - interval '24 hours'
          AND ((payment_status = 'pending' AND source <> 'table') OR (source = 'kiosk'
               AND (payment_status = 'awaiting' OR (payment_status = 'expired' AND created_at > now() - interval '2 hours'))))
        ORDER BY created_at""", t);
  }

  private List<Order> recent(TenantRow t) {
    return ids("""
        SELECT id FROM orders WHERE tenant_id = ? AND source = 'counter' AND created_at > now() - interval '24 hours'
        ORDER BY created_at DESC LIMIT 20""", t);
  }

  private List<Order> ids(String sql, TenantRow t) {
    return jdbc.sql(sql).param(t.id()).query(UUID.class).list().stream().map(id -> orders.getOrder(id).orElseThrow()).toList();
  }

  /** Bill a walk-in customer. The order reaches the kitchens at once, already paid. */
  @PostMapping("/orders")
  @ResponseStatus(HttpStatus.CREATED)
  public Map<String, Object> sell(@RequestBody(required = false) Map<String, Object> body, HttpServletRequest req) {
    Auth.CurrentUser cu = cashier(req);
    TenantRow t = tenants.byId(cu.tenant().id()).orElseThrow();
    Order o = orders.placeCounterSale(t, cu.user().id(), Check.body(body));
    if ("awaiting".equals(o.paymentStatus())) {
      // UPI by QR: nothing reaches the kitchens until the payment is confirmed.
      com.courthub.payments.PaymentGateway.UpiQr qr;
      try {
        qr = orders.attachUpiQr(t, o);
      } catch (ApiException e) {
        orders.cancelCounterUpi(t, o.id());
        throw e;
      }
      Map<String, Object> upi = new LinkedHashMap<>();
      upi.put("qrId", qr.id());
      upi.put("link", qr.upiLink());
      upi.put("imageUrl", qr.imageUrl());
      upi.put("minutes", 15);
      upi.put("test", qr.id().startsWith("mock_"));
      return obj("order", orders.getOrder(o.id()).orElseThrow(), "upi", upi);
    }
    orders.publish(o);
    Long change = o.cashTenderedCents() == null ? null : o.cashTenderedCents() - o.totalCents();
    return obj("order", o, "changeCents", change);
  }

  /** Has the customer paid the sale's UPI QR? The counter asks every few seconds while the QR is on screen. */
  @GetMapping("/orders/{id}/upi")
  public Map<String, Object> upiStatus(@PathVariable String id, HttpServletRequest req) {
    TenantRow t = cashier(req).tenant();
    return obj("order", orders.checkCounterUpi(t, uuid(id)));
  }

  /** The customer will pay another way: the QR stops working and the waiting sale is dropped. */
  @PostMapping("/orders/{id}/upi/cancel")
  public Map<String, Object> upiCancel(@PathVariable String id, HttpServletRequest req) {
    TenantRow t = cashier(req).tenant();
    return obj("order", orders.cancelCounterUpi(t, uuid(id)));
  }

  /** Development only: pays a test QR, as a customer's UPI app would. */
  @PostMapping("/orders/{id}/upi/test-pay")
  public Map<String, Object> upiTestPay(@PathVariable String id, HttpServletRequest req) {
    TenantRow t = cashier(req).tenant();
    if (!payments.devMock()) throw ApiException.notFound("Page");
    var o = orders.row(uuid(id)).filter(r -> r.tenantId().equals(t.id()) && r.providerOrderId().startsWith("mock_qr_"))
        .orElseThrow(() -> ApiException.notFound("Order"));
    com.courthub.payments.Gateways.Mock.payTestQr(o.providerOrderId());
    return obj("ok", true);
  }

  private static UUID uuid(String id) {
    UUID u = OrderService.parseUuid(id);
    if (u == null) throw ApiException.notFound("Order");
    return u;
  }

  /** A phone order marked "pay at counter" has been paid now, by cash, UPI or card. */
  @PatchMapping("/orders/{id}/paid")
  public Map<String, Object> paid(@PathVariable String id, @RequestBody(required = false) Map<String, Object> body, HttpServletRequest req) {
    Auth.CurrentUser cu = cashier(req);
    UUID oid = OrderService.parseUuid(id);
    if (oid == null) throw ApiException.notFound("Order");
    Map<String, Object> b = Check.body(body);
    String method = Check.oneOf(b.getOrDefault("paymentMethod", "cash"), "Payment method", List.of("cash", "upi", "card"));
    String ref = Check.str(b.getOrDefault("paymentRef", ""), "Payment reference", 60, true);
    return obj("order", orders.takePayment(cu.tenant(), oid, cu.user().id(), method, ref));
  }

  /**
   * Closing report for one day in the business's local time: money taken by payment method and by person,
   * refunds, cash that should be in the drawer, and phone orders still unpaid.
   */
  @GetMapping("/report")
  public Map<String, Object> report(@RequestParam(required = false) String date, @RequestParam(required = false) String tz,
                                    HttpServletRequest req) {
    Auth.CurrentUser cu = cashier(req);
    TenantRow t = cu.tenant();
    ZoneId zone;
    try {
      zone = ZoneId.of(tz == null || tz.isBlank() ? "Asia/Kolkata" : tz);
    } catch (DateTimeException e) {
      throw ApiException.bad("Unknown time zone");
    }
    LocalDate day;
    try {
      day = date == null || date.isBlank() ? LocalDate.now(zone) : LocalDate.parse(date);
    } catch (DateTimeParseException e) {
      throw ApiException.bad("Date must look like 2026-12-16");
    }
    OffsetDateTime from = day.atStartOfDay(zone).toOffsetDateTime();
    OffsetDateTime to = day.plusDays(1).atStartOfDay(zone).toOffsetDateTime();

    Map<String, Object> out = new LinkedHashMap<>(obj("date", day.toString(), "timeZone", zone.getId(), "currency", t.currency(), "business", t.name()));
    out.putAll(sales.between(t.id(), from, to));
    if (cu.is("cashier") && jdbc.sql("SELECT 1 FROM shifts WHERE tenant_id = ? AND closed_at IS NULL LIMIT 1").param(t.id()).query(Integer.class).optional().isPresent()) {
      hideCash(out);
    }
    Map<String, Object> unpaid = Rows.camel(jdbc.sql("""
        SELECT COUNT(*) AS orders, COALESCE(SUM(total_cents), 0) AS total_cents
        FROM orders WHERE tenant_id = ? AND (payment_status = 'pending' OR (source = 'kiosk' AND payment_status = 'awaiting')) AND created_at >= ? AND created_at < ?""")
        .params(t.id(), from, to).query().singleRow());

    out.put("unpaid", unpaid);
    out.put("tax", tenants.taxOut(t.id()));
    return out;
  }

  /**
   * The drawer is counted blind: while a shift is open a cashier may not see cash figures, or totals they could be
   * worked out from (see ShiftsController).
   */
  @SuppressWarnings("unchecked")
  static void hideCash(Map<String, Object> report) {
    for (String part : List.of("taken", "refunds", "byPerson")) {
      report.put(part, ((List<Map<String, Object>>) report.get(part)).stream().filter(r -> !"cash".equals(r.get("method"))).toList());
    }
    report.remove("taxByRate");
    report.remove("charges");
    Map<String, Object> totals = (Map<String, Object>) report.get("totals");
    report.put("totals", new LinkedHashMap<>(Map.of("orders", totals.get("orders"))));
    report.put("cashHidden", true);
  }

}
