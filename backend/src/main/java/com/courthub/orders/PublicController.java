package com.courthub.orders;

import com.courthub.auth.Auth;
import com.courthub.common.Check;
import com.courthub.events.EventHub;
import com.courthub.orders.OrderService.OrderRow;
import com.courthub.orders.OrderViews.Order;
import com.courthub.orders.OrderViews.PublicOrder;
import com.courthub.tenant.TenantRow;
import com.courthub.tenant.TenantService;
import jakarta.servlet.http.HttpServletRequest;
import java.time.OffsetDateTime;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

/** What customers and the pickup-board TV use. No sign-in; orders are tracked with a secret token. */
@RestController
@RequestMapping("/api/public")
public class PublicController {
  private final JdbcClient jdbc;
  private final TenantService tenants;
  private final OrderService orders;
  private final EventHub hub;
  private final com.courthub.notify.Notifier notifier;
  private final com.courthub.billing.BillingService billing;

  private final com.courthub.menu.MenuCategories categories;

  public PublicController(JdbcClient jdbc, TenantService tenants, OrderService orders, EventHub hub,
                          com.courthub.notify.Notifier notifier, com.courthub.billing.BillingService billing, com.courthub.menu.MenuCategories categories) {
    this.categories = categories;
    this.jdbc = jdbc;
    this.tenants = tenants;
    this.orders = orders;
    this.hub = hub;
    this.notifier = notifier;
    this.billing = billing;
  }

  record StallRow(UUID id, String name, String emoji, String cuisine, Boolean isOpen) {}


  @GetMapping("/courts")
  public Map<String, Object> courts(HttpServletRequest req) {
    TenantRow site = Auth.site(req);
    return Map.of("courts", tenants.activeTenants().stream()
        .filter(t -> site == null || site.id().equals(t.id()))
        .map(tenants::publicOut).toList());
  }

  @GetMapping("/courts/{slug}")
  public Map<String, Object> court(@PathVariable String slug, @RequestParam(required = false) String channel, HttpServletRequest req) {
    // Which guest screen asks: the ordering page (online), the self-order kiosk, or a table's QR page.
    String ch = "kiosk".equals(channel) || "table".equals(channel) ? channel : "online";
    TenantRow t = tenants.court(slug, Auth.site(req));
    Map<String, Object> court = new HashMap<>(tenants.publicOut(t));
    court.put("paymentMethods", tenants.paymentMethods(t));
    court.put("notifyChannels", notifier.channelsFor(t));
    court.put("phoneCountryCode", t.phoneCountryCode());
    court.put("whiteLabel", tenants.whiteLabel(t));
    court.put("acceptingOrders", billing.canTakeOrders(t));
    List<StallRow> stalls = jdbc.sql("SELECT id, name, emoji, cuisine, is_open FROM stalls WHERE tenant_id = ? AND NOT archived ORDER BY created_at")
        .param(t.id()).query(StallRow.class).list();
    // Translations are sent only for the languages this business offers.
    List<String> langs = tenants.langs(t);
    List<Map<String, Object>> items = com.courthub.common.Rows.camel(jdbc.sql("""
        SELECT mi.id, mi.stall_id, mi.name, mi.description, mi.price_cents, mi.is_veg, (mi.is_available AND COALESCE(c.is_available, TRUE)) AS is_available, mi.category_id, mi.sort, mi.translations,
               COALESCE(mi.tax_rate_bp, (SELECT tn.tax_rate_bp FROM tenants tn WHERE tn.id = mi.tenant_id)) AS tax_rate_bp, mi.packaging_cents,
               (mi.image IS NOT NULL) AS has_image, mi.image_version
        FROM menu_items mi JOIN stalls s ON s.id = mi.stall_id
        LEFT JOIN menu_categories c ON c.id = mi.category_id AND NOT c.archived
        WHERE mi.tenant_id = ? AND NOT mi.archived AND NOT s.archived ORDER BY c.sort NULLS LAST, mi.sort, mi.code NULLS LAST, mi.name""")
        .param(t.id()).query().listOfRows());
    for (Map<String, Object> i : items) {
      var all = (com.fasterxml.jackson.databind.JsonNode) i.get("translations");
      Map<String, Object> offered = new java.util.LinkedHashMap<>();
      for (String l : langs) if (all != null && all.has(l)) offered.put(l, all.get(l));
      i.put("translations", offered);
      i.put("imageUrl", com.courthub.menu.ItemImages.url(i.get("id"), Boolean.TRUE.equals(i.remove("hasImage")), i.remove("imageVersion")));
    }
    orders.itemOptions().decorate(items);
    var view = categories.view(t, langs, ch, false);
    view.items(items);
    return Map.of("court", court, "stalls", stalls, "items", items, "categories", view.categories(items));
  }

