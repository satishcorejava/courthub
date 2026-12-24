package com.courthub.orders;

import com.courthub.billing.BillingService;
import com.courthub.common.ApiException;
import com.courthub.common.Check;
import com.courthub.config.AppProperties;
import com.courthub.events.EventHub;
import com.courthub.orders.OrderViews.Event;
import com.courthub.orders.OrderViews.Line;
import com.courthub.orders.OrderViews.Order;
import com.courthub.orders.OrderViews.Ticket;
import com.courthub.orders.OrderViews.TicketStatus;
import com.courthub.notify.Notifier;
import com.courthub.payments.PaymentGateway;
import com.courthub.payments.Payments;
import com.courthub.tenant.TenantRow;
import com.courthub.tenant.TenantService;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Orders: server-side pricing, one ticket per stall, payment states and release to the kitchens.
 * Cash orders go to the kitchens at once ("pending" = pay at the counter). Card/UPI orders start "awaiting"
 * and reach the kitchens only after the payment is confirmed.
 */
@Service
public class OrderService {
  public static final Map<String, String> NEXT_STATUS = Map.of("new", "preparing", "preparing", "ready", "ready", "collected");
  /** Unpaid cash orders one phone number may have at a business at once. */
  static final int MAX_UNPAID_PER_PHONE = 3;
  public static final List<String> RELEASED = List.of("pending", "paid");

  private static final SecureRandom RANDOM = new SecureRandom();

  private final JdbcClient jdbc;
  private final com.courthub.menu.MenuCategories categories;
  private final EventHub hub;
  private final AppProperties props;
  private final Payments payments;
  private final Notifier notifier;
  private final BillingService billing;
  private final TenantService tenants;
  private final com.courthub.tax.TaxService taxes;
  private final com.courthub.menu.ItemOptions options;
  private final org.springframework.beans.factory.ObjectProvider<QrPaidHandler> qrHandlers;

  /** Other UPI QRs the webhook may confirm (table bills). Returns null when the QR is not theirs. */
  public interface QrPaidHandler {
    String qrPaid(TenantRow t, String provider, String qrId, String paymentId, Long amountCents);
  }

  public OrderService(JdbcClient jdbc, EventHub hub, AppProperties props, Payments payments, Notifier notifier,
                      BillingService billing, TenantService tenants,
                      com.courthub.tax.TaxService taxes, com.courthub.menu.ItemOptions options,
                      org.springframework.beans.factory.ObjectProvider<QrPaidHandler> qrHandlers,
                      com.courthub.menu.MenuCategories categories) {
    this.categories = categories;
    this.jdbc = jdbc;
    this.hub = hub;
    this.props = props;
    this.payments = payments;
    this.notifier = notifier;
    this.billing = billing;
    this.tenants = tenants;
    this.taxes = taxes;
    this.options = options;
    this.qrHandlers = qrHandlers;
  }

  public record OrderRow(UUID id, UUID tenantId, Integer number, String customerName, String customerPhone, String notifyChannel,
                  String paymentMethod, String paymentStatus, String paymentProvider, String providerOrderId, String paymentRef,
                  Long subtotalCents, Long taxCents, Long totalCents, String trackToken, OffsetDateTime paidAt, OffsetDateTime createdAt,
                  String source, Long cashTenderedCents, UUID takenBy, UUID tableId, Integer guests, UUID waiterId, Long discountCents,
                  Boolean parcel, Long serviceChargeCents, Long packagingCents, Long roundOffCents, String taxesJson) {}

  record TicketRow(UUID id, UUID stallId, String status, OffsetDateTime updatedAt, String stallName, String stallEmoji,
                   Integer round, Boolean held, OffsetDateTime createdAt) {}

  record LineRow(Long id, String name, Integer qty, Long unitPriceCents, String options) {}

  /** taxRateBp: the item's own rate, or the business's usual one. */
  public record ItemRow(UUID id, UUID stallId, String name, Long priceCents, Boolean isAvailable, Boolean archived,
                 Boolean stallOpen, Boolean stallArchived, String stallName, Integer taxRateBp, Long packagingCents, UUID categoryId) {}

