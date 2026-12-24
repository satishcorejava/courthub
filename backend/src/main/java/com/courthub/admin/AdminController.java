package com.courthub.admin;

import static com.courthub.common.Rows.camel;
import static com.courthub.common.Rows.obj;

import com.courthub.auth.Auth;
import com.courthub.auth.Auth.CurrentUser;
import com.courthub.auth.UserRow;
import com.courthub.common.ApiException;
import com.courthub.common.Check;
import com.courthub.common.Rows;
import com.courthub.auth.TokenService;
import com.courthub.email.Mailer;
import com.courthub.menu.ItemImages;
import com.courthub.menu.MenuLanguages;
import com.courthub.notify.Notifier;
import com.courthub.orders.OrderService;
import com.courthub.payments.Payments;
import com.courthub.orders.OrderViews.Order;
import com.courthub.tenant.TenantRow;
import com.courthub.tenant.TenantService;
import jakarta.servlet.http.HttpServletRequest;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import java.util.regex.Pattern;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

/** The business owner / manager. Every query is scoped to the signed-in user's business. */
@RestController
@RequestMapping("/api/admin")
public class AdminController {
  private static final Pattern LOGO = Pattern.compile("^data:image/(png|jpeg|webp|svg\\+xml);base64,[A-Za-z0-9+/]+={0,2}$");
  private static final Pattern DOMAIN = Pattern.compile("^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\\.)+[a-z][a-z0-9-]{0,62}$");
  private static final int MAX_INVITES_A_DAY = 30;
  private static final String LIVE = "('pending','paid')";

  private final JdbcClient jdbc;
  private final TenantService tenants;
  private final OrderService orders;
  private final PasswordEncoder passwords;
  private final Payments payments;
  private final Notifier notifier;
  private final Mailer mailer;
  private final TokenService tokens;
  private final com.courthub.menu.ItemCodes codes;

  private final com.courthub.menu.MenuCategories categories;

  private final com.courthub.billing.Limits limits;

  public AdminController(JdbcClient jdbc, TenantService tenants, OrderService orders, PasswordEncoder passwords, Payments payments,
                         Notifier notifier, Mailer mailer, TokenService tokens, com.courthub.menu.ItemCodes codes, com.courthub.menu.MenuCategories categories,
                         com.courthub.billing.Limits limits) {
    this.limits = limits;
    this.categories = categories;
    this.codes = codes;
    this.jdbc = jdbc;
    this.tenants = tenants;
    this.orders = orders;
    this.passwords = passwords;
    this.payments = payments;
    this.notifier = notifier;
    this.mailer = mailer;
    this.tokens = tokens;
  }

  private TenantRow owner(HttpServletRequest req) {
    return Auth.require(req, "court_admin").tenant();
  }

  /** Tells every owner and manager that where customers' money goes has changed, so nobody can do it quietly. */
  private void paymentsChanged(HttpServletRequest req, TenantRow t, String what) {
    mailer.toOwners(t, "payment_details_changed", obj("who", Auth.require(req).user().name(), "what", what, "at", java.time.OffsetDateTime.now(),
        "link", mailer.link("staff/payments")), null);
  }

  private Map<String, Object> plan(TenantRow t) {
    Map<String, Object> p = camel(jdbc.sql("SELECT * FROM plans WHERE id = ?").param(t.planId()).query().singleRow());
    // What the business actually has, counting add-ons, not just what the plan row says.
    p.put("whiteLabel", tenants.whiteLabel(t));
    p.put("notifications", tenants.has(t.id(), "notifications"));
    return p;
  }

  private int stallCount(UUID tenantId) {
    return jdbc.sql("SELECT COUNT(*) FROM stalls WHERE tenant_id = ? AND NOT archived").param(tenantId).query(Integer.class).single();
  }

  /** A row of this business's table by id, or 404. Archived rows count as gone. */
  private Map<String, Object> ownRow(String table, String what, TenantRow t, String id) {
    UUID uuid = OrderService.parseUuid(id);
    if (uuid == null) throw ApiException.notFound(what);
    return jdbc.sql("SELECT * FROM " + table + " WHERE id = ? AND tenant_id = ? AND NOT archived").params(uuid, t.id())
        .query().listOfRows().stream().findFirst().map(Rows::camel).orElseThrow(() -> ApiException.notFound(what));
  }

  private Map<String, Object> ownStall(TenantRow t, String id) {
    return ownRow("stalls", "Stall", t, id);
  }

  private Map<String, Object> ownItem(TenantRow t, String id) {
    return ownRow("menu_items", "Menu item", t, id);
  }

  /** An item's own tax rate in basis points, or null for the business's usual rate. */
  private static Integer itemRate(Object raw) {
    return raw == null || "".equals(raw) ? null : Check.integer(raw, "Tax rate", 0, 5000);
  }

  private static Map<String, Object> itemOut(Map<String, Object> i) {
    return obj("id", i.get("id"), "stallId", i.get("stallId"), "name", i.get("name"), "description", i.get("description"),
        "code", i.get("code"), "priceCents", i.get("priceCents"), "isVeg", i.get("isVeg"), "isAvailable", i.get("isAvailable"), "translations", i.get("translations"),
        "taxRateBp", i.get("taxRateBp"), "packagingCents", i.get("packagingCents"), "categoryId", i.get("categoryId"),
        "imageUrl", ItemImages.url(i.get("id"), i.containsKey("hasImage") ? Boolean.TRUE.equals(i.get("hasImage")) : i.get("image") != null,
            i.get("imageVersion")));
  }

  // ---------------------------------------------------------------- dashboard

