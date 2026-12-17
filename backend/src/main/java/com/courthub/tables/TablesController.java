package com.courthub.tables;

import static com.courthub.common.Rows.obj;

import com.courthub.auth.Auth;
import com.courthub.auth.Auth.CurrentUser;
import com.courthub.common.ApiException;
import com.courthub.common.Check;
import com.courthub.common.Rows;
import com.courthub.menu.ItemImages;
import com.courthub.menu.MenuLanguages;
import com.courthub.orders.OrderService;
import com.courthub.orders.OrderViews.Order;
import com.courthub.tables.TableService.Seating;
import com.courthub.tables.TableService.TableRow;
import com.courthub.tenant.TenantRow;
import com.courthub.tenant.TenantService;
import jakarta.servlet.http.HttpServletRequest;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

/**
 * Table service for staff. Owners set up tables and QR codes; owners, cashiers and waiters run the floor: seat guests,
 * send rounds to the kitchens, mark food served, and settle bills.
 */
@RestController
@RequestMapping("/api/tables")
public class TablesController {
  private final JdbcClient jdbc;
  private final TableService tables;
  private final OrderService orders;
  private final TenantService tenants;
  private final TableUpiQr upiQr;

  private final com.courthub.menu.MenuCategories categories;

  private final com.courthub.billing.Limits limits;

  public TablesController(JdbcClient jdbc, TableService tables, OrderService orders, TenantService tenants, TableUpiQr upiQr, com.courthub.menu.MenuCategories categories,
                          com.courthub.billing.Limits limits) {
    this.limits = limits;
    this.categories = categories;
    this.jdbc = jdbc;
    this.tables = tables;
    this.orders = orders;
    this.tenants = tenants;
    this.upiQr = upiQr;
  }

  /** Anyone who works the floor, while table service is switched on. */
  private CurrentUser floor(HttpServletRequest req) {
    CurrentUser cu = Auth.require(req, "court_admin", "cashier", "waiter");
    if (!tables.settings(cu.tenant().id()).tableService()) {
      throw new ApiException(403, "Table service is switched off. The owner can switch it on under Tables.", "TABLES_OFF");
    }
    return cu;
  }

  private TenantRow tenant(CurrentUser cu) {
    return tenants.byId(cu.tenant().id()).orElseThrow();
  }

  private static boolean manager(CurrentUser cu) {
    return cu.is("court_admin");
  }

  // ---------------------------------------------------------------- setup (owner)

  @GetMapping("/setup")
  public Map<String, Object> setup(HttpServletRequest req) {
    CurrentUser cu = Auth.require(req, "court_admin");
    var s = tables.settings(cu.tenant().id());
    List<Map<String, Object>> rows = Rows.camel(jdbc.sql("""
        SELECT dt.id, dt.area, dt.label, dt.seats, dt.qr_token, dt.sort,
               EXISTS (SELECT 1 FROM orders o WHERE o.table_id = dt.id AND o.source = 'table' AND o.payment_status = 'pending') AS occupied
        FROM dining_tables dt WHERE dt.tenant_id = ? AND NOT dt.archived ORDER BY dt.area, dt.sort, dt.label""")
        .param(cu.tenant().id()).query().listOfRows());
    return obj("settings", s, "tables", rows, "slug", cu.tenant().slug());
  }

  @PatchMapping("/settings")
  public Map<String, Object> settings(@RequestBody(required = false) Map<String, Object> body, HttpServletRequest req) {
    CurrentUser cu = Auth.require(req, "court_admin");
    Map<String, Object> b = Check.body(body);
    if (b.containsKey("tableService")) {
      if (Check.bool(b.get("tableService"), "Table service") && !tenants.has(cu.tenant().id(), "table_service")) {
        throw new ApiException(402, "Table service is not part of your plan. Add it under Billing.", "FEATURE_LOCKED");
      }
      jdbc.sql("UPDATE tenants SET table_service = ? WHERE id = ?").params(Check.bool(b.get("tableService"), "Table service"), cu.tenant().id()).update();
    }
    if (b.containsKey("qrConfirm")) {
      jdbc.sql("UPDATE tenants SET table_qr_confirm = ? WHERE id = ?").params(Check.bool(b.get("qrConfirm"), "Confirm guest orders"), cu.tenant().id()).update();
    }
    return obj("settings", tables.settings(cu.tenant().id()));
  }