  /** An order's overall status follows its slowest ticket. */
  public static String deriveStatus(List<String> statuses) {
    if (statuses.stream().allMatch("collected"::equals)) return "collected";
    if (statuses.stream().allMatch(s -> s.equals("ready") || s.equals("collected"))) return "ready";
    if (statuses.stream().anyMatch(s -> !s.equals("new"))) return "preparing";
    return "new";
  }

  // ---------------------------------------------------------------- placing an order

  @Transactional
  public Order placeOrder(TenantRow t, Map<String, Object> b, List<String> allowedMethods) {
    if (!billing.canTakeOrders(t)) {
      throw new ApiException(403, t.name() + " is not taking online orders right now. Please order at the counter.", "ORDERING_PAUSED");
    }
    // A self-order kiosk at the business: the customer pays at the counter, and the order is held from the
    // kitchens until the cashier takes the money (so nothing is cooked for an order nobody pays for).
    boolean kiosk = "kiosk".equals(b.get("channel"));
    if (kiosk && !tenants.has(t.id(), "kiosk")) {
      throw new ApiException(402, "This kiosk is not switched on. Please order at the counter.", "FEATURE_LOCKED");
    }
    Object rawName = b.get("customerName");
    String customerName = kiosk && (rawName == null || String.valueOf(rawName).isBlank()) ? "Guest" : Check.str(rawName, "Name", 60);
    String customerPhone = Check.str(b.get("customerPhone"), "Phone", 24, true);
    String method = kiosk ? "cash" : Check.oneOf(b.get("paymentMethod"), "Payment method", List.of("upi", "card", "cash"));
    if (!kiosk && !allowedMethods.contains(method)) {
      throw ApiException.bad("Online payment is not available here yet. Please choose cash at the counter.");
    }
    String notify = String.valueOf(b.getOrDefault("notifyChannel", "none"));
    if (!"none".equals(notify)) {
      if (!notifier.channelsFor(t).contains(notify)) throw ApiException.bad("That kind of alert is not available here");
      if (customerPhone.isBlank()) throw ApiException.bad("Enter your mobile number to get an alert");
      customerPhone = Notifier.normalizePhone(customerPhone, t.phoneCountryCode());
    }
    // Cash orders reach the kitchens unpaid, so one person may not pile them up.
    if (!kiosk && "cash".equals(method) && !customerPhone.isBlank() && jdbc.sql("""
        SELECT COUNT(*) FROM orders WHERE tenant_id = ? AND source = 'online' AND payment_status = 'pending' AND created_at > now() - interval '6 hours'
        AND right(regexp_replace(customer_phone, '\\D', '', 'g'), 10) = right(regexp_replace(?, '\\D', '', 'g'), 10)""")
        .params(t.id(), customerPhone).query(Integer.class).single() >= MAX_UNPAID_PER_PHONE) {
      throw ApiException.conflict("You have " + MAX_UNPAID_PER_PHONE + " unpaid orders. Please pay for them at the counter first, or pay online.", "UNPAID_ORDERS");
    }
    Priced p = price(t, b.get("items"), kiosk ? "kiosk" : "online", false);
    String paymentStatus = kiosk ? "awaiting" : "cash".equals(method) ? "pending" : "awaiting";
    boolean parcel = kiosk && Boolean.TRUE.equals(b.get("parcel"));
    UUID orderId = insert(t, p, customerName, customerPhone, notify, method, paymentStatus, kiosk ? "kiosk" : "online", null, null, "", parcel);
    return getOrder(orderId).orElseThrow();
  }

