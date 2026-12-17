package com.courthub.orders;

import com.courthub.auth.Auth;
import com.courthub.auth.Auth.CurrentUser;
import com.courthub.common.ApiException;
import com.courthub.common.Check;
import com.courthub.events.EventHub;
import com.courthub.orders.OrderViews.Order;
import jakarta.servlet.http.HttpServletRequest;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

/** Kitchen display: stall staff see only their own stall; owners can open any stall in their business. */
@RestController
@RequestMapping("/api/kitchen")
public class KitchenController {
  private final JdbcClient jdbc;
  private final OrderService orders;
  private final EventHub hub;

  public KitchenController(JdbcClient jdbc, OrderService orders, EventHub hub) {
    this.jdbc = jdbc;
    this.orders = orders;
    this.hub = hub;
  }

  record StallRow(UUID id, UUID tenantId, String name, String emoji, String cuisine, Boolean isOpen) {
    Map<String, Object> out() {
      return Map.of("id", id, "name", name, "emoji", emoji, "cuisine", cuisine, "isOpen", isOpen);
    }
  }

  record TicketRow(UUID id, String status, OffsetDateTime updatedAt, UUID orderId, Integer number, String customerName,
                   OffsetDateTime createdAt, String paymentMethod, String paymentStatus, String source, String tableLabel, Integer round) {}

  record TicketOwner(UUID id, UUID orderId, UUID stallId, String status) {}

  private CurrentUser staff(HttpServletRequest req) {
    return Auth.require(req, "court_admin", "stall_staff");
  }

  private StallRow stallFor(CurrentUser cu, String id) {
    UUID stallId = OrderService.parseUuid(id);
    StallRow s = stallId == null ? null : jdbc.sql("SELECT * FROM stalls WHERE id = ? AND tenant_id = ? AND NOT archived")
        .params(stallId, cu.user().tenantId()).query(StallRow.class).optional().orElse(null);
    if (s == null) throw ApiException.notFound("Stall");
    if (cu.is("stall_staff") && !s.id().equals(cu.user().stallId())) {
      throw new ApiException(403, "You can only manage your own stall", "FORBIDDEN");
    }
    return s;
  }

  @GetMapping("/stalls")
  public Map<String, Object> stalls(HttpServletRequest req) {
    CurrentUser cu = staff(req);
    List<StallRow> rows = cu.is("stall_staff")
        ? jdbc.sql("SELECT * FROM stalls WHERE id = ? AND NOT archived").param(cu.user().stallId()).query(StallRow.class).list()
        : jdbc.sql("SELECT * FROM stalls WHERE tenant_id = ? AND NOT archived ORDER BY created_at").param(cu.user().tenantId()).query(StallRow.class).list();
    return Map.of("stalls", rows.stream().map(StallRow::out).toList());
  }

  @GetMapping("/stalls/{id}/tickets")
  public Map<String, Object> tickets(@PathVariable String id, HttpServletRequest req) {
    StallRow s = stallFor(staff(req), id);
    List<TicketRow> rows = jdbc.sql("""
        SELECT t.id, t.status, t.updated_at, o.id AS order_id, o.number, o.customer_name, t.created_at, o.payment_method, o.payment_status,
               o.source, dt.label AS table_label, t.round
        FROM order_tickets t JOIN orders o ON o.id = t.order_id LEFT JOIN dining_tables dt ON dt.id = o.table_id
        WHERE t.stall_id = ? AND t.status <> 'collected' AND o.payment_status IN ('pending','paid') AND NOT t.held
        ORDER BY t.created_at""").param(s.id()).query(TicketRow.class).list();
    return Map.of("stall", s.out(), "tickets", rows.stream().map(t -> {
      Map<String, Object> m = new java.util.LinkedHashMap<>();
      m.put("id", t.id()); m.put("status", t.status()); m.put("updatedAt", t.updatedAt()); m.put("orderId", t.orderId());
      m.put("number", t.number()); m.put("customerName", t.customerName()); m.put("createdAt", t.createdAt());
      m.put("paymentMethod", t.paymentMethod()); m.put("paymentStatus", t.paymentStatus()); m.put("source", t.source());
      if (t.tableLabel() != null) { m.put("tableLabel", t.tableLabel()); m.put("round", t.round()); }
      m.put("lines", orders.lines(t.id()));
      return m;
    }).toList());
  }

  @PatchMapping("/stalls/{id}")
  public Map<String, Object> setOpen(@PathVariable String id, @RequestBody(required = false) Map<String, Object> body, HttpServletRequest req) {
    StallRow s = stallFor(staff(req), id);
    boolean open = Check.bool(Check.body(body).get("isOpen"), "isOpen");
    jdbc.sql("UPDATE stalls SET is_open = ? WHERE id = ?").params(open, s.id()).update();
    orders.menuChanged(s.tenantId());
    return Map.of("stall", new StallRow(s.id(), s.tenantId(), s.name(), s.emoji(), s.cuisine(), open).out());
  }

  @PatchMapping("/tickets/{id}")
  @Transactional
  public Map<String, Object> advance(@PathVariable String id, @RequestBody(required = false) Map<String, Object> body, HttpServletRequest req) {
    CurrentUser cu = staff(req);
    UUID ticketId = OrderService.parseUuid(id);
    TicketOwner t = ticketId == null ? null : jdbc.sql("SELECT id, order_id, stall_id, status FROM order_tickets WHERE id = ? AND tenant_id = ?")
        .params(ticketId, cu.user().tenantId()).query(TicketOwner.class).optional().orElse(null);
    if (t == null) throw ApiException.notFound("Ticket");
    stallFor(cu, t.stallId().toString());
    String pay = jdbc.sql("SELECT payment_status FROM orders WHERE id = ?").param(t.orderId()).query(String.class).single();
    if (Boolean.TRUE.equals(jdbc.sql("SELECT held FROM order_tickets WHERE id = ?").param(t.id()).query(Boolean.class).single())) {
      throw ApiException.conflict("This guest order has not been confirmed by the staff yet", "NOT_RELEASED");
    }
    if (!OrderService.RELEASED.contains(pay)) throw ApiException.conflict("This order has not been paid", "NOT_RELEASED");
    String status = Check.oneOf(Check.body(body).get("status"), "Status", List.of("preparing", "ready", "collected"));
    if (!status.equals(OrderService.NEXT_STATUS.get(t.status()))) {
      throw ApiException.conflict("This ticket is already \"" + t.status() + "\" - refresh to see the latest", "BAD_TRANSITION");
    }
    // Conditional update guards against two screens advancing the same ticket at once.
    int changed = jdbc.sql("UPDATE order_tickets SET status = ?, updated_at = now() WHERE id = ? AND status = ?")
        .params(status, t.id(), t.status()).update();
    if (changed == 0) throw ApiException.conflict("This ticket was just updated on another screen", "BAD_TRANSITION");
    Order order = orders.getOrder(t.orderId()).orElseThrow();
    orders.ticketChanged(order);
    return Map.of("ticket", Map.of("id", t.id(), "status", status), "orderStatus", order.status(), "number", order.number());
  }

  @GetMapping(path = "/events", produces = MediaType.TEXT_EVENT_STREAM_VALUE)
  public SseEmitter events(HttpServletRequest req) {
    return hub.subscribe("staff:" + staff(req).user().tenantId());
  }
}
