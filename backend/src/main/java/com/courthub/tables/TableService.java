package com.courthub.tables;

import com.courthub.common.ApiException;
import com.courthub.common.Check;
import com.courthub.orders.OrderService;
import com.courthub.orders.OrderService.ItemRow;
import com.courthub.orders.OrderService.Priced;
import com.courthub.orders.OrderViews.Order;
import com.courthub.tenant.TenantRow;
import java.security.SecureRandom;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Table service. A seating is one order (source 'table') that stays 'pending' while the table is open: the kitchens
 * see each round as it is sent, the bill grows round by round, and settling it (in one or several payments) frees the
 * table. Guests can add rounds from the table's QR code; those wait for a staff OK when the business asks for that.
 */
@Service
public class TableService {
  private static final SecureRandom RANDOM = new SecureRandom();

  private final JdbcClient jdbc;
  private final OrderService orders;
  private final com.courthub.tax.TaxService taxes;

  public TableService(JdbcClient jdbc, OrderService orders, com.courthub.tax.TaxService taxes) {
    this.taxes = taxes;
    this.jdbc = jdbc;
    this.orders = orders;
  }

  public record TableRow(UUID id, UUID tenantId, String area, String label, Integer seats, String qrToken, String callKind,
                         java.time.OffsetDateTime callAt, Integer sort, Boolean archived) {}

  record Seating(UUID id, UUID tenantId, UUID tableId, String paymentStatus, String source, Long discountCents, Integer guests) {}

  public record Settings(boolean tableService, boolean qrConfirm) {}

  public Settings settings(UUID tenantId) {
    return jdbc.sql("""
        SELECT COALESCE(table_service, business_type = 'restaurant') AND has_feature(id, 'table_service') AS table_service, table_qr_confirm AS qr_confirm
        FROM tenants WHERE id = ?""").param(tenantId)
        .query(Settings.class).single();
  }

  public static String newQrToken() {
    byte[] b = new byte[12];
    RANDOM.nextBytes(b);
    return HexFormat.of().formatHex(b);
  }

  // ---------------------------------------------------------------- lookups

  public TableRow table(UUID tenantId, String id) {
    UUID tid = OrderService.parseUuid(id);
    TableRow t = tid == null ? null : jdbc.sql("SELECT * FROM dining_tables WHERE id = ? AND tenant_id = ? AND NOT archived")
        .params(tid, tenantId).query(TableRow.class).optional().orElse(null);
    if (t == null) throw ApiException.notFound("Table");
    return t;
  }

  public TableRow tableByQr(String token) {
    if (token == null || !token.matches("^[0-9a-f]{24}$")) throw ApiException.notFound("Table");
    return jdbc.sql("SELECT * FROM dining_tables WHERE qr_token = ? AND NOT archived").param(token).query(TableRow.class)
        .optional().orElseThrow(() -> ApiException.notFound("Table"));
  }

  /** The open seating at a table, if any. */
  public UUID openSeating(UUID tableId) {
    return jdbc.sql("SELECT id FROM orders WHERE table_id = ? AND source = 'table' AND payment_status = 'pending'")
        .param(tableId).query(UUID.class).optional().orElse(null);
  }

  /** An open seating of this business; anything else (settled, another business, not a table) is not found or a conflict. */
  Seating seating(UUID tenantId, String id) {
    UUID oid = OrderService.parseUuid(id);
    Seating s = oid == null ? null : jdbc.sql("""
        SELECT id, tenant_id, table_id, payment_status, source, discount_cents, guests FROM orders WHERE id = ? AND tenant_id = ?""")
        .params(oid, tenantId).query(Seating.class).optional().orElse(null);
    if (s == null || !"table".equals(s.source())) throw ApiException.notFound("Table bill");
    if (!"pending".equals(s.paymentStatus())) throw ApiException.conflict("This table bill is already settled", "SETTLED");
    return s;
  }