  /**
   * A sale billed by staff at the counter: paid on the spot (cash, UPI to the business's own account, or card on its own
   * machine), so it goes straight to the kitchens as paid. Works even while online ordering is paused for billing,
   * so a business's till never stops.
   */
  @Transactional
  public Order placeCounterSale(TenantRow t, UUID cashierId, Map<String, Object> b) {
    String customerName = Check.str(b.getOrDefault("customerName", ""), "Name", 60, true);
    if (customerName.isBlank()) customerName = "Counter";
    String method = Check.oneOf(b.get("paymentMethod"), "Payment method", List.of("cash", "upi", "card"));
    String ref = Check.str(b.getOrDefault("paymentRef", ""), "Payment reference", 60, true);
    Priced p = price(t, b.get("items"), "counter", true);
    Long tendered = null;
    if ("cash".equals(method) && b.get("cashTenderedCents") != null && !"".equals(b.get("cashTenderedCents"))) {
      tendered = Check.longInt(b.get("cashTenderedCents"), "Cash received", 0, 100_000_000L);
    }
    boolean parcel = Boolean.TRUE.equals(b.get("parcel"));
    // UPI by a one-time QR: the sale waits (away from the kitchens) until the payment is confirmed; see attachUpiQr.
    boolean qr = "upi".equals(method) && Boolean.TRUE.equals(b.get("upiQr"));
    if (qr && !upiQrAvailable(t)) throw ApiException.conflict("UPI QR payments need Razorpay connected (Settings → Payments)", "UPI_QR_UNAVAILABLE");
    UUID orderId = insert(t, p, customerName, "", "none", method, qr ? "awaiting" : "paid", "counter", tendered, cashierId,
        "cash".equals(method) || qr ? "" : ref, parcel);
    Order o = getOrder(orderId).orElseThrow();
    if (tendered != null && tendered < o.totalCents()) throw ApiException.bad("Cash received is less than the total"); // rolls the sale back
    return o;
  }

  // ---------------------------------------------------------------- counter UPI by one-time QR

  /** Counter UPI QRs that confirm themselves: the business's own Razorpay account (or the simulator in development), in rupees. */
  public boolean upiQrAvailable(TenantRow t) {
    return "INR".equals(t.currency()) && payments.forTenant(t) != null && tenants.has(t.id(), "upi_qr");
  }

  /** How long a counter UPI QR can be paid. */
  public static final int UPI_QR_MINUTES = 15;

  /** Makes the one-time QR for a counter sale that is waiting for UPI. */
  public PaymentGateway.UpiQr attachUpiQr(TenantRow t, Order o) {
    PaymentGateway g = payments.forTenant(t);
    PaymentGateway.UpiQr qr;
    try {
      qr = g == null ? null : g.createUpiQr(o.id(), o.totalCents(), "Order " + o.number() + " " + t.name(),
          java.time.Instant.now().plusSeconds(UPI_QR_MINUTES * 60L).getEpochSecond());
    } catch (IllegalStateException e) {
      throw new ApiException(502, "Could not make the UPI QR: " + e.getMessage(), "PAYMENT_PROVIDER_ERROR");
    }
    if (qr == null) throw ApiException.conflict("UPI QR payments are not available", "UPI_QR_UNAVAILABLE");
    jdbc.sql("UPDATE orders SET payment_provider = ?, provider_order_id = ? WHERE id = ?").params(g.name(), qr.id(), o.id()).update();
    return qr;
  }

  private OrderRow counterUpiRow(TenantRow t, UUID orderId) {
    OrderRow o = row(orderId).filter(r -> r.tenantId().equals(t.id()) && "counter".equals(r.source())).orElse(null);
    if (o == null) throw ApiException.notFound("Order");
    return o;
  }

  /** Asks the payment provider whether the sale's QR has been paid (the webhook may not have arrived); marks it paid if so. */
  public Order checkCounterUpi(TenantRow t, UUID orderId) {
    OrderRow o = counterUpiRow(t, orderId);
    if (List.of("awaiting", "expired").contains(o.paymentStatus()) && !o.providerOrderId().isBlank()) {
      PaymentGateway g = payments.gatewayFor(t, o.paymentProvider());
      if (g != null) {
        try {
          String paymentId = g.upiQrPayment(o.providerOrderId(), o.totalCents());
          if (paymentId != null) markPaid(o.id(), paymentId);
        } catch (IllegalStateException e) {
          // provider unreachable: try again on the next check
        }
      }
    }
    return getOrder(orderId).orElseThrow();
  }

  /** The customer did not pay by QR: the QR is closed and the sale is dropped (unless the payment arrived meanwhile). */
  public Order cancelCounterUpi(TenantRow t, UUID orderId) {
    if ("paid".equals(checkCounterUpi(t, orderId).paymentStatus())) return getOrder(orderId).orElseThrow();
    OrderRow r = counterUpiRow(t, orderId);
    PaymentGateway g = r.providerOrderId().isBlank() ? null : payments.gatewayFor(t, r.paymentProvider());
    if (g != null) g.closeUpiQr(r.providerOrderId());
    checkCounterUpi(t, orderId); // paid just before the QR closed?
    jdbc.sql("UPDATE orders SET payment_status = 'expired' WHERE id = ? AND payment_status = 'awaiting'").param(orderId).update();
    return getOrder(orderId).orElseThrow();
  }