  @GetMapping("/dashboard")
  public Map<String, Object> dashboard(@RequestParam(defaultValue = "30") int days, HttpServletRequest req) {
    TenantRow t = owner(req);
    int d = Math.min(Math.max(days, 1), 365);
    Map<String, Object> totals = jdbc.sql("SELECT COUNT(*) AS orders, COALESCE(SUM(total_cents), 0) AS sales FROM orders "
        + "WHERE tenant_id = ? AND created_at >= now() - make_interval(days => ?) AND payment_status IN " + LIVE).params(t.id(), d).query().singleRow();
    long count = ((Number) totals.get("orders")).longValue(), sales = ((Number) totals.get("sales")).longValue();
    long active = jdbc.sql("SELECT COUNT(DISTINCT tk.order_id) FROM order_tickets tk JOIN orders o ON o.id = tk.order_id "
        + "WHERE tk.tenant_id = ? AND tk.status <> 'collected' AND o.payment_status IN " + LIVE).param(t.id()).query(Long.class).single();
    var byStall = jdbc.sql("""
        SELECT s.id, s.name, s.emoji, COALESCE(SUM(l.qty * l.unit_price_cents), 0) AS sales
        FROM stalls s
        LEFT JOIN order_tickets tk ON tk.stall_id = s.id
        LEFT JOIN orders o ON o.id = tk.order_id AND o.created_at >= now() - make_interval(days => ?) AND o.payment_status IN ('pending','paid')
        LEFT JOIN order_lines l ON l.ticket_id = tk.id AND o.id IS NOT NULL
        WHERE s.tenant_id = ? AND NOT s.archived
        GROUP BY s.id ORDER BY sales DESC""").params(d, t.id()).query().listOfRows();
    var topItems = jdbc.sql("""
        SELECT l.name, SUM(l.qty) AS qty, SUM(l.qty * l.unit_price_cents) AS sales
        FROM order_lines l JOIN order_tickets tk ON tk.id = l.ticket_id JOIN orders o ON o.id = tk.order_id
        WHERE o.tenant_id = ? AND o.created_at >= now() - make_interval(days => ?) AND o.payment_status IN ('pending','paid')
        GROUP BY l.name ORDER BY qty DESC LIMIT 5""").params(t.id(), d).query().listOfRows();
    var byDay = jdbc.sql("""
        SELECT to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day, COUNT(*) AS orders, SUM(total_cents) AS sales
        FROM orders WHERE tenant_id = ? AND created_at >= now() - make_interval(days => ?) AND payment_status IN ('pending','paid')
        GROUP BY 1 ORDER BY 1""").params(t.id(), d).query().listOfRows();
    return obj("days", d, "ordersCount", count, "salesCents", sales, "avgOrderCents", count == 0 ? 0 : Math.round((double) sales / count),
        "activeOrders", active, "byStall", camel(byStall), "topItems", camel(topItems), "byDay", camel(byDay));
  }

  /** Getting-started checklist, worked out from the business's data. */
  @GetMapping("/setup")
  public Map<String, Object> setup(HttpServletRequest req) {
    TenantRow t = owner(req);
    int stalls = stallCount(t.id());
    int items = jdbc.sql("SELECT COUNT(*) FROM menu_items WHERE tenant_id = ? AND NOT archived").param(t.id()).query(Integer.class).single();
    int staff = jdbc.sql("SELECT COUNT(*) FROM users WHERE tenant_id = ? AND is_active").param(t.id()).query(Integer.class).single();
    int sold = jdbc.sql("SELECT COUNT(*) FROM orders WHERE tenant_id = ? AND payment_status IN " + LIVE).param(t.id()).query(Integer.class).single();
    List<Map<String, Object>> steps = List.of(
        obj("key", "stalls", "done", stalls > 0, "tab", "stalls"),
        obj("key", "menu", "done", items > 0, "tab", "menu"),
        obj("key", "branding", "done", !t.logoData().isBlank() || !t.brandColor().isBlank(), "tab", "branding"),
        obj("key", "payments", "done", t.razorpayKeyId() != null && !t.razorpayKeyId().isBlank(), "tab", "payments", "optional", true),
        obj("key", "staff", "done", staff > 1, "tab", "staff", "optional", true),
        obj("key", "first_order", "done", sold > 0, "tab", null));
    boolean complete = steps.stream().filter(s -> s.get("optional") == null).allMatch(s -> Boolean.TRUE.equals(s.get("done")));
    Long daysLeft = t.trialEndsAt() == null ? null
        : Math.max(0, (long) Math.ceil((t.trialEndsAt().toInstant().toEpochMilli() - System.currentTimeMillis()) / 86400e3));
    return obj("steps", steps, "complete", complete, "trialEndsAt", t.trialEndsAt(), "trialDaysLeft", daysLeft);
  }

  // ---------------------------------------------------------------- stalls

  @GetMapping("/stalls")
  public Map<String, Object> stalls(HttpServletRequest req) {
    TenantRow t = owner(req);
    var rows = jdbc.sql("""
        SELECT s.id, s.name, s.emoji, s.cuisine, s.is_open,
               (SELECT COUNT(*) FROM menu_items mi WHERE mi.stall_id = s.id AND NOT mi.archived) AS item_count,
               (SELECT MIN(code) FROM menu_items mi WHERE mi.stall_id = s.id AND NOT mi.archived) AS min_code,
               (SELECT MAX(code) FROM menu_items mi WHERE mi.stall_id = s.id AND NOT mi.archived) AS max_code
        FROM stalls s WHERE s.tenant_id = ? AND NOT s.archived ORDER BY s.created_at, s.id""").param(t.id()).query().listOfRows();
    var out = camel(rows);
    for (Map<String, Object> r : out) {
      // The number range new items take: the owner's custom series or the stall's default hundred.
      var series = codes.series(t.id(), (UUID) r.get("id"));
      r.put("series", obj("from", series.from(), "to", series.to(), "custom", series.custom()));
    }
    Map<String, Object> p = plan(t);
    Integer max = limits.limit(t, "stalls");
    return obj("stalls", out, "maxStalls", max == null ? com.courthub.billing.Limits.UNLIMITED_STALLS : max, "planName", p.get("name"));
  }