  // ---------------------------------------------------------------- opening a table and adding rounds

  /** Seats guests at a free table: an empty bill, no kitchen tickets yet. */
  @Transactional
  public UUID seat(TenantRow t, TableRow table, Integer guests, UUID waiterId) {
    // Lock the business row so two simultaneous orders never get the same number.
    jdbc.sql("SELECT id FROM tenants WHERE id = ? FOR UPDATE").param(t.id()).query().singleRow();
    if (openSeating(table.id()) != null) throw ApiException.conflict(table.label() + " is already occupied", "TABLE_OCCUPIED");
    int number = jdbc.sql("SELECT COALESCE(MAX(number), 100) + 1 FROM orders WHERE tenant_id = ?").param(t.id()).query(Integer.class).single();
    UUID id = UUID.randomUUID();
    jdbc.sql("""
        INSERT INTO orders (id, tenant_id, number, customer_name, payment_method, payment_status, subtotal_cents, tax_cents, total_cents,
                            track_token, source, table_id, guests, waiter_id)
        VALUES (?, ?, ?, ?, 'cash', 'pending', 0, 0, 0, ?, 'table', ?, ?, ?)""")
        .params(id, t.id(), number, "Table " + table.label(), newQrToken(), table.id(), guests, waiterId).update();
    return id;
  }

  /**
   * Holds this bill until the change is saved. Without it, a round added at the same moment as the payment could land
   * on a bill that has just been settled and never be charged.
   */
  private void lock(UUID orderId) {
    String status = jdbc.sql("SELECT payment_status FROM orders WHERE id = ? FOR UPDATE").param(orderId).query(String.class).optional().orElse("");
    if (!"pending".equals(status)) throw ApiException.conflict("This table bill was just settled. Please refresh.", "SETTLED");
  }

  private UUID seatOrJoin(TenantRow t, TableRow table, UUID waiterId) {
    jdbc.sql("SELECT id FROM tenants WHERE id = ? FOR UPDATE").param(t.id()).query().singleRow();
    UUID open = openSeating(table.id()); // opened by someone else while we waited for the lock
    return open != null ? open : seat(t, table, null, waiterId);
  }

  /**
   * Adds a round to the table's bill (opening the table first if it is free). Staff rounds go to the kitchens at once;
   * held rounds (a guest's QR order) wait for a staff OK and are not on the bill until then.
   */
  @Transactional
  public Order addRound(TenantRow t, TableRow table, Object rawItems, boolean held, UUID waiterId) {
    Priced p = orders.price(t, rawItems, "table", !held); // a guest's QR round follows the category hours; staff may override
    UUID orderId = openSeating(table.id());
    if (orderId == null) {
      // seat() locks the business row and checks again, so two first rounds at once cannot open the table twice.
      orderId = seatOrJoin(t, table, waiterId);
    } else if (waiterId != null) {
      jdbc.sql("UPDATE orders SET waiter_id = COALESCE(waiter_id, ?) WHERE id = ?").params(waiterId, orderId).update();
    }
    lock(orderId);
    int round = jdbc.sql("SELECT COALESCE(MAX(round), 0) + 1 FROM order_tickets WHERE order_id = ?").param(orderId).query(Integer.class).single();
    Map<UUID, UUID> ticketByStall = new LinkedHashMap<>();
    for (OrderService.PricedLine line : p.lines()) {
      ItemRow item = line.item();
      final UUID oid = orderId;
      UUID ticketId = ticketByStall.computeIfAbsent(item.stallId(), stall -> {
        UUID id = UUID.randomUUID();
        jdbc.sql("INSERT INTO order_tickets (id, order_id, tenant_id, stall_id, status, round, held) VALUES (?, ?, ?, ?, 'new', ?, ?)")
            .params(id, oid, t.id(), stall, round, held).update();
        return id;
      });
      orders.insertLine(ticketId, line);
    }
    recalc(t, orderId);
    Order o = orders.getOrder(orderId).orElseThrow();
    if (!held) orders.publish(o); // the kitchens refresh
    return o;
  }