  /**
   * Adds one table ({label}) or a numbered range ({prefix: "T", from: 1, to: 12}), in an area such as "Indoor".
   * Labels must be unique in the business.
   */
  @PostMapping("/setup")
  @ResponseStatus(HttpStatus.CREATED)
  @Transactional
  public Map<String, Object> add(@RequestBody(required = false) Map<String, Object> body, HttpServletRequest req) {
    CurrentUser cu = Auth.require(req, "court_admin");
    Map<String, Object> b = Check.body(body);
    String area = Check.str(b.getOrDefault("area", ""), "Area", 40, true).trim();
    int seats = b.get("seats") == null ? 4 : Check.integer(b.get("seats"), "Seats", 1, 50);
    List<String> labels;
    if (b.get("label") != null) {
      labels = List.of(Check.str(b.get("label"), "Table name", 20).trim());
    } else {
      String prefix = Check.str(b.getOrDefault("prefix", ""), "Prefix", 10, true).trim();
      int from = Check.integer(b.get("from"), "From", 0, 9999);
      int to = Check.integer(b.get("to"), "To", from, 9999);
      if (to - from >= 100) throw ApiException.bad("Add at most 100 tables at a time");
      labels = java.util.stream.IntStream.rangeClosed(from, to).mapToObj(n -> prefix + n).toList();
    }
    int count = jdbc.sql("SELECT COUNT(*) FROM dining_tables WHERE tenant_id = ? AND NOT archived").param(cu.tenant().id()).query(Integer.class).single();
    if (count + labels.size() > 500) throw ApiException.bad("A business can have at most 500 tables");
    limits.check(cu.tenant(), "tables", labels.size());
    int sort = jdbc.sql("SELECT COALESCE(MAX(sort), 0) FROM dining_tables WHERE tenant_id = ?").param(cu.tenant().id()).query(Integer.class).single();
    for (String label : labels) {
      if (label.isBlank()) throw ApiException.bad("Enter a table name");
      boolean taken = !jdbc.sql("SELECT 1 FROM dining_tables WHERE tenant_id = ? AND lower(label) = lower(?) AND NOT archived")
          .params(cu.tenant().id(), label).query().listOfRows().isEmpty();
      if (taken) throw ApiException.conflict("There is already a table called " + label, "TABLE_EXISTS");
      jdbc.sql("INSERT INTO dining_tables (id, tenant_id, area, label, seats, qr_token, sort) VALUES (?, ?, ?, ?, ?, ?, ?)")
          .params(UUID.randomUUID(), cu.tenant().id(), area, label, seats, TableService.newQrToken(), ++sort).update();
    }
    return obj("added", labels.size());
  }

  @PatchMapping("/setup/{id}")
  public Map<String, Object> edit(@PathVariable String id, @RequestBody(required = false) Map<String, Object> body, HttpServletRequest req) {
    CurrentUser cu = Auth.require(req, "court_admin");
    TableRow t = tables.table(cu.tenant().id(), id);
    Map<String, Object> b = Check.body(body);
    if (b.containsKey("label")) {
      String label = Check.str(b.get("label"), "Table name", 20).trim();
      if (label.isBlank()) throw ApiException.bad("Enter a table name");
      boolean taken = !jdbc.sql("SELECT 1 FROM dining_tables WHERE tenant_id = ? AND lower(label) = lower(?) AND NOT archived AND id <> ?")
          .params(cu.tenant().id(), label, t.id()).query().listOfRows().isEmpty();
      if (taken) throw ApiException.conflict("There is already a table called " + label, "TABLE_EXISTS");
      jdbc.sql("UPDATE dining_tables SET label = ? WHERE id = ?").params(label, t.id()).update();
    }
    if (b.containsKey("area")) jdbc.sql("UPDATE dining_tables SET area = ? WHERE id = ?").params(Check.str(b.get("area"), "Area", 40, true).trim(), t.id()).update();
    if (b.containsKey("seats")) jdbc.sql("UPDATE dining_tables SET seats = ? WHERE id = ?").params(Check.integer(b.get("seats"), "Seats", 1, 50), t.id()).update();
    // A new QR code: the old sticker stops working (e.g. a photo of it was shared).
    if (Boolean.TRUE.equals(b.get("newQr"))) jdbc.sql("UPDATE dining_tables SET qr_token = ? WHERE id = ?").params(TableService.newQrToken(), t.id()).update();
    return obj("table", tables.table(cu.tenant().id(), id));
  }