  /**
   * An order waiting to be paid at the counter — a phone order marked "pay at counter", or a kiosk order (held until
   * now, even if it timed out) — the customer has paid now, by cash, UPI or card. A kiosk order goes to the kitchens.
   */
  @Transactional
  public Order takePayment(TenantRow t, UUID orderId, UUID cashierId, String method, String ref) {
    boolean held = jdbc.sql("SELECT payment_status <> 'pending' FROM orders WHERE id = ? AND tenant_id = ?").params(orderId, t.id())
        .query(Boolean.class).optional().orElse(false);
    int changed = jdbc.sql("""
        UPDATE orders SET payment_status = 'paid', paid_at = now(), payment_method = ?, payment_ref = ?, taken_by = ?,
          payment_provider = 'counter' -- handed back by staff if refunded, never through a gateway with a typed reference
        WHERE id = ? AND tenant_id = ? AND (payment_status = 'pending' OR (source IN ('kiosk', 'counter') AND payment_status IN ('awaiting', 'expired')))""")
        .params(method, "cash".equals(method) ? "" : ref, cashierId, orderId, t.id()).update();
    if (changed == 0) throw ApiException.conflict("Only orders waiting to be paid at the counter can be marked paid", "BAD_TRANSITION");
    Order o = getOrder(orderId).orElseThrow();
    if (held) released(o); // a kiosk order reaches the kitchens only now
    else publish(o);
    return o;
  }

  /** Sizes and add-ons, for menus. */
  public com.courthub.menu.ItemOptions itemOptions() {
    return options;
  }

  /** One priced line: unitPriceCents includes the chosen options; options reads like "Large · Extra cheese". */
  public record PricedLine(ItemRow item, int qty, long unitPriceCents, String options) {}

  public record Priced(List<PricedLine> lines) {}

  /**
   * Prices a cart from the database (never from prices sent by the browser). Each line is {itemId, qty, options: [choice ids]};
   * the same item with the same options is merged into one line.
   */
  /**
   * Prices a cart sent from one channel (online, kiosk, table, counter). Items of a category not offered on that
   * channel are refused; outside a category's hours only staff may still sell its items.
   */
  public Priced price(TenantRow t, Object rawItems, String channel, boolean staff) {
    if (!(rawItems instanceof List<?> raw) || raw.isEmpty()) throw ApiException.bad("Your cart is empty");
    if (raw.size() > 50) throw ApiException.bad("Too many different items in one order");

    record Want(UUID itemId, Object options, int qty) {}
    Map<String, Want> merged = new LinkedHashMap<>();
    Map<String, com.courthub.menu.ItemOptions.Picked> pickedBy = new LinkedHashMap<>();
    Map<UUID, ItemRow> rows = new LinkedHashMap<>();
    for (Object o : raw) {
      if (!(o instanceof Map<?, ?> line)) throw ApiException.bad("Invalid item");
      UUID id = parseUuid(Check.str(line.get("itemId"), "Item", 64));
      int qty = Check.integer(line.get("qty"), "Quantity", 1, 20);
      if (id == null) throw unavailable("An item in your cart is no longer on the menu");
      ItemRow item = rows.computeIfAbsent(id, k -> jdbc.sql("""
          SELECT mi.id, mi.stall_id, mi.name, mi.price_cents, (mi.is_available AND COALESCE(c.is_available, TRUE)) AS is_available, mi.archived,
                 s.is_open AS stall_open, s.archived AS stall_archived, s.name AS stall_name,
                 COALESCE(mi.tax_rate_bp, tn.tax_rate_bp) AS tax_rate_bp, mi.packaging_cents, mi.category_id
          FROM menu_items mi JOIN stalls s ON s.id = mi.stall_id JOIN tenants tn ON tn.id = mi.tenant_id
          LEFT JOIN menu_categories c ON c.id = mi.category_id AND NOT c.archived -- a whole section can be sold out
          WHERE mi.id = ? AND mi.tenant_id = ?""").params(k, t.id()).query(ItemRow.class).optional().orElse(null));
      if (item == null || item.archived() || item.stallArchived()) throw unavailable("An item in your cart is no longer on the menu");
      if (!item.stallOpen()) throw unavailable(item.stallName() + " is closed right now");
      if (!item.isAvailable()) throw unavailable(item.name() + " is sold out");
      String refused = categories.refusal(t, item.categoryId(), item.name(), channel, staff);
      if (refused != null) throw unavailable(refused);
      var picked = options.pick(id, item.name(), line.get("options"));
      String key = id + "|" + picked.key();
      pickedBy.put(key, picked);
      Want prev = merged.get(key);
      merged.put(key, new Want(id, null, (prev == null ? 0 : prev.qty()) + qty));
    }
    List<PricedLine> lines = new ArrayList<>();
    for (var e : merged.entrySet()) {
      ItemRow item = rows.get(e.getValue().itemId());
      if (e.getValue().qty() > 50) throw ApiException.bad("Quantity for " + item.name() + " is too high");
      var picked = pickedBy.get(e.getKey());
      lines.add(new PricedLine(item, e.getValue().qty(), item.priceCents() + picked.extraCents(), picked.label()));
    }
    return new Priced(lines);
  }