  /** A guest's QR round: staff accept it (it goes to the kitchens and onto the bill) or turn it down (it is removed). */
  @Transactional
  public Order decideHeld(TenantRow t, Seating s, int round, boolean accept) {
    lock(s.id());
    List<UUID> tickets = jdbc.sql("SELECT id FROM order_tickets WHERE order_id = ? AND round = ? AND held").params(s.id(), round)
        .query(UUID.class).list();
    if (tickets.isEmpty()) throw ApiException.conflict("That guest order was already handled", "ALREADY_DONE");
    if (accept) {
      jdbc.sql("UPDATE order_tickets SET held = FALSE, created_at = now(), updated_at = now() WHERE order_id = ? AND round = ? AND held")
          .params(s.id(), round).update();
    } else {
      for (UUID tk : tickets) deleteTicket(tk);
    }
    recalc(t, s.id());
    Order o = orders.getOrder(s.id()).orElseThrow();
    if (accept) orders.publish(o);
    return o;
  }

  private void deleteTicket(UUID ticketId) {
    jdbc.sql("DELETE FROM order_lines WHERE ticket_id = ?").param(ticketId).update();
    jdbc.sql("DELETE FROM order_tickets WHERE id = ?").param(ticketId).update();
  }

  // ---------------------------------------------------------------- changing the bill

  /** Removes a line from a table bill: anyone while the kitchen has not started it; once started, only a manager. */
  @Transactional
  public Order voidLine(TenantRow t, long lineId, boolean manager) {
    record LineOwner(UUID ticketId, UUID orderId, String status, Boolean held) {}
    LineOwner l = jdbc.sql("""
        SELECT ol.ticket_id, tk.order_id, tk.status, tk.held FROM order_lines ol JOIN order_tickets tk ON tk.id = ol.ticket_id
        WHERE ol.id = ? AND tk.tenant_id = ?""").params(lineId, t.id()).query(LineOwner.class).optional()
        .orElseThrow(() -> ApiException.notFound("Item"));
    lock(l.orderId());
    Seating s = seating(t.id(), l.orderId().toString());
    if (!"new".equals(l.status()) && !manager) {
      throw new ApiException(403, "The kitchen has already started this. Ask a manager to remove it.", "NEEDS_MANAGER");
    }
    jdbc.sql("DELETE FROM order_lines WHERE id = ?").param(lineId).update();
    if (jdbc.sql("SELECT COUNT(*) FROM order_lines WHERE ticket_id = ?").param(l.ticketId()).query(Integer.class).single() == 0) {
      deleteTicket(l.ticketId());
    }
    recalc(t, s.id());
    Order o = orders.getOrder(s.id()).orElseThrow();
    orders.publish(o);
    return o;
  }

  /** The waiter brought the food: the ticket is done (shown as "served"). */
  @Transactional
  public Order served(TenantRow t, String ticketId) {
    UUID id = OrderService.parseUuid(ticketId);
    UUID orderId = id == null ? null : jdbc.sql("SELECT order_id FROM order_tickets WHERE id = ? AND tenant_id = ? AND NOT held")
        .params(id, t.id()).query(UUID.class).optional().orElse(null);
    if (orderId == null) throw ApiException.notFound("Kitchen ticket");
    seating(t.id(), orderId.toString());
    jdbc.sql("UPDATE order_tickets SET status = 'collected', updated_at = now() WHERE id = ? AND status <> 'collected'").param(id).update();
    Order o = orders.getOrder(orderId).orElseThrow();
    orders.publish(o);
    return o;
  }

  public void setGuests(Seating s, Object raw) {
    Integer guests = raw == null ? null : Check.integer(raw, "Guests", 1, 99);
    jdbc.sql("UPDATE orders SET guests = ? WHERE id = ?").params(guests, s.id()).update();
  }