  @PostMapping("/stalls")
  @ResponseStatus(HttpStatus.CREATED)
  public Map<String, Object> addStall(@RequestBody(required = false) Map<String, Object> body, HttpServletRequest req) {
    TenantRow t = owner(req);
    Map<String, Object> b = Check.body(body);
    String name = Check.str(b.get("name"), "Stall name", 60);
    String emoji = Check.str(b.get("emoji"), "Icon", 8, true);
    String cuisine = Check.str(b.get("cuisine"), "Cuisine", 60, true);
    limits.check(t, "stalls", 1);
    UUID id = UUID.randomUUID();
    jdbc.sql("INSERT INTO stalls (id, tenant_id, name, emoji, cuisine) VALUES (?, ?, ?, ?, ?)")
        .params(id, t.id(), name, emoji.isEmpty() ? "🍴" : emoji, cuisine).update();
    orders.menuChanged(t.id());
    return obj("stall", obj("id", id, "name", name, "emoji", emoji.isEmpty() ? "🍴" : emoji, "cuisine", cuisine, "isOpen", true));
  }

  @PatchMapping("/stalls/{id}")
  @Transactional // a series change and its renumbering succeed or fail together
  public Map<String, Object> editStall(@PathVariable String id, @RequestBody(required = false) Map<String, Object> body, HttpServletRequest req) {
    TenantRow t = owner(req);
    Map<String, Object> s = ownStall(t, id);
    Map<String, Object> b = Check.body(body);
    if (b.containsKey("name")) jdbc.sql("UPDATE stalls SET name = ? WHERE id = ?").params(Check.str(b.get("name"), "Stall name", 60), s.get("id")).update();
    if (b.containsKey("emoji")) jdbc.sql("UPDATE stalls SET emoji = ? WHERE id = ?").params(Check.str(b.get("emoji"), "Icon", 8), s.get("id")).update();
    if (b.containsKey("cuisine")) jdbc.sql("UPDATE stalls SET cuisine = ? WHERE id = ?").params(Check.str(b.get("cuisine"), "Cuisine", 60, true), s.get("id")).update();
    if (b.containsKey("isOpen")) jdbc.sql("UPDATE stalls SET is_open = ? WHERE id = ?").params(Check.bool(b.get("isOpen"), "isOpen"), s.get("id")).update();
    if (b.containsKey("codeFrom") || b.containsKey("codeTo")) {
      // Custom item number series; both null goes back to the default hundred.
      if (b.get("codeFrom") == null && b.get("codeTo") == null) {
        jdbc.sql("UPDATE stalls SET code_from = NULL, code_to = NULL WHERE id = ?").param(s.get("id")).update();
      } else {
        codes.checkSeries(t.id(), (UUID) s.get("id"), b.get("codeFrom"), b.get("codeTo"));
        jdbc.sql("UPDATE stalls SET code_from = ?, code_to = ? WHERE id = ?")
            .params(((Number) b.get("codeFrom")).intValue(), ((Number) b.get("codeTo")).intValue(), s.get("id")).update();
      }
    }
    int renumbered = -1;
    if (Boolean.TRUE.equals(b.get("renumber"))) renumbered = codes.renumber(t.id(), (UUID) s.get("id"));
    orders.menuChanged(t.id());
    Map<String, Object> out = obj("stall", ownStall(t, id));
    if (renumbered >= 0) out.put("renumbered", renumbered);
    return out;
  }

  /** Stalls and items are archived, not deleted, so past orders and reports stay intact. */
  @DeleteMapping("/stalls/{id}")
  @Transactional
  public Map<String, Object> removeStall(@PathVariable String id, HttpServletRequest req) {
    TenantRow t = owner(req);
    Map<String, Object> s = ownStall(t, id);
    int open = jdbc.sql("SELECT COUNT(*) FROM order_tickets WHERE stall_id = ? AND status <> 'collected'").param(s.get("id")).query(Integer.class).single();
    if (open > 0) throw ApiException.conflict(s.get("name") + " still has " + open + " open order(s). Finish them first.", "HAS_OPEN_ORDERS");
    jdbc.sql("UPDATE stalls SET archived = TRUE, is_open = FALSE WHERE id = ?").param(s.get("id")).update();
    jdbc.sql("UPDATE users SET is_active = FALSE WHERE stall_id = ?").param(s.get("id")).update();
    orders.menuChanged(t.id());
    return obj("ok", true);
  }

  // ---------------------------------------------------------------- menu items

  @GetMapping("/items")
  public Map<String, Object> items(@RequestParam(required = false) String stallId, HttpServletRequest req) {
    TenantRow t = owner(req);
    Map<String, Object> s = ownStall(t, stallId);
    var rows = jdbc.sql("SELECT mi.id, mi.stall_id, mi.name, mi.description, mi.code, mi.price_cents, mi.is_veg, mi.is_available, mi.translations, mi.tax_rate_bp, mi.packaging_cents, mi.category_id, "
        + ItemImages.LIST_COLUMNS + " FROM menu_items mi WHERE mi.stall_id = ? AND NOT mi.archived ORDER BY mi.code NULLS LAST, mi.created_at").param(s.get("id")).query().listOfRows();
    List<Map<String, Object>> out = new java.util.ArrayList<>(camel(rows).stream().map(AdminController::itemOut).map(java.util.HashMap::new).toList());
    orders.itemOptions().decorate(out);
    return obj("items", out);
  }