  private UUID insert(TenantRow t, Priced p, String customerName, String customerPhone, String notify, String method, String paymentStatus,
                      String source, Long tendered, UUID takenBy, String paymentRef, boolean parcel) {
    boolean paid = "paid".equals(paymentStatus);
    UUID orderId = UUID.randomUUID();
    // Lock the business row so two simultaneous orders never get the same number.
    jdbc.sql("SELECT id FROM tenants WHERE id = ? FOR UPDATE").param(t.id()).query().singleRow();
    int number = jdbc.sql("SELECT COALESCE(MAX(number), 100) + 1 FROM orders WHERE tenant_id = ?").param(t.id()).query(Integer.class).single();
    jdbc.sql("""
        INSERT INTO orders (id, tenant_id, number, customer_name, customer_phone, notify_channel, payment_method, payment_status,
                            subtotal_cents, tax_cents, total_cents, track_token, source, cash_tendered_cents, taken_by, payment_ref,
                            payment_provider, paid_at, parcel)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, ?, ?, ?, ?, ?, ?, CASE WHEN ? THEN now() END, ?)""")
        .params(orderId, t.id(), number, customerName, customerPhone, notify, method, paymentStatus, randomToken(),
            source, tendered, takenBy, paymentRef, "counter".equals(source) ? "counter" : "", paid, parcel)
        .update();

    Map<UUID, UUID> ticketByStall = new LinkedHashMap<>();
    for (PricedLine line : p.lines()) {
      ItemRow item = line.item();
      UUID ticketId = ticketByStall.computeIfAbsent(item.stallId(), stall -> {
        UUID id = UUID.randomUUID();
        jdbc.sql("INSERT INTO order_tickets (id, order_id, tenant_id, stall_id, status) VALUES (?, ?, ?, ?, 'new')")
            .params(id, orderId, t.id(), stall).update();
        return id;
      });
      insertLine(ticketId, line);
    }
    taxes.recompute(t.id(), orderId);
    return orderId;
  }

  /** One line of a ticket, with the price, tax rate and packaging it was sold at. */
  public void insertLine(UUID ticketId, PricedLine l) {
    ItemRow item = l.item();
    jdbc.sql("""
        INSERT INTO order_lines (ticket_id, menu_item_id, name, unit_price_cents, qty, tax_rate_bp, packaging_cents, options)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)""")
        .params(ticketId, item.id(), item.name(), l.unitPriceCents(), l.qty(), item.taxRateBp(), item.packagingCents(), l.options()).update();
  }

  // ---------------------------------------------------------------- reading orders