  @Transactional
  public void setDiscount(TenantRow t, Seating s, Object raw) {
    lock(s.id());
    long d = Check.longInt(raw, "Discount", 0, 100_000_000L);
    long subtotal = subtotal(s.id());
    if (d > subtotal) throw ApiException.bad("The discount cannot be more than the food on the bill");
    jdbc.sql("UPDATE orders SET discount_cents = ? WHERE id = ?").params(d, s.id()).update();
    recalc(t, s.id());
  }

  /** Moves the guests (and their bill) to another, free table. */
  public void move(UUID tenantId, Seating s, String tableId) {
    TableRow to = table(tenantId, tableId);
    if (to.id().equals(s.tableId())) return;
    if (openSeating(to.id()) != null) throw ApiException.conflict(to.label() + " is occupied. Merge the tables instead.", "TABLE_OCCUPIED");
    try {
      jdbc.sql("UPDATE orders SET table_id = ?, customer_name = ? WHERE id = ?").params(to.id(), "Table " + to.label(), s.id()).update();
    } catch (DuplicateKeyException e) {
      throw ApiException.conflict(to.label() + " was just occupied", "TABLE_OCCUPIED");
    }
    jdbc.sql("UPDATE dining_tables SET call_kind = NULL, call_at = NULL WHERE id = ?").param(s.tableId()).update();
  }

  /** Joins this table's bill onto another open table's bill; this table becomes free. */
  @Transactional
  public Order merge(TenantRow t, Seating from, String intoId) {
    Seating into = seating(t.id(), intoId);
    if (into.id().equals(from.id())) throw ApiException.bad("Choose another table to merge with");
    boolean first = into.id().compareTo(from.id()) < 0; // always in the same order, so two merges cannot wait for each other
    lock(first ? into.id() : from.id());
    lock(first ? from.id() : into.id());
    if (jdbc.sql("SELECT COUNT(*) FROM table_upi_qrs WHERE order_id IN (?, ?) AND status = 'awaiting'").params(from.id(), into.id())
        .query(Integer.class).single() > 0) {
      throw ApiException.conflict("A UPI QR is waiting to be paid on one of these bills. Wait for it, or cancel it first.", "UPI_QR_WAITING");
    }
    int offset = jdbc.sql("SELECT COALESCE(MAX(round), 0) FROM order_tickets WHERE order_id = ?").param(into.id()).query(Integer.class).single();
    jdbc.sql("UPDATE order_tickets SET order_id = ?, round = round + ? WHERE order_id = ?").params(into.id(), offset, from.id()).update();
    Integer guests = from.guests() == null && into.guests() == null ? null
        : (from.guests() == null ? 0 : from.guests()) + (into.guests() == null ? 0 : into.guests());
    jdbc.sql("UPDATE orders SET guests = ?::int, discount_cents = discount_cents + ? WHERE id = ?")
        .params(guests, from.discountCents() == null ? 0 : from.discountCents(), into.id()).update();
    jdbc.sql("UPDATE reservations SET order_id = ? WHERE order_id = ?").params(into.id(), from.id()).update();
    // UPI received by QR stays with the bill.
    jdbc.sql("UPDATE table_upi_qrs SET order_id = ? WHERE order_id = ?").params(into.id(), from.id()).update();
    jdbc.sql("DELETE FROM orders WHERE id = ?").param(from.id()).update();
    jdbc.sql("UPDATE dining_tables SET call_kind = NULL, call_at = NULL WHERE id = ?").param(from.tableId()).update();
    recalc(t, into.id());
    Order o = orders.getOrder(into.id()).orElseThrow();
    orders.publish(o);
    return o;
  }