  @PostMapping("/items")
  @ResponseStatus(HttpStatus.CREATED)
  public Map<String, Object> addItem(@RequestBody(required = false) Map<String, Object> body, HttpServletRequest req) {
    TenantRow t = owner(req);
    Map<String, Object> b = Check.body(body);
    Map<String, Object> s = ownStall(t, (String) b.get("stallId"));
    limits.check(t, "items", 1);
    UUID id = UUID.randomUUID();
    UUID stallUuid = (UUID) s.get("id");
    // An owner may choose the number; otherwise the next one in this stall's hundred.
    int code = b.get("code") == null || "".equals(b.get("code")) ? codes.next(t.id(), stallUuid) : codes.check(t.id(), b.get("code"), null);
    // The menu category it shows under: the one chosen, or the stall's first one.
    UUID category = categories.forItem(t, b.get("categoryId"), stallUuid);
    jdbc.sql("""
        INSERT INTO menu_items (id, tenant_id, stall_id, name, description, price_cents, is_veg, translations, code, tax_rate_bp, packaging_cents,
                                category_id, sort)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?::jsonb, ?, ?, ?, ?, ?)""")
        .params(id, t.id(), stallUuid, Check.str(b.get("name"), "Item name", 80), Check.str(b.get("description"), "Description", 200, true),
            Check.longInt(b.get("priceCents"), "Price", 0, 10_000_000), b.get("isVeg") == null || Check.bool(b.get("isVeg"), "isVeg"),
            MenuLanguages.checkTranslations(b.get("translations")), code, itemRate(b.get("taxRateBp")),
            b.get("packagingCents") == null ? 0L : Check.longInt(b.get("packagingCents"), "Packaging charge", 0, 100_000),
            category, categories.nextItemSort(category))
        .update();
    orders.menuChanged(t.id());
    return obj("item", itemOut(ownItem(t, id.toString())));
  }

  /** Sets an item's photo (a data: URL; the browser resizes it first). */
  @org.springframework.web.bind.annotation.PutMapping("/items/{id}/image")
  public Map<String, Object> setItemImage(@PathVariable String id, @RequestBody(required = false) Map<String, Object> body, HttpServletRequest req) {
    TenantRow t = owner(req);
    Object iid = ownItem(t, id).get("id");
    ItemImages.Image img = ItemImages.decode(Check.body(body).get("image"));
    jdbc.sql("UPDATE menu_items SET image = ?, image_type = ?, image_version = image_version + 1 WHERE id = ?").params(img.bytes(), img.type(), iid).update();
    orders.menuChanged(t.id());
    return obj("item", itemOut(ownItem(t, id)));
  }

  @DeleteMapping("/items/{id}/image")
  public Map<String, Object> removeItemImage(@PathVariable String id, HttpServletRequest req) {
    TenantRow t = owner(req);
    Object iid = ownItem(t, id).get("id");
    jdbc.sql("UPDATE menu_items SET image = NULL, image_type = '', image_version = image_version + 1 WHERE id = ?").param(iid).update();
    orders.menuChanged(t.id());
    return obj("item", itemOut(ownItem(t, id)));
  }

  @PatchMapping("/items/{id}")
  @Transactional // an edit form saves several fields at once: one bad field (a taken number) keeps all of them unchanged
  public Map<String, Object> editItem(@PathVariable String id, @RequestBody(required = false) Map<String, Object> body, HttpServletRequest req) {
    TenantRow t = owner(req);
    Object iid = ownItem(t, id).get("id");
    Map<String, Object> b = Check.body(body);
    if (b.containsKey("name")) jdbc.sql("UPDATE menu_items SET name = ? WHERE id = ?").params(Check.str(b.get("name"), "Item name", 80), iid).update();
    if (b.containsKey("code")) jdbc.sql("UPDATE menu_items SET code = ? WHERE id = ?").params(codes.check(t.id(), b.get("code"), (UUID) iid), iid).update();
    if (b.containsKey("description")) jdbc.sql("UPDATE menu_items SET description = ? WHERE id = ?").params(Check.str(b.get("description"), "Description", 200, true), iid).update();
    if (b.containsKey("priceCents")) jdbc.sql("UPDATE menu_items SET price_cents = ? WHERE id = ?").params(Check.longInt(b.get("priceCents"), "Price", 0, 10_000_000), iid).update();
    if (b.containsKey("taxRateBp")) jdbc.sql("UPDATE menu_items SET tax_rate_bp = ? WHERE id = ?").params(itemRate(b.get("taxRateBp")), iid).update();
    if (b.containsKey("packagingCents")) {
      jdbc.sql("UPDATE menu_items SET packaging_cents = ? WHERE id = ?").params(Check.longInt(b.get("packagingCents"), "Packaging charge", 0, 100_000), iid).update();
    }
    if (b.containsKey("isVeg")) jdbc.sql("UPDATE menu_items SET is_veg = ? WHERE id = ?").params(Check.bool(b.get("isVeg"), "isVeg"), iid).update();
    if (b.containsKey("translations")) {
      jdbc.sql("UPDATE menu_items SET translations = ?::jsonb WHERE id = ?").params(MenuLanguages.checkTranslations(b.get("translations")), iid).update();
    }
    if (b.containsKey("isAvailable")) jdbc.sql("UPDATE menu_items SET is_available = ? WHERE id = ?").params(Check.bool(b.get("isAvailable"), "isAvailable"), iid).update();
    if (b.get("categoryId") != null && !"".equals(b.get("categoryId"))) {
      UUID cat = categories.forItem(t, b.get("categoryId"), (UUID) ownItem(t, id).get("stallId"));
      jdbc.sql("UPDATE menu_items SET category_id = ?, sort = ? WHERE id = ? AND category_id IS DISTINCT FROM ?")
          .params(cat, categories.nextItemSort(cat), iid, cat).update(); // moved: goes to the end of its new category
    }
    orders.menuChanged(t.id());
    return obj("item", itemOut(ownItem(t, id)));
  }

  /** Sizes and add-ons of an item: the whole list is replaced by what the editor sends. */
  @org.springframework.web.bind.annotation.PutMapping("/items/{id}/options")
  @Transactional
  public Map<String, Object> saveOptions(@PathVariable String id, @RequestBody(required = false) Map<String, Object> body, HttpServletRequest req) {
    TenantRow t = owner(req);
    if (!tenants.has(t.id(), "item_options")) {
      throw new ApiException(402, "Sizes and add-ons are not part of your plan. Add them under Billing.", "FEATURE_LOCKED");
    }
    UUID iid = (UUID) ownItem(t, id).get("id");
    orders.itemOptions().save(t.id(), iid, Check.body(body).get("groups"));
    orders.menuChanged(t.id());
    return obj("options", orders.itemOptions().forItem(iid));
  }