  public Optional<Order> getOrder(UUID orderId) {
    OrderRow o = row(orderId).orElse(null);
    if (o == null) return Optional.empty();
    List<TicketRow> tickets = jdbc.sql("""
        SELECT t.id, t.stall_id, t.status, t.updated_at, s.name AS stall_name, s.emoji AS stall_emoji, t.round, t.held, t.created_at
        FROM order_tickets t JOIN stalls s ON s.id = t.stall_id WHERE t.order_id = ? ORDER BY t.round, s.name""")
        .param(orderId).query(TicketRow.class).list();
    List<Ticket> views = tickets.stream().map(tk -> new Ticket(tk.id(), tk.stallId(), tk.stallName(), tk.stallEmoji(), tk.status(),
        tk.updatedAt(), lines(tk.id()), tk.round(), tk.held(), tk.createdAt())).toList();
    String status = switch (o.paymentStatus()) {
      case "awaiting" -> "awaiting_payment";
      case "expired" -> "expired";
      default -> deriveStatus(views.stream().map(Ticket::status).toList());
    };
    return Optional.of(new Order(o.id(), o.tenantId(), o.number(), o.customerName(), o.customerPhone(), o.notifyChannel(),
        o.paymentMethod(), o.paymentStatus(), o.paymentProvider(), o.paymentRef(), o.providerOrderId(), o.subtotalCents(),
        o.taxCents(), o.totalCents(), o.createdAt(), o.paidAt(), status, views, o.source(), o.cashTenderedCents(),
        userName(o.takenBy()), o.tableId(),
        o.tableId() == null ? null : jdbc.sql("SELECT label FROM dining_tables WHERE id = ?").param(o.tableId()).query(String.class).optional().orElse(null),
        o.guests(), o.discountCents() == null ? 0 : o.discountCents(), userName(o.waiterId()),
        Boolean.TRUE.equals(o.parcel()), nz(o.serviceChargeCents()), nz(o.packagingCents()), nz(o.roundOffCents()), taxesOf(o.taxesJson())));
  }

  private static final com.fasterxml.jackson.databind.ObjectMapper JSON = new com.fasterxml.jackson.databind.ObjectMapper();

  private static long nz(Long v) {
    return v == null ? 0 : v;
  }

  private static com.fasterxml.jackson.databind.JsonNode taxesOf(String raw) {
    if (raw == null || raw.isBlank()) return null;
    try {
      return JSON.readTree(raw);
    } catch (Exception e) {
      return null;
    }
  }

  private String userName(UUID id) {
    return id == null ? null : jdbc.sql("SELECT name FROM users WHERE id = ?").param(id).query(String.class).optional().orElse(null);
  }

  public Optional<OrderRow> row(UUID orderId) {
    return jdbc.sql("SELECT *, taxes::text AS taxes_json FROM orders WHERE id = ?").param(orderId).query(OrderRow.class).optional();
  }

  public List<Line> lines(UUID ticketId) {
    return jdbc.sql("SELECT id, name, qty, unit_price_cents, options FROM order_lines WHERE ticket_id = ? ORDER BY id")
        .param(ticketId).query(LineRow.class).list().stream()
        .map(l -> new Line(l.name(), l.qty(), l.unitPriceCents(), l.id(), l.options() == null || l.options().isEmpty() ? null : l.options())).toList();
  }

  /** An order looked up by a customer: needs the secret tracking token from when it was placed. */
  public OrderRow tracked(String id, String token, TenantRow site) {
    UUID orderId = parseUuid(id);
    OrderRow o = orderId == null ? null : row(orderId).orElse(null);
    byte[] given = String.valueOf(token == null ? "" : token).getBytes(StandardCharsets.UTF_8);
    byte[] expected = (o == null ? "" : o.trackToken()).getBytes(StandardCharsets.UTF_8);
    if (o == null || !MessageDigest.isEqual(given, expected) || (site != null && !site.id().equals(o.tenantId()))) {
      throw ApiException.notFound("Order");
    }
    return o;
  }

  public Map<String, List<Integer>> board(UUID tenantId) {
    record BoardRow(Integer number, String statuses) {}
    List<BoardRow> rows = jdbc.sql("""
        SELECT o.number, string_agg(t.status, ',') AS statuses
        FROM orders o JOIN order_tickets t ON t.order_id = o.id
        WHERE o.tenant_id = ? AND o.created_at >= now() - interval '24 hours' AND o.payment_status IN ('pending','paid')
          AND o.source <> 'table' AND NOT t.held
        GROUP BY o.id, o.number ORDER BY o.number""").param(tenantId).query(BoardRow.class).list();
    List<Integer> preparing = new ArrayList<>(), ready = new ArrayList<>();
    for (BoardRow r : rows) {
      String s = deriveStatus(List.of(r.statuses().split(",")));
      if (s.equals("ready")) ready.add(r.number());
      else if (!s.equals("collected")) preparing.add(r.number());
    }
    return Map.of("preparing", preparing, "ready", ready);
  }

