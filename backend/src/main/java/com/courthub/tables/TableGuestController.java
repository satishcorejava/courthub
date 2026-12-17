package com.courthub.tables;

import static com.courthub.common.Rows.obj;

import com.courthub.auth.Auth;
import com.courthub.billing.BillingService;
import com.courthub.common.ApiException;
import com.courthub.common.Check;
import com.courthub.orders.OrderService;
import com.courthub.orders.OrderViews.Line;
import com.courthub.orders.OrderViews.Order;
import com.courthub.tables.TableService.TableRow;
import com.courthub.tenant.TenantRow;
import com.courthub.tenant.TenantService;
import jakarta.servlet.http.HttpServletRequest;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

/**
 * Guests at a table, from its QR code (no sign-in; the secret in the code is the key): see the table's bill, order more,
 * call the waiter, ask for the bill. Payment is taken by the staff.
 */
@RestController
@RequestMapping("/api/public/tables")
public class TableGuestController {
  private final JdbcClient jdbc;
  private final TableService tables;
  private final OrderService orders;
  private final TenantService tenants;
  private final BillingService billing;

  public TableGuestController(JdbcClient jdbc, TableService tables, OrderService orders, TenantService tenants, BillingService billing) {
    this.jdbc = jdbc;
    this.tables = tables;
    this.orders = orders;
    this.tenants = tenants;
    this.billing = billing;
  }

  private record Ctx(TableRow table, TenantRow tenant, TableService.Settings settings) {}

  private Ctx ctx(String token, HttpServletRequest req) {
    TableRow table = tables.tableByQr(token);
    TenantRow t = tenants.byId(table.tenantId()).filter(x -> "active".equals(x.status())).orElseThrow(() -> ApiException.notFound("Table"));
    TenantRow site = Auth.site(req);
    if (site != null && !site.id().equals(t.id())) throw ApiException.notFound("Table");
    TableService.Settings s = tables.settings(t.id());
    if (!s.tableService()) throw new ApiException(403, "Ordering at the table is not available here. Please ask the staff.", "TABLES_OFF");
    return new Ctx(table, t, s);
  }

  @GetMapping("/{token}")
  public Map<String, Object> table(@PathVariable String token, HttpServletRequest req) {
    Ctx c = ctx(token, req);
    UUID open = tables.openSeating(c.table().id());
    return obj("table", obj("label", c.table().label(), "area", c.table().area()), "slug", c.tenant().slug(),
        "confirm", c.settings().qrConfirm(), "callKind", c.table().callKind(),
        "acceptingOrders", billing.canTakeOrders(c.tenant()),
        "bill", open == null ? null : bill(orders.getOrder(open).orElseThrow()));
  }

  /** What a guest may see of the table's bill: items, rounds and totals; no staff names or payment details. */
  private static Map<String, Object> bill(Order o) {
    List<Map<String, Object>> rounds = new ArrayList<>();
    o.tickets().forEach(tk -> {
      for (Line l : tk.lines()) {
        rounds.add(obj("round", tk.round(), "held", tk.held(), "status", tk.status(), "name", l.name(), "options", l.options() == null ? "" : l.options(), "qty", l.qty(),
            "unitPriceCents", l.unitPriceCents()));
      }
    });
    return obj("number", o.number(), "lines", rounds, "subtotalCents", o.subtotalCents(), "discountCents", o.discountCents(),
        "taxCents", o.taxCents(), "totalCents", o.totalCents(), "serviceChargeCents", o.serviceChargeCents(),
        "roundOffCents", o.roundOffCents(), "taxes", o.taxes());
  }

  @PostMapping("/{token}/order")
  @ResponseStatus(HttpStatus.CREATED)
  public Map<String, Object> order(@PathVariable String token, @RequestBody(required = false) Map<String, Object> body, HttpServletRequest req) {
    Ctx c = ctx(token, req);
    if (!billing.canTakeOrders(c.tenant())) {
      throw new ApiException(403, c.tenant().name() + " is not taking orders from the table right now. Please ask the staff.", "ORDERING_PAUSED");
    }
    // A guest may not stack up unconfirmed orders: one waiting at a time.
    UUID open = tables.openSeating(c.table().id());
    if (c.settings().qrConfirm() && open != null && jdbc.sql("SELECT COUNT(*) FROM order_tickets WHERE order_id = ? AND held")
        .param(open).query(Integer.class).single() > 0) {
      throw ApiException.conflict("Your last order is still waiting for the staff to confirm it", "GUEST_ORDER_WAITING");
    }
    Order o = tables.addRound(c.tenant(), c.table(), Check.body(body).get("items"), c.settings().qrConfirm(), null);
    return obj("bill", bill(o), "confirm", c.settings().qrConfirm());
  }

  /** {kind: "waiter"} or {kind: "bill"}: shows on the staff's floor screen until someone sees to it. */
  @PostMapping("/{token}/call")
  public Map<String, Object> call(@PathVariable String token, @RequestBody(required = false) Map<String, Object> body, HttpServletRequest req) {
    Ctx c = ctx(token, req);
    String kind = Check.oneOf(Check.body(body).get("kind"), "Request", List.of("waiter", "bill"));
    if ("bill".equals(kind) && tables.openSeating(c.table().id()) == null) throw ApiException.conflict("There is no bill for this table yet", "EMPTY_BILL");
    jdbc.sql("UPDATE dining_tables SET call_kind = ?, call_at = now() WHERE id = ?").params(kind, c.table().id()).update();
    return obj("callKind", kind);
  }
}