  @DeleteMapping("/setup/{id}")
  public Map<String, Object> remove(@PathVariable String id, HttpServletRequest req) {
    CurrentUser cu = Auth.require(req, "court_admin");
    TableRow t = tables.table(cu.tenant().id(), id);
    if (tables.openSeating(t.id()) != null) throw ApiException.conflict(t.label() + " has guests. Settle its bill first.", "TABLE_OCCUPIED");
    jdbc.sql("UPDATE dining_tables SET archived = TRUE WHERE id = ?").param(t.id()).update();
    return obj("ok", true);
  }

  // ---------------------------------------------------------------- the floor

  /** Every table with what is happening at it. Polled by the floor screens. */
  @GetMapping("/floor")
  public Map<String, Object> floorView(HttpServletRequest req) {
    CurrentUser cu = floor(req);
    TenantRow t = tenant(cu);
    List<Map<String, Object>> rows = Rows.camel(jdbc.sql("""
        SELECT dt.id, dt.area, dt.label, dt.seats, dt.call_kind, dt.call_at,
               o.id AS order_id, o.number, o.guests, o.created_at AS opened_at, o.total_cents, o.bill_printed_at, u.name AS waiter_name,
               (SELECT COUNT(*) FROM order_tickets k WHERE k.order_id = o.id AND NOT k.held) AS tickets,
               (SELECT COUNT(DISTINCT k.round) FROM order_tickets k WHERE k.order_id = o.id AND k.held) AS held_rounds,
               (SELECT COUNT(*) FROM order_tickets k WHERE k.order_id = o.id AND NOT k.held AND k.status IN ('new','preparing')) AS cooking,
               (SELECT COUNT(*) FROM order_tickets k WHERE k.order_id = o.id AND NOT k.held AND k.status = 'ready') AS ready
        FROM dining_tables dt
        LEFT JOIN orders o ON o.table_id = dt.id AND o.source = 'table' AND o.payment_status = 'pending'
        LEFT JOIN users u ON u.id = o.waiter_id
        WHERE dt.tenant_id = ? AND NOT dt.archived ORDER BY dt.area, dt.sort, dt.label""").param(t.id()).query().listOfRows());
    // Bookings due in the next 3 hours (or up to 30 minutes late) that have not arrived yet.
    List<Map<String, Object>> arrivals = Rows.camel(jdbc.sql("""
        SELECT r.id, r.number, r.guest_name, r.party, r.starts_at, r.minutes, r.status, r.notes, r.table_id, dt.label AS table_label
        FROM reservations r LEFT JOIN dining_tables dt ON dt.id = r.table_id
        WHERE r.tenant_id = ? AND r.status IN ('requested','booked')
          AND r.starts_at BETWEEN now() - interval '30 minutes' AND now() + interval '3 hours'
        ORDER BY r.starts_at""").param(t.id()).query().listOfRows());
    for (Map<String, Object> r : rows) {
      long tickets = num(r.get("tickets")), ready = num(r.get("ready")), cooking = num(r.get("cooking"));
      String status = r.get("orderId") == null ? "free" : ready > 0 ? "ready" : cooking > 0 ? "ordered" : tickets > 0 ? "served" : "seated";
      r.put("status", status);
      arrivals.stream().filter(a -> r.get("id").equals(a.get("tableId"))).findFirst().ifPresent(a -> r.put("booking", a));
    }
    return obj("tables", rows, "arrivals", arrivals, "business", obj("name", t.name(), "currency", t.currency(), "taxRateBp", t.taxRateBp(),
        "upiId", t.upiId() == null ? "" : t.upiId(), "logo", t.logoData(), "location", t.location(),
        "timeZone", jdbc.sql("SELECT time_zone FROM tenants WHERE id = ?").param(t.id()).query(String.class).single(),
        "tax", tenants.taxOut(t.id()), "upiQr", orders.upiQrAvailable(t)),
        "role", cu.user().role(), "canDiscount", !cu.is("waiter"));
  }

  private static long num(Object o) {
    return o == null ? 0 : ((Number) o).longValue();
  }