  // ---------------------------------------------------------------- payments

  /** Creates (or reuses) the provider order for the exact total and returns what the browser needs for checkout. */
  @Transactional
  public Map<String, Object> startPayment(TenantRow t, OrderRow o) {
    if (!List.of("awaiting", "expired").contains(o.paymentStatus())) throw ApiException.conflict("This order does not need payment", "NOT_AWAITING");
    PaymentGateway g = payments.forTenant(t);
    if (g == null) throw ApiException.conflict("Online payment is not available here. Please pay cash at the counter.", "PAYMENT_UNAVAILABLE");
    String description = "Order #" + o.number() + " at " + t.name();
    String providerOrderId = o.providerOrderId();
    if (!g.name().equals(o.paymentProvider()) || providerOrderId.isBlank()) {
      try {
        providerOrderId = g.createOrder(o.id(), o.totalCents(), t.currency(), Map.of("order", String.valueOf(o.number()), "tenant", t.slug()));
      } catch (IllegalStateException e) {
        throw new ApiException(502, "Could not start the payment: " + e.getMessage(), "PAYMENT_PROVIDER_ERROR");
      }
    }
    jdbc.sql("UPDATE orders SET payment_provider = ?, provider_order_id = ?, payment_status = 'awaiting' WHERE id = ? AND payment_status IN ('awaiting','expired')")
        .params(g.name(), providerOrderId, o.id()).update();
    Map<String, Object> out = new LinkedHashMap<>(g.clientParams(providerOrderId, o.totalCents(), t.currency(), description));
    out.put("name", t.name());
    out.put("prefill", Map.of("name", o.customerName(), "contact", o.customerPhone()));
    if (t.brandColor() != null && !t.brandColor().isBlank()) out.put("color", t.brandColor());
    return out;
  }

  /** The browser hands back the gateway's proof of payment; we check it before the kitchens see the order. */
  @Transactional
  public Order confirmPayment(OrderRow o, Map<String, Object> payload) {
    if ("paid".equals(o.paymentStatus())) return getOrder(o.id()).orElseThrow();
    if (!List.of("awaiting", "expired").contains(o.paymentStatus())) throw ApiException.conflict("This order does not need payment", "NOT_AWAITING");
    TenantRow t = tenants.byId(o.tenantId()).orElseThrow();
    PaymentGateway g = o.providerOrderId().isBlank() ? null : payments.gatewayFor(t, o.paymentProvider());
    if (g == null) throw ApiException.conflict("Payment has not been started for this order", "NOT_STARTED");
    String paymentId = g.verify(o.providerOrderId(), payload);
    if (paymentId == null) throw new ApiException(402, "The payment was not completed. You can try again.", "PAYMENT_FAILED");
    markPaid(o.id(), paymentId);
    return getOrder(o.id()).orElseThrow();
  }

  /** Razorpay webhook for one business: confirms payments even when the customer closed the page. */
  public String webhook(UUID tenantId, byte[] raw, String signature) {
    TenantRow t = tenants.byId(tenantId).orElseThrow(() -> ApiException.notFound("Business"));
    PaymentGateway g = payments.gatewayFor(t, "razorpay");
    if (g == null) throw new ApiException(400, "Razorpay is not connected for this business", "WEBHOOK_NOT_CONFIGURED");
    PaymentGateway.WebhookEvent ev = g.parseWebhook(raw, signature);
    if (!"paid".equals(ev.type())) return "ignored";
    OrderRow o = jdbc.sql("SELECT *, taxes::text AS taxes_json FROM orders WHERE tenant_id = ? AND payment_provider = 'razorpay' AND provider_order_id = ?")
        .params(t.id(), ev.providerOrderId()).query(OrderRow.class).optional().orElse(null);
    if (o == null) {
      for (QrPaidHandler h : qrHandlers) {
        String r = h.qrPaid(t, "razorpay", ev.providerOrderId(), ev.paymentId(), ev.amountCents());
        if (r != null) return r;
      }
      return "unknown_order";
    }
    if (ev.amountCents() != null && ev.amountCents() != o.totalCents().longValue()) return "amount_mismatch";
    return markPaid(o.id(), ev.paymentId()) ? "paid" : "already_paid";
  }