  /** Frees a table opened by mistake. Only possible while nothing is on its bill. */
  @Transactional
  public void cancelEmpty(Seating s) {
    int lines = jdbc.sql("SELECT COUNT(*) FROM order_tickets WHERE order_id = ? AND NOT held").param(s.id()).query(Integer.class).single();
    if (lines > 0) throw ApiException.conflict("This table has items on its bill. Remove them first, or settle the bill.", "HAS_ITEMS");
    for (UUID tk : jdbc.sql("SELECT id FROM order_tickets WHERE order_id = ?").param(s.id()).query(UUID.class).list()) deleteTicket(tk);
    // Freeing a table seated from a booking (seated by mistake, or the guests left) puts the booking back.
    jdbc.sql("UPDATE reservations SET status = 'booked', order_id = NULL, updated_at = now() WHERE order_id = ?").param(s.id()).update();
    jdbc.sql("DELETE FROM orders WHERE id = ?").param(s.id()).update();
    jdbc.sql("UPDATE dining_tables SET call_kind = NULL, call_at = NULL WHERE id = ?").param(s.tableId()).update();
  }

  // ---------------------------------------------------------------- settling

  /**
   * Takes payment for a table bill: one payment, or several that add up to the total (a split bill). The table is free
   * afterwards. Cash handed over may be more than the cash part; the change is returned.
   */
  @Transactional
  public Map<String, Object> settle(TenantRow t, Seating s, Object rawPayments, Object rawTendered, UUID takenBy) {
    lock(s.id());
    if (jdbc.sql("SELECT COUNT(*) FROM table_upi_qrs WHERE order_id = ? AND status = 'awaiting'").param(s.id()).query(Integer.class).single() > 0) {
      throw ApiException.conflict("A UPI QR for this bill is waiting to be paid. Wait for it, or cancel it first.", "UPI_QR_WAITING");
    }
    // UPI received by QR for this bill (the bill changed before it could settle by itself) counts as paid.
    record Received(UUID id, long amountCents, String paymentId) {}
    List<Received> received = jdbc.sql("SELECT id, amount_cents, payment_id FROM table_upi_qrs WHERE order_id = ? AND status = 'paid' ORDER BY paid_at")
        .param(s.id()).query(Received.class).list();
    List<Part> parts = new java.util.ArrayList<>(received.stream().map(r -> new Part("upi", r.amountCents(), r.paymentId())).toList());
    parts.addAll(parseParts(rawPayments, !received.isEmpty()));
    Checked c = checkParts(t, s, parts, rawTendered);
    for (Received r : received) {
      jdbc.sql("UPDATE table_upi_qrs SET status = 'settled' WHERE id = ? AND status = 'paid'").param(r.id()).update();
    }
    Long tendered = c.tendered();
    long cash = c.cash();
    Part main = parts.stream().max((a, b) -> Long.compare(a.amount(), b.amount())).orElseThrow();
    String ref = parts.stream().filter(p -> !p.method().equals("cash") && !p.ref().isBlank()).map(Part::ref).findFirst().orElse("");
    int changed = jdbc.sql("""
        UPDATE orders SET payment_status = 'paid', paid_at = now(), payment_method = ?, payment_ref = ?, taken_by = ?,
                          cash_tendered_cents = ?, payment_provider = 'counter'
        WHERE id = ? AND payment_status = 'pending'""").params(main.method(), ref, takenBy, tendered, s.id()).update();
    if (changed == 0) throw ApiException.conflict("This table bill is already settled", "SETTLED");
    for (Part p : parts) {
      jdbc.sql("INSERT INTO order_payments (id, order_id, tenant_id, method, amount_cents, ref, taken_by) VALUES (?, ?, ?, ?, ?, ?, ?)")
          .params(UUID.randomUUID(), s.id(), t.id(), p.method(), p.amount(), p.method().equals("cash") ? "" : p.ref(), takenBy).update();
    }
    jdbc.sql("UPDATE dining_tables SET call_kind = NULL, call_at = NULL WHERE id = ?").param(s.tableId()).update();
    Order o = orders.getOrder(s.id()).orElseThrow();
    orders.publish(o);
    Map<String, Object> out = new LinkedHashMap<>();
    out.put("order", o);
    out.put("payments", payments(s.id()));
    if (tendered != null) out.put("changeCents", tendered - cash);
    return out;
  }