  @DeleteMapping("/items/{id}")
  public Map<String, Object> removeItem(@PathVariable String id, HttpServletRequest req) {
    TenantRow t = owner(req);
    jdbc.sql("UPDATE menu_items SET archived = TRUE WHERE id = ?").param(ownItem(t, id).get("id")).update();
    orders.menuChanged(t.id());
    return obj("ok", true);
  }

  // ---------------------------------------------------------------- orders

  @GetMapping("/orders")
  public Map<String, Object> listOrders(@RequestParam(defaultValue = "100") int limit, HttpServletRequest req) {
    TenantRow t = owner(req);
    List<UUID> ids = jdbc.sql("SELECT id FROM orders WHERE tenant_id = ? ORDER BY created_at DESC LIMIT ?")
        .params(t.id(), Math.min(Math.max(limit, 1), 500)).query(UUID.class).list();
    List<Order> list = new ArrayList<>();
    ids.forEach(id -> orders.getOrder(id).ifPresent(list::add));
    return obj("orders", list);
  }

  /** "Cash received" for orders paid at the counter, or a full refund (through Razorpay for online payments). */
  @PatchMapping("/orders/{id}/payment")
  public Map<String, Object> payment(@PathVariable String id, @RequestBody(required = false) Map<String, Object> body, HttpServletRequest req) {
    TenantRow t = owner(req);
    UUID oid = OrderService.parseUuid(id);
    OrderService.OrderRow o = oid == null ? null : orders.row(oid).filter(r -> r.tenantId().equals(t.id())).orElse(null);
    if (o == null) throw ApiException.notFound("Order");
    String status = Check.oneOf(Check.body(body).get("status"), "Payment status", List.of("paid", "refunded"));
    if (status.equals("paid")) {
      int changed = jdbc.sql("UPDATE orders SET payment_status = 'paid', paid_at = now() WHERE id = ? AND payment_status = 'pending'").param(oid).update();
      if (changed == 0) throw ApiException.conflict("Only cash orders waiting at the counter can be marked paid", "BAD_TRANSITION");
    } else {
      orders.refund(t, o);
    }
    Order view = orders.getOrder(oid).orElseThrow();
    orders.publish(view);
    return obj("order", view);
  }

  // ---------------------------------------------------------------- online payments (the business's own Razorpay account)

  private Map<String, Object> paymentsOut(TenantRow t) {
    return obj("connected", t.razorpayConnected(), "keyId", t.razorpayKeyId(), "connectedAt", t.razorpayConnectedAt(),
        "webhookSecretSet", !t.razorpayWebhookSecretEnc().isBlank(),
        "webhookUrl", mailer.link("api/webhooks/razorpay/" + t.id()), "devMock", payments.devMock(), "methods", payments.methodsFor(t));
  }

  @GetMapping("/payments")
  public Map<String, Object> paymentSettings(HttpServletRequest req) {
    return paymentsOut(owner(req));
  }

  /** Connects Razorpay. Keys are checked with Razorpay first; secrets are stored encrypted and never shown again. */
  @PostMapping("/payments/razorpay")
  public Map<String, Object> connectRazorpay(@RequestBody(required = false) Map<String, Object> body, HttpServletRequest req) {
    TenantRow t = owner(req);
    Auth.requireFresh(req);
    Map<String, Object> b = Check.body(body);
    String keyId = Check.str(b.get("keyId"), "Key ID", 64).trim();
    if (!keyId.matches("^rzp_(test|live)_[A-Za-z0-9]{6,40}$")) throw ApiException.bad("The Key ID should start with rzp_test_ or rzp_live_");
    String keySecret = Check.str(b.get("keySecret"), "Key secret", 128).trim();
    String webhookSecret = Check.str(b.get("webhookSecret"), "Webhook secret", 128, true).trim();
    boolean valid;
    try {
      valid = payments.validKeys(keyId, keySecret);
    } catch (IllegalStateException e) {
      throw new ApiException(502, "Could not reach Razorpay to check the keys: " + e.getMessage(), "PAYMENT_PROVIDER_ERROR");
    }
    if (!valid) throw ApiException.bad("Razorpay did not accept these keys. Check the Key ID and secret in your Razorpay dashboard.");
    jdbc.sql("""
        UPDATE tenants SET razorpay_key_id = ?, razorpay_key_secret_enc = ?, razorpay_webhook_secret_enc = ?, razorpay_connected_at = now()
        WHERE id = ?""").params(keyId, payments.encrypt(keySecret), webhookSecret.isEmpty() ? "" : payments.encrypt(webhookSecret), t.id()).update();
    paymentsChanged(req, t, "connected a Razorpay account (" + keyId + ")");
    orders.menuChanged(t.id());
    return paymentsOut(tenants.byId(t.id()).orElseThrow());
  }

  @DeleteMapping("/payments/razorpay")
  public Map<String, Object> disconnectRazorpay(HttpServletRequest req) {
    TenantRow t = owner(req);
    Auth.requireFresh(req);
    jdbc.sql("UPDATE tenants SET razorpay_key_id = '', razorpay_key_secret_enc = '', razorpay_webhook_secret_enc = '', razorpay_connected_at = NULL WHERE id = ?")
        .param(t.id()).update();
    paymentsChanged(req, t, "disconnected the Razorpay account");
    orders.menuChanged(t.id());
    return paymentsOut(tenants.byId(t.id()).orElseThrow());
  }

  // ---------------------------------------------------------------- SMS / WhatsApp alerts