  /** Marks an order paid and sends it to the kitchens, exactly once. Late payments for expired orders still count. */
  public boolean markPaid(UUID orderId, String paymentId) {
    int changed = jdbc.sql("UPDATE orders SET payment_status = 'paid', payment_ref = ?, paid_at = now() WHERE id = ? AND payment_status IN ('awaiting','expired')")
        .params(paymentId, orderId).update();
    if (changed > 0) released(getOrder(orderId).orElseThrow());
    return changed > 0;
  }

  /** An order has reached the kitchens (cash at once, card/UPI once paid): live update and "order received" alert. */
  public void released(Order o) {
    publish(o);
    TenantRow t = tenants.byId(o.tenantId()).orElseThrow();
    if (Boolean.TRUE.equals(t.notifyOnPlaced())) notifier.enqueue("placed", t, o);
  }

  /** After a kitchen moves a ticket: live update, and a "ready" alert once every stall has finished. */
  public void ticketChanged(Order o) {
    publish(o);
    if ("ready".equals(o.status())) notifier.enqueue("ready", tenants.byId(o.tenantId()).orElseThrow(), o);
  }

  /** Full refund through the gateway the customer paid with (cash refunds are just recorded). */
  @Transactional
  public String refund(TenantRow t, OrderRow o) {
    String ref = "";
    // Online card/UPI payments go back through the gateway; cash and counter payments are handed back by staff.
    if (!o.paymentProvider().isBlank() && !"counter".equals(o.paymentProvider()) && !"cash".equals(o.paymentMethod())) {
      PaymentGateway g = payments.gatewayFor(t, o.paymentProvider());
      if (g == null) throw ApiException.conflict("The payment account used for this order is no longer connected", "PAYMENT_UNAVAILABLE");
      try {
        ref = g.refund(o.paymentRef(), o.totalCents());
      } catch (IllegalStateException e) {
        throw new ApiException(502, "Refund failed: " + e.getMessage(), "PAYMENT_PROVIDER_ERROR");
      }
    }
    int changed = jdbc.sql("UPDATE orders SET payment_status = 'refunded', refund_ref = ?, refunded_at = now() WHERE id = ? AND payment_status = 'paid'").params(ref, o.id()).update();
    if (changed == 0) throw ApiException.conflict("Only paid orders can be refunded", "BAD_TRANSITION");
    return ref;
  }

  /** Card/UPI orders whose payment never completed stop counting as waiting. */
  @Scheduled(fixedRate = 60_000, initialDelay = 30_000)
  public void expireStale() {
    jdbc.sql("UPDATE orders SET payment_status = 'expired' WHERE payment_status = 'awaiting' AND created_at < now() - make_interval(mins => ?)")
        .param(props.awaitingPaymentMinutes()).update();
  }

  // ---------------------------------------------------------------- live updates

  public void publish(Order o) {
    Event e = new Event(o.id(), o.number(), o.status(), o.tickets().stream().map(t -> new TicketStatus(t.stallId(), t.status())).toList());
    hub.publish("public:" + o.tenantId(), "order", e);
    hub.publish("staff:" + o.tenantId(), "order", e);
  }

  public void menuChanged(UUID tenantId) {
    hub.publish("public:" + tenantId, "menu", Map.of());
  }

  // ---------------------------------------------------------------- helpers

  static ApiException unavailable(String message) {
    return new ApiException(409, message, "ITEM_UNAVAILABLE");
  }

  public static UUID parseUuid(String s) {
    try {
      return s == null ? null : UUID.fromString(s);
    } catch (IllegalArgumentException e) {
      return null;
    }
  }

  static String randomToken() {
    byte[] b = new byte[16];
    RANDOM.nextBytes(b);
    return HexFormat.of().formatHex(b);
  }
}