  /** The menu for taking orders at a table, with item numbers for the keypad. */
  @GetMapping("/menu")
  public Map<String, Object> menu(HttpServletRequest req) {
    TenantRow t = tenant(floor(req));
    List<Map<String, Object>> stalls = Rows.camel(jdbc.sql("""
        SELECT id, name, emoji, is_open FROM stalls WHERE tenant_id = ? AND NOT archived ORDER BY created_at, id""").param(t.id()).query().listOfRows());
    List<Map<String, Object>> items = Rows.camel(jdbc.sql("""
        SELECT mi.id, mi.stall_id, mi.name, mi.code, mi.price_cents, mi.is_veg, (mi.is_available AND COALESCE(c.is_available, TRUE)) AS is_available, mi.category_id, mi.sort, mi.translations,
               COALESCE(mi.tax_rate_bp, (SELECT tn.tax_rate_bp FROM tenants tn WHERE tn.id = mi.tenant_id)) AS tax_rate_bp, mi.packaging_cents,
               (mi.image IS NOT NULL) AS has_image, mi.image_version
        FROM menu_items mi JOIN stalls s ON s.id = mi.stall_id
        LEFT JOIN menu_categories c ON c.id = mi.category_id AND NOT c.archived
        WHERE mi.tenant_id = ? AND NOT mi.archived AND NOT s.archived ORDER BY c.sort NULLS LAST, mi.sort, mi.code NULLS LAST, mi.name""").param(t.id()).query().listOfRows());
    items.forEach(i -> i.put("imageUrl", ItemImages.url(i.get("id"), Boolean.TRUE.equals(i.remove("hasImage")), i.remove("imageVersion"))));
    orders.itemOptions().decorate(items);
    List<String> langs = tenants.langs(t);
    var view = categories.view(t, langs, "table", true); // the Floor: staff, so out-of-hours sections come greyed
    return obj("stalls", stalls, "items", view.items(items), "categories", view.categories(), "menuLanguages", langs);
  }

  /** One table's bill: rounds, lines, totals and what was paid. */
  @GetMapping("/seatings/{id}")
  public Map<String, Object> seating(@PathVariable String id, HttpServletRequest req) {
    CurrentUser cu = floor(req);
    UUID oid = OrderService.parseUuid(id);
    Order o = oid == null ? null : orders.getOrder(oid).filter(x -> x.tenantId().equals(cu.tenant().id()) && "table".equals(x.source())).orElse(null);
    if (o == null) throw ApiException.notFound("Table bill");
    Map<String, Object> out = new java.util.LinkedHashMap<>(obj("order", o, "payments", tables.payments(o.id())));
    out.putAll(upiQr.forBill(cu.tenant().id(), o.id())); // a UPI QR on screen, UPI received by QR
    return out;
  }

  @PostMapping("/{tableId}/seat")
  @ResponseStatus(HttpStatus.CREATED)
  public Map<String, Object> seat(@PathVariable String tableId, @RequestBody(required = false) Map<String, Object> body, HttpServletRequest req) {
    CurrentUser cu = floor(req);
    TableRow table = tables.table(cu.tenant().id(), tableId);
    Object g = Check.body(body).get("guests");
    UUID id = tables.seat(tenant(cu), table, g == null ? null : Check.integer(g, "Guests", 1, 99), cu.user().id());
    return obj("order", orders.getOrder(id).orElseThrow());
  }

  /** Sends a round to the kitchens (opening the table if it is free). */
  @PostMapping("/{tableId}/rounds")
  @ResponseStatus(HttpStatus.CREATED)
  public Map<String, Object> round(@PathVariable String tableId, @RequestBody(required = false) Map<String, Object> body, HttpServletRequest req) {
    CurrentUser cu = floor(req);
    TableRow table = tables.table(cu.tenant().id(), tableId);
    Order o = tables.addRound(tenant(cu), table, Check.body(body).get("items"), false, cu.user().id());
    return obj("order", o);
  }

  /** Accept ({accept: true}) or turn down a guest's QR order. */
  @PostMapping("/seatings/{id}/held/{round}")
  public Map<String, Object> held(@PathVariable String id, @PathVariable int round, @RequestBody(required = false) Map<String, Object> body,
                                  HttpServletRequest req) {
    CurrentUser cu = floor(req);
    TenantRow t = tenant(cu);
    Seating s = tables.seating(t.id(), id);
    return obj("order", tables.decideHeld(t, s, round, Check.bool(Check.body(body).get("accept"), "accept")));
  }

  @PostMapping("/tickets/{id}/served")
  public Map<String, Object> served(@PathVariable String id, HttpServletRequest req) {
    return obj("order", tables.served(tenant(floor(req)), id));
  }

  @DeleteMapping("/lines/{id}")
  public Map<String, Object> voidLine(@PathVariable long id, HttpServletRequest req) {
    CurrentUser cu = floor(req);
    return obj("order", tables.voidLine(tenant(cu), id, manager(cu)));
  }