  @GetMapping("/notifications")
  public Map<String, Object> notifications(HttpServletRequest req) {
    TenantRow t = owner(req);
    boolean included = tenants.has(t.id(), "notifications");
    List<Map<String, Object>> recent = camel(jdbc.sql("""
        SELECT n.id, n.event, n.channel, n.to_phone, n.body, n.status, n.attempts, n.error, n.created_at, n.sent_at,
               o.number, r.number AS booking_number
        FROM notifications n LEFT JOIN orders o ON o.id = n.order_id LEFT JOIN reservations r ON r.id = n.reservation_id
        WHERE n.tenant_id = ? ORDER BY n.created_at DESC LIMIT 100""")
        .param(t.id()).query().listOfRows());
    recent.forEach(r -> r.put("toPhone", com.courthub.orders.OrderViews.maskPhone((String) r.get("toPhone"))));
    Map<String, Object> counts = camel(jdbc.sql("""
        SELECT COUNT(*) FILTER (WHERE status = 'sent') AS sent, COUNT(*) FILTER (WHERE status = 'failed') AS failed,
               COUNT(*) FILTER (WHERE status = 'queued') AS queued
        FROM notifications WHERE tenant_id = ? AND created_at >= now() - interval '30 days'""").param(t.id()).query().singleRow());
    return obj("included", included, "provider", notifier.provider(), "smsEnabled", t.smsEnabled(), "whatsappEnabled", t.whatsappEnabled(),
        "notifyOnPlaced", t.notifyOnPlaced(), "phoneCountryCode", t.phoneCountryCode(), "channels", notifier.channelsFor(t),
        "counts", counts, "recent", recent);
  }

  @PatchMapping("/notifications/settings")
  public Map<String, Object> notificationSettings(@RequestBody(required = false) Map<String, Object> body, HttpServletRequest req) {
    TenantRow t = owner(req);
    Map<String, Object> b = Check.body(body);
    if (b.containsKey("smsEnabled")) jdbc.sql("UPDATE tenants SET sms_enabled = ? WHERE id = ?").params(Check.bool(b.get("smsEnabled"), "SMS"), t.id()).update();
    if (b.containsKey("whatsappEnabled")) jdbc.sql("UPDATE tenants SET whatsapp_enabled = ? WHERE id = ?").params(Check.bool(b.get("whatsappEnabled"), "WhatsApp"), t.id()).update();
    if (b.containsKey("notifyOnPlaced")) jdbc.sql("UPDATE tenants SET notify_on_placed = ? WHERE id = ?").params(Check.bool(b.get("notifyOnPlaced"), "Order received alert"), t.id()).update();
    if (b.containsKey("phoneCountryCode")) {
      String cc = Check.str(b.get("phoneCountryCode"), "Country code", 5);
      if (!cc.matches("^\\+[1-9]\\d{0,3}$")) throw ApiException.bad("Country code must look like +91");
      jdbc.sql("UPDATE tenants SET phone_country_code = ? WHERE id = ?").params(cc, t.id()).update();
    }
    orders.menuChanged(t.id());
    return notifications(req);
  }

  @PostMapping("/notifications/{id}/retry")
  public Map<String, Object> retryNotification(@PathVariable String id, HttpServletRequest req) {
    TenantRow t = owner(req);
    UUID nid = OrderService.parseUuid(id);
    String status = nid == null ? null : jdbc.sql("SELECT status FROM notifications WHERE id = ? AND tenant_id = ?").params(nid, t.id())
        .query(String.class).optional().orElse(null);
    if (status == null) throw ApiException.notFound("Message");
    if (!"failed".equals(status)) throw ApiException.conflict("Only failed messages can be retried", "BAD_TRANSITION");
    notifier.retry(nid);
    return obj("notification", camel(jdbc.sql("SELECT id, status, attempts, error FROM notifications WHERE id = ?").param(nid).query().singleRow()));
  }

  // ---------------------------------------------------------------- staff accounts

  @GetMapping("/users")
  public Map<String, Object> users(HttpServletRequest req) {
    TenantRow t = owner(req);
    return obj("users", jdbc.sql("SELECT * FROM users WHERE tenant_id = ? ORDER BY role, name").param(t.id()).query(UserRow.class).list()
        .stream().map(UserRow::out).toList());
  }