  /** Cash orders go straight to the kitchens. Card/UPI orders return payment details and wait for payment. */
  @PostMapping("/courts/{slug}/orders")
  @ResponseStatus(HttpStatus.CREATED)
  public Map<String, Object> placeOrder(@PathVariable String slug, @RequestBody(required = false) Map<String, Object> body, HttpServletRequest req) {
    TenantRow t = tenants.court(slug, Auth.site(req));
    Order order = orders.placeOrder(t, Check.body(body), tenants.paymentMethods(t));
    OrderRow row = orders.row(order.id()).orElseThrow();
    Map<String, Object> out = new HashMap<>();
    out.put("trackToken", row.trackToken());
    if ("pending".equals(order.paymentStatus())) {
      orders.released(order);
      out.put("order", PublicOrder.of(order));
      return out;
    }
    if ("kiosk".equals(order.source())) {
      // Held for the cashier: nothing to pay online.
      out.put("order", PublicOrder.of(order));
      return out;
    }
    try {
      out.put("payment", orders.startPayment(t, row));
    } catch (com.courthub.common.ApiException e) {
      out.put("paymentError", e.getMessage()); // the order is saved; the customer can retry from "My orders"
    }
    out.put("order", PublicOrder.of(orders.getOrder(order.id()).orElseThrow()));
    return out;
  }

  record ImageRow(byte[] image, String imageType) {}

  /** A menu category's photo; cached like item photos. */
  @GetMapping("/categories/{id}/image")
  public org.springframework.http.ResponseEntity<byte[]> categoryImage(@PathVariable String id) {
    UUID cid = OrderService.parseUuid(id);
    ImageRow img = cid == null ? null : jdbc.sql("SELECT image, image_type FROM menu_categories WHERE id = ? AND image IS NOT NULL")
        .param(cid).query(ImageRow.class).optional().orElse(null);
    if (img == null) return org.springframework.http.ResponseEntity.notFound().build();
    return org.springframework.http.ResponseEntity.ok()
        .contentType(MediaType.parseMediaType(img.imageType()))
        .header("Cache-Control", "public, max-age=31536000, immutable")
        .header("X-Content-Type-Options", "nosniff")
        .body(img.image());
  }

  /** A business's cover photo; the link carries a version, so it is cached like item photos. */
  @GetMapping("/courts/{slug}/cover")
  public org.springframework.http.ResponseEntity<byte[]> cover(@PathVariable String slug) {
    ImageRow img = jdbc.sql("SELECT c.image, c.image_type FROM tenant_covers c JOIN tenants t ON t.id = c.tenant_id WHERE t.slug = ?")
        .param(slug).query(ImageRow.class).optional().orElse(null);
    if (img == null) return org.springframework.http.ResponseEntity.notFound().build();
    return org.springframework.http.ResponseEntity.ok()
        .contentType(MediaType.parseMediaType(img.imageType()))
        .header("Cache-Control", "public, max-age=31536000, immutable")
        .header("X-Content-Type-Options", "nosniff")
        .body(img.image());
  }

  /** An item's photo. The link carries a version number, so it can be cached for a year. */
  @GetMapping("/items/{id}/image")
  public org.springframework.http.ResponseEntity<byte[]> itemImage(@PathVariable String id) {
    UUID iid = OrderService.parseUuid(id);
    ImageRow img = iid == null ? null : jdbc.sql("SELECT image, image_type FROM menu_items WHERE id = ? AND image IS NOT NULL")
        .param(iid).query(ImageRow.class).optional().orElse(null);
    if (img == null) return org.springframework.http.ResponseEntity.notFound().build();
    return org.springframework.http.ResponseEntity.ok()
        .contentType(MediaType.parseMediaType(img.imageType()))
        .header("Cache-Control", "public, max-age=31536000, immutable")
        .header("X-Content-Type-Options", "nosniff")
        .body(img.image());
  }

  @GetMapping("/orders/{id}")
  public Map<String, Object> order(@PathVariable String id, @RequestParam(required = false) String token, HttpServletRequest req) {
    OrderRow o = orders.tracked(id, token, Auth.site(req));
    return Map.of("order", PublicOrder.of(orders.getOrder(o.id()).orElseThrow()));
  }

  @PostMapping("/orders/{id}/pay")
  public Map<String, Object> pay(@PathVariable String id, @RequestBody(required = false) Map<String, Object> body, HttpServletRequest req) {
    OrderRow o = orders.tracked(id, (String) Check.body(body).get("token"), Auth.site(req));
    TenantRow t = tenants.byId(o.tenantId()).orElseThrow();
    return Map.of("payment", orders.startPayment(t, o));
  }

  @PostMapping("/orders/{id}/pay/confirm")
  public Map<String, Object> confirm(@PathVariable String id, @RequestBody(required = false) Map<String, Object> body, HttpServletRequest req) {
    Map<String, Object> b = Check.body(body);
    OrderRow o = orders.tracked(id, (String) b.get("token"), Auth.site(req));
    return Map.of("order", PublicOrder.of(orders.confirmPayment(o, b)));
  }

  @GetMapping("/courts/{slug}/board")
  public Map<String, List<Integer>> board(@PathVariable String slug, HttpServletRequest req) {
    return orders.board(tenants.court(slug, Auth.site(req)).id());
  }

  @GetMapping(path = "/courts/{slug}/events", produces = MediaType.TEXT_EVENT_STREAM_VALUE)
  public SseEmitter events(@PathVariable String slug, HttpServletRequest req) {
    return hub.subscribe("public:" + tenants.court(slug, Auth.site(req)).id());
  }

  static OffsetDateTime now() {
    return OffsetDateTime.now();
  }
}