  /** One payment towards a table bill. */
  record Part(String method, long amount, String ref) {}

  record Checked(long total, long cash, Long tendered) {}

  /** The payments staff entered; may be empty only when UPI received by QR already covers part of the bill. */
  List<Part> parseParts(Object rawPayments, boolean mayBeEmpty) {
    if (rawPayments == null && mayBeEmpty) return List.of();
    if (!(rawPayments instanceof List<?> list) || (list.isEmpty() && !mayBeEmpty)) throw ApiException.bad("Add at least one payment");
    if (list.size() > 10) throw ApiException.bad("At most 10 payments per bill");
    return list.stream().map(o -> {
      if (!(o instanceof Map<?, ?> m)) throw ApiException.bad("Invalid payment");
      return new Part(Check.oneOf(m.get("method"), "Payment method", List.of("cash", "upi", "card")),
          Check.longInt(m.get("amountCents"), "Amount", 1, 100_000_000L),
          Check.str(m.get("ref") == null ? "" : m.get("ref"), "Payment reference", 60, true));
    }).toList();
  }

  /** The bill can be settled with these payments: nothing waiting, something on it, and the payments add up to it. */
  Checked checkParts(TenantRow t, Seating s, List<Part> parts, Object rawTendered) {
    if (jdbc.sql("SELECT COUNT(*) FROM order_tickets WHERE order_id = ? AND held").param(s.id()).query(Integer.class).single() > 0) {
      throw ApiException.conflict("A guest order from the table's QR code is waiting for your OK. Accept or remove it first.", "GUEST_ORDER_WAITING");
    }
    long total = recalc(t, s.id());
    if (subtotal(s.id()) == 0) throw ApiException.conflict("Nothing is on this bill yet", "EMPTY_BILL");
    if (parts.isEmpty()) throw ApiException.bad("Add at least one payment");
    if (parts.size() > 10) throw ApiException.bad("At most 10 payments per bill");
    long paid = parts.stream().mapToLong(Part::amount).sum();
    if (paid != total) throw ApiException.bad("The payments add up to " + money(paid) + " but the bill is " + money(total));
    long cash = parts.stream().filter(p -> p.method().equals("cash")).mapToLong(Part::amount).sum();
    Long tendered = null;
    if (rawTendered != null && !"".equals(rawTendered) && cash > 0) {
      tendered = Check.longInt(rawTendered, "Cash received", 0, 100_000_000L);
      if (tendered < cash) throw ApiException.bad("Cash received is less than the cash part of the bill");
    }
    return new Checked(total, cash, tendered);
  }

  public List<Map<String, Object>> payments(UUID orderId) {
    return com.courthub.common.Rows.camel(jdbc.sql("SELECT method, amount_cents, ref FROM order_payments WHERE order_id = ? ORDER BY created_at, id")
        .param(orderId).query().listOfRows());
  }

  // ---------------------------------------------------------------- totals

  private long subtotal(UUID orderId) {
    return jdbc.sql("""
        SELECT COALESCE(SUM(ol.unit_price_cents * ol.qty), 0) FROM order_lines ol JOIN order_tickets tk ON tk.id = ol.ticket_id
        WHERE tk.order_id = ? AND NOT tk.held""").param(orderId).query(Long.class).single();
  }

  /** Re-prices the bill from its lines (held guest rounds not included): discount, service charge, tax. Returns the total. */
  long recalc(TenantRow t, UUID orderId) {
    return taxes.recompute(t.id(), orderId);
  }

  private static String money(long cents) {
    return String.format("%d.%02d", cents / 100, cents % 100);
  }
}