  @PostMapping("/users")
  @ResponseStatus(HttpStatus.CREATED)
  public Map<String, Object> addUser(@RequestBody(required = false) Map<String, Object> body, HttpServletRequest req) {
    TenantRow t = owner(req);
    Map<String, Object> b = Check.body(body);
    String role = Check.oneOf(b.get("role"), "Role", List.of("court_admin", "stall_staff", "cashier", "waiter"));
    if (role.equals("court_admin")) Auth.requireFresh(req); // a manager can do everything the owner can
    Object stallId = role.equals("stall_staff") ? ownStall(t, (String) b.get("stallId")).get("id") : null;
    String email = Check.email(b.get("email"));
    String name = Check.name(b.get("name"), "Name", 80);
    // With no password the person gets an email with a link to choose their own (valid 7 days).
    Object pw = b.get("password");
    boolean invite = pw == null || "".equals(pw);
    String hash = passwords.encode(invite ? java.util.UUID.randomUUID() + "-unusable" : com.courthub.auth.PasswordPolicy.check(pw, role, email));
    if (!jdbc.sql("SELECT 1 FROM users WHERE lower(email) = ?").param(email).query().listOfRows().isEmpty()) {
      throw ApiException.conflict("That email is already registered", "EMAIL_TAKEN");
    }
    limits.check(t, "staff", 1);
    if (invite) {
      // Invitations are emails sent in CourtHub's name to an address someone typed in, so they are not open to anyone who just signed up.
      if (Auth.require(req).user().emailVerifiedAt() == null) {
        throw ApiException.conflict("Confirm your own email address first (we sent you a link), then invite your staff.", "VERIFY_EMAIL_FIRST");
      }
      if (jdbc.sql("SELECT COUNT(*) FROM emails WHERE tenant_id = ? AND template = 'account_ready' AND created_at > now() - interval '1 day'")
          .param(t.id()).query(Integer.class).single() >= MAX_INVITES_A_DAY) {
        throw new ApiException(429, "That is a lot of invitations for one day. Please try again tomorrow, or choose a password for them yourself.", "TOO_MANY_INVITES");
      }
    }
    UUID id = UUID.randomUUID();
    jdbc.sql("INSERT INTO users (id, tenant_id, stall_id, email, name, password_hash, role) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .params(id, t.id(), stallId, email, name, hash, role).update();
    if (invite) {
      String token = tokens.create(id, "reset_password", java.time.Duration.ofDays(7));
      mailer.send("account_ready", email, obj("name", name, "tenantName", t.name(), "role", role.equals("court_admin") ? "manager" : role.equals("cashier") ? "cashier" : role.equals("waiter") ? "waiter" : "kitchen staff",
          "link", mailer.link("reset/" + token)), t.id(), null);
    }
    return obj("user", jdbc.sql("SELECT * FROM users WHERE id = ?").param(id).query(UserRow.class).single().out(), "invited", invite);
  }

  @PatchMapping("/users/{id}")
  public Map<String, Object> editUser(@PathVariable String id, @RequestBody(required = false) Map<String, Object> body, HttpServletRequest req) {
    CurrentUser cu = Auth.require(req, "court_admin");
    UUID uid = OrderService.parseUuid(id);
    UserRow u = uid == null ? null : jdbc.sql("SELECT * FROM users WHERE id = ? AND tenant_id = ?").params(uid, cu.tenant().id())
        .query(UserRow.class).optional().orElse(null);
    if (u == null) throw ApiException.notFound("User");
    boolean active = Check.bool(Check.body(body).get("isActive"), "isActive");
    if (u.id().equals(cu.user().id()) && !active) throw ApiException.conflict("You cannot deactivate your own account", "SELF");
    if (active && !Boolean.TRUE.equals(u.isActive())) limits.check(cu.tenant(), "staff", 1);
    if ("court_admin".equals(u.role())) Auth.requireFresh(req);
    // Switching someone off also ends their sessions and any set-password link, so switching them on again does not revive those.
    jdbc.sql("UPDATE users SET is_active = ?, token_version = token_version + ? WHERE id = ?").params(active, active ? 0 : 1, u.id()).update();
    if (!active) tokens.revoke(u.id(), "reset_password");
    return obj("user", jdbc.sql("SELECT * FROM users WHERE id = ?").param(u.id()).query(UserRow.class).single().out());
  }

  // ---------------------------------------------------------------- settings & branding

  @GetMapping("/settings")
  public Map<String, Object> settings(HttpServletRequest req) {
    TenantRow t = owner(req);
    return obj("tenant", tenants.tenantOut(t), "plan", plan(t), "stallCount", stallCount(t.id()));
  }

  @PatchMapping("/settings")
  @Transactional
  public Map<String, Object> saveSettings(@RequestBody(required = false) Map<String, Object> body, HttpServletRequest req) {
    TenantRow t = owner(req);
    Map<String, Object> b = Check.body(body);
    if (b.containsKey("name")) jdbc.sql("UPDATE tenants SET name = ? WHERE id = ?").params(Check.name(b.get("name"), "Business name", 80), t.id()).update();
    if (b.containsKey("location")) jdbc.sql("UPDATE tenants SET location = ? WHERE id = ?").params(Check.str(b.get("location"), "Location", 120, true), t.id()).update();
    if (b.containsKey("taxRateBp")) jdbc.sql("UPDATE tenants SET tax_rate_bp = ? WHERE id = ?").params(Check.integer(b.get("taxRateBp"), "Tax rate", 0, 5000), t.id()).update();
    if (b.containsKey("taxMode")) jdbc.sql("UPDATE tenants SET tax_mode = ? WHERE id = ?").params(Check.oneOf(b.get("taxMode"), "Tax type", List.of("simple", "gst")), t.id()).update();
    if (b.containsKey("gstin")) {
      String g = Check.str(b.get("gstin"), "GSTIN", 15, true).trim().toUpperCase(java.util.Locale.ROOT);
      if (!g.isEmpty() && !com.courthub.tax.TaxService.validGstin(g)) throw ApiException.bad("That GSTIN is not valid. Check the 15 characters.");
      jdbc.sql("UPDATE tenants SET gstin = ? WHERE id = ?").params(g, t.id()).update();
    }
    if (b.containsKey("legalName")) jdbc.sql("UPDATE tenants SET legal_name = ? WHERE id = ?").params(Check.str(b.get("legalName"), "Registered name", 120, true).trim(), t.id()).update();
    if (b.containsKey("pricesIncludeTax")) jdbc.sql("UPDATE tenants SET prices_include_tax = ? WHERE id = ?").params(Check.bool(b.get("pricesIncludeTax"), "Prices include tax"), t.id()).update();
    if (b.containsKey("serviceChargeBp")) jdbc.sql("UPDATE tenants SET service_charge_bp = ? WHERE id = ?").params(Check.integer(b.get("serviceChargeBp"), "Service charge", 0, 2000), t.id()).update();
    if (b.containsKey("roundOff")) jdbc.sql("UPDATE tenants SET round_off = ? WHERE id = ?").params(Check.bool(b.get("roundOff"), "Round off"), t.id()).update();
    if ("gst".equals(jdbc.sql("SELECT tax_mode FROM tenants WHERE id = ?").param(t.id()).query(String.class).single())
        && jdbc.sql("SELECT gstin FROM tenants WHERE id = ?").param(t.id()).query(String.class).single().isEmpty()) {
      throw ApiException.bad("Enter your GSTIN to print GST bills"); // the whole save is undone
    }
    if (b.containsKey("upiId")) {
      // The business's own UPI ID; the counter shows a QR code that pays it directly. Empty = no QR.
      String upi = Check.str(b.get("upiId"), "UPI ID", 100, true).trim();
      if (!upi.isEmpty() && !upi.matches("^[A-Za-z0-9._-]{2,64}@[A-Za-z][A-Za-z0-9]{1,32}$")) {
        throw ApiException.bad("Enter a UPI ID like yourshop@okaxis");
      }
      if (!upi.equals(jdbc.sql("SELECT upi_id FROM tenants WHERE id = ?").param(t.id()).query(String.class).single())) {
        Auth.requireFresh(req);
        jdbc.sql("UPDATE tenants SET upi_id = ? WHERE id = ?").params(upi, t.id()).update();
        paymentsChanged(req, t, upi.isEmpty() ? "removed the UPI ID" : "changed the UPI ID to " + upi);
      }
    }
    if (b.containsKey("menuLanguages")) {
      String wanted = MenuLanguages.checkList(b.get("menuLanguages"));
      if (!wanted.isBlank() && !tenants.has(t.id(), "menu_languages")) {
        throw new ApiException(402, "Menu languages are not part of your plan. Add them under Billing.", "FEATURE_LOCKED");
      }
      jdbc.sql("UPDATE tenants SET menu_languages = ? WHERE id = ?").params(wanted, t.id()).update();
    }
    if (b.containsKey("currency")) {
      String c = Check.str(b.get("currency"), "Currency", 3).toUpperCase(Locale.ROOT);
      try {
        java.util.Currency.getInstance(c);
      } catch (IllegalArgumentException e) {
        throw ApiException.bad("Currency must be an ISO code such as INR, USD or EUR");
      }
      jdbc.sql("UPDATE tenants SET currency = ? WHERE id = ?").params(c, t.id()).update();
    }
    orders.menuChanged(t.id());
    return obj("tenant", tenants.tenantOut(tenants.byId(t.id()).orElseThrow()));
  }

  @PatchMapping("/branding")
  public Map<String, Object> branding(@RequestBody(required = false) Map<String, Object> body, HttpServletRequest req) {
    TenantRow t = owner(req);
    Map<String, Object> b = Check.body(body);
    boolean whiteLabel = tenants.whiteLabel(t);
    if (b.containsKey("brandColor")) {
      String c = Check.str(b.get("brandColor"), "Brand colour", 7, true);
      if (!c.isEmpty() && !c.matches("^#[0-9a-fA-F]{6}$")) throw ApiException.bad("Brand colour must look like #1971c2");
      jdbc.sql("UPDATE tenants SET brand_color = ? WHERE id = ?").params(c.toLowerCase(Locale.ROOT), t.id()).update();
    }
    if (b.containsKey("logo")) {
      Object v = b.get("logo");
      String logo = v == null ? "" : String.valueOf(v);
      if (!logo.isEmpty() && !LOGO.matcher(logo).matches()) throw ApiException.bad("Logo must be a PNG, JPG, WebP or SVG image");
      if (logo.length() > 200_000) throw ApiException.bad("Logo is too large (max about 150 KB)");
      jdbc.sql("UPDATE tenants SET logo_data = ? WHERE id = ?").params(logo, t.id()).update();
    }
    if (b.containsKey("tagline")) jdbc.sql("UPDATE tenants SET tagline = ? WHERE id = ?").params(Check.str(b.get("tagline"), "Tagline", 100, true), t.id()).update();
    if (b.containsKey("customDomain")) {
      String d = Check.str(b.get("customDomain"), "Web address", 253, true).toLowerCase(Locale.ROOT)
          .replaceFirst("^https?://", "").replaceFirst("/.*$", "");
      if (d.isEmpty()) {
        jdbc.sql("UPDATE tenants SET custom_domain = NULL WHERE id = ?").param(t.id()).update();
      } else {
        if (!whiteLabel) throw new ApiException(402, "Your own web address is an add-on (Your own brand and web address). Add it under Billing.", "FEATURE_LOCKED");
        if (tenants.reservedHost(d)) throw ApiException.conflict("That web address belongs to CourtHub. Use an address you own.", "DOMAIN_RESERVED");
        if (!DOMAIN.matcher(d).matches()) throw ApiException.bad("Enter a web address like order.yourbrand.com");
        if (!jdbc.sql("SELECT 1 FROM tenants WHERE custom_domain = ? AND id <> ?").params(d, t.id()).query().listOfRows().isEmpty()) {
          throw ApiException.conflict("That web address is already used by another business", "DOMAIN_TAKEN");
        }
        jdbc.sql("UPDATE tenants SET custom_domain = ? WHERE id = ?").params(d, t.id()).update();
      }
    }
    orders.menuChanged(t.id());
    return obj("tenant", tenants.tenantOut(tenants.byId(t.id()).orElseThrow()), "whiteLabel", whiteLabel);
  }

  /** {image: "data:image/jpeg;base64,…"}: the cover photo across the top of the ordering page. */
  @org.springframework.web.bind.annotation.PutMapping("/branding/cover")
  public Map<String, Object> setCover(@RequestBody(required = false) Map<String, Object> body, HttpServletRequest req) {
    TenantRow t = owner(req);
    ItemImages.Image img = ItemImages.decode(Check.body(body).get("image"));
    jdbc.sql("""
        INSERT INTO tenant_covers (tenant_id, image, image_type, version) VALUES (?, ?, ?, ?)
        ON CONFLICT (tenant_id) DO UPDATE SET image = EXCLUDED.image, image_type = EXCLUDED.image_type,
          version = GREATEST(EXCLUDED.version, tenant_covers.version + 1), updated_at = now()""")
        .params(t.id(), img.bytes(), img.type(), System.currentTimeMillis()).update();
    orders.menuChanged(t.id());
    return obj("coverUrl", tenants.coverUrl(t));
  }

  @DeleteMapping("/branding/cover")
  public Map<String, Object> removeCover(HttpServletRequest req) {
    TenantRow t = owner(req);
    jdbc.sql("DELETE FROM tenant_covers WHERE tenant_id = ?").param(t.id()).update();
    orders.menuChanged(t.id());
    return obj("ok", true);
  }
}