  /** Change guests, discount (owner or cashier), move to another table, or note that the bill was printed. */
  @PatchMapping("/seatings/{id}")
  @Transactional
  public Map<String, Object> change(@PathVariable String id, @RequestBody(required = false) Map<String, Object> body, HttpServletRequest req) {
    CurrentUser cu = floor(req);
    TenantRow t = tenant(cu);
    Seating s = tables.seating(t.id(), id);
    Map<String, Object> b = Check.body(body);
    if (b.containsKey("guests")) tables.setGuests(s, b.get("guests"));
    if (b.containsKey("discountCents")) {
      if (cu.is("waiter")) throw new ApiException(403, "Ask a cashier or manager to give a discount", "FORBIDDEN");
      tables.setDiscount(t, s, b.get("discountCents"));
    }
    if (b.containsKey("tableId")) tables.move(t.id(), s, String.valueOf(b.get("tableId")));
    if (Boolean.TRUE.equals(b.get("billPrinted"))) {
      jdbc.sql("UPDATE orders SET bill_printed_at = now() WHERE id = ?").param(s.id()).update();
      jdbc.sql("UPDATE dining_tables SET call_kind = NULL, call_at = NULL WHERE id = ? AND call_kind = 'bill'").param(s.tableId()).update();
    }
    return obj("order", orders.getOrder(s.id()).orElseThrow());
  }

  @PostMapping("/seatings/{id}/merge")
  public Map<String, Object> merge(@PathVariable String id, @RequestBody(required = false) Map<String, Object> body, HttpServletRequest req) {
    CurrentUser cu = floor(req);
    TenantRow t = tenant(cu);
    Seating s = tables.seating(t.id(), id);
    return obj("order", tables.merge(t, s, String.valueOf(Check.body(body).get("intoId"))));
  }

  @PostMapping("/seatings/{id}/settle")
  public Map<String, Object> settle(@PathVariable String id, @RequestBody(required = false) Map<String, Object> body, HttpServletRequest req) {
    CurrentUser cu = floor(req);
    TenantRow t = tenant(cu);
    Seating s = tables.seating(t.id(), id);
    Map<String, Object> b = Check.body(body);
    return tables.settle(t, s, b.get("payments"), b.get("cashTenderedCents"), cu.user().id());
  }

  /**
   * UPI by a one-time QR for the bill's UPI part: {upiCents, payments: the other parts (cash, card), cashTenderedCents}.
   * The bill settles by itself once the QR is paid.
   */
  @PostMapping("/seatings/{id}/upi-qr")
  @ResponseStatus(HttpStatus.CREATED)
  public Map<String, Object> upiQr(@PathVariable String id, @RequestBody(required = false) Map<String, Object> body, HttpServletRequest req) {
    CurrentUser cu = floor(req);
    TenantRow t = tenant(cu);
    Seating s = tables.seating(t.id(), id);
    Map<String, Object> b = Check.body(body);
    return obj("upiQr", upiQr.create(t, s, b.get("payments"), b.get("cashTenderedCents"), b.get("upiCents"), cu.user().id()));
  }

  /** Has the QR been paid? The Floor asks every few seconds while it is on screen. */
  @GetMapping("/upi-qrs/{id}")
  public Map<String, Object> upiQrStatus(@PathVariable String id, HttpServletRequest req) {
    return obj("upiQr", upiQr.check(tenant(floor(req)), id));
  }

  @PostMapping("/upi-qrs/{id}/cancel")
  public Map<String, Object> upiQrCancel(@PathVariable String id, HttpServletRequest req) {
    return obj("upiQr", upiQr.cancel(tenant(floor(req)), id));
  }

  /** Development only: pays a test QR, as a guest's UPI app would. */
  @PostMapping("/upi-qrs/{id}/test-pay")
  public Map<String, Object> upiQrTestPay(@PathVariable String id, HttpServletRequest req) {
    upiQr.testPay(tenant(floor(req)), id);
    return obj("ok", true);
  }

  /** Frees a table opened by mistake (nothing on its bill). */
  @DeleteMapping("/seatings/{id}")
  public Map<String, Object> cancel(@PathVariable String id, HttpServletRequest req) {
    CurrentUser cu = floor(req);
    tables.cancelEmpty(tables.seating(cu.tenant().id(), id));
    return obj("ok", true);
  }

  /** The guest's "Call waiter" / "Ask for the bill" has been seen to. */
  @PostMapping("/{tableId}/call/clear")
  public Map<String, Object> clearCall(@PathVariable String tableId, HttpServletRequest req) {
    CurrentUser cu = floor(req);
    TableRow table = tables.table(cu.tenant().id(), tableId);
    jdbc.sql("UPDATE dining_tables SET call_kind = NULL, call_at = NULL WHERE id = ?").param(table.id()).update();
    return obj("ok", true);
  }
}
