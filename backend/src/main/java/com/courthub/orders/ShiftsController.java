package com.courthub.orders;

import static com.courthub.common.Rows.obj;

import com.courthub.auth.Auth;
import com.courthub.common.ApiException;
import com.courthub.common.Check;
import com.courthub.common.Rows;
import com.courthub.tenant.TenantRow;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.servlet.http.HttpServletRequest;
import java.time.OffsetDateTime;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/**
 * Cash drawer shifts. A cashier opens the drawer with a float, records cash put in or taken out (change from the bank,
 * paying a supplier), and closes it by counting the cash. The drawer should hold: float + cash taken − cash refunded
 * + cash in − cash out, over the shift's time. Cashiers count "blind": they see what the drawer should hold only after
 * they have entered their count; owners see it throughout. Closing keeps a Z-report of the shift.
 */
@RestController
@RequestMapping("/api/counter")
public class ShiftsController {
  /** Indian rupee notes and coins, largest first, for counting the drawer. */
  static final List<Integer> INR_NOTES = List.of(500, 200, 100, 50, 20, 10, 5, 2, 1);

  private final JdbcClient jdbc;
  private final SalesReport sales;
  private final ObjectMapper json;

  private final com.courthub.billing.Features features;

  public ShiftsController(JdbcClient jdbc, SalesReport sales, ObjectMapper json, com.courthub.billing.Features features) {
    this.features = features;
    this.jdbc = jdbc;
    this.sales = sales;
    this.json = json;
  }

  record ShiftRow(UUID id, UUID tenantId, Integer number, UUID openedBy, OffsetDateTime openedAt, Long openingFloatCents,
                  UUID closedBy, OffsetDateTime closedAt, Long expectedCashCents, Long countedCashCents, String countsJson,
                  String note, String summaryJson, String openedByName, String closedByName) {}

  private static final String SELECT = """
      SELECT s.*, s.counts::text AS counts_json, s.summary::text AS summary_json,
             ou.name AS opened_by_name, cu.name AS closed_by_name
      FROM shifts s LEFT JOIN users ou ON ou.id = s.opened_by LEFT JOIN users cu ON cu.id = s.closed_by
      """;

  private ShiftRow open(UUID tenantId) {
    return jdbc.sql(SELECT + " WHERE s.tenant_id = ? AND s.closed_at IS NULL").param(tenantId).query(ShiftRow.class).optional().orElse(null);
  }

  private List<Map<String, Object>> movements(UUID shiftId) {
    return Rows.camel(jdbc.sql("""
        SELECT m.id, m.kind, m.amount_cents, m.reason, m.created_at, u.name AS by_name
        FROM cash_movements m LEFT JOIN users u ON u.id = m.created_by WHERE m.shift_id = ? ORDER BY m.created_at, m.id""")
        .param(shiftId).query().listOfRows());
  }

  /** The cash side of a shift between its opening and `to`: what came in and went out, and what the drawer should hold. */
  private Map<String, Object> cash(ShiftRow s, Map<String, Object> period) {
    @SuppressWarnings("unchecked")
    Map<String, Object> totals = (Map<String, Object>) period.get("totals");
    long taken = ((Number) totals.get("cashTakenCents")).longValue();
    long refunded = ((Number) totals.get("cashRefundedCents")).longValue();
    List<Map<String, Object>> moves = movements(s.id());
    long in = moves.stream().filter(m -> "in".equals(m.get("kind"))).mapToLong(m -> ((Number) m.get("amountCents")).longValue()).sum();
    long out = moves.stream().filter(m -> "out".equals(m.get("kind"))).mapToLong(m -> ((Number) m.get("amountCents")).longValue()).sum();
    return obj("floatCents", s.openingFloatCents(), "cashSalesCents", taken, "cashRefundsCents", refunded,
        "cashInCents", in, "cashOutCents", out, "expectedCents", s.openingFloatCents() + taken - refunded + in - out, "movements", moves);
  }

  private Map<String, Object> view(ShiftRow s, boolean showExpected) {
    Map<String, Object> m = new LinkedHashMap<>();
    m.put("id", s.id());
    m.put("number", s.number());
    m.put("openedAt", s.openedAt());
    m.put("openedBy", s.openedByName());
    m.put("openingFloatCents", s.openingFloatCents());
    if (s.closedAt() == null) {
      OffsetDateTime now = OffsetDateTime.now();
      Map<String, Object> period = sales.between(s.tenantId(), s.openedAt(), now);
      Map<String, Object> cash = cash(s, period);
      if (!showExpected) {
        // Blind count: a cashier sees the movements and the float, not what the drawer should hold.
        cash.remove("expectedCents");
        cash.remove("cashSalesCents");
        cash.remove("cashRefundsCents");
      } else {
        m.put("sales", period);
      }
      m.put("cash", cash);
    } else {
      m.put("closedAt", s.closedAt());
      m.put("closedBy", s.closedByName());
      m.put("expectedCashCents", s.expectedCashCents());
      m.put("countedCashCents", s.countedCashCents());
      m.put("differenceCents", s.countedCashCents() - s.expectedCashCents());
      m.put("note", s.note());
      m.put("counts", parse(s.countsJson()));
      m.put("summary", parse(s.summaryJson()));
    }
    return m;
  }

  private JsonNode parse(String text) {
    try {
      return text == null ? null : json.readTree(text);
    } catch (java.io.IOException e) {
      return null;
    }
  }

  private static boolean owner(Auth.CurrentUser cu) {
    return cu.is("court_admin");
  }

  /** The open shift (if any), and the last closed one, for the counter screen. */
  @GetMapping("/shift")
  public Map<String, Object> current(HttpServletRequest req) {
    Auth.CurrentUser cu = CounterController.cashier(req);
    TenantRow t = cu.tenant();
    if (!features.has(t, com.courthub.billing.Features.CASH_SHIFTS)) return Map.of("available", false);
    ShiftRow s = open(t.id());
    Map<String, Object> out = new LinkedHashMap<>();
    out.put("available", true);
    out.put("shift", s == null ? null : view(s, owner(cu)));
    out.put("blind", !owner(cu));
    out.put("notes", "INR".equals(t.currency()) ? INR_NOTES : List.of());
    out.put("lastFloat", jdbc.sql("SELECT counted_cash_cents FROM shifts WHERE tenant_id = ? AND closed_at IS NOT NULL ORDER BY closed_at DESC LIMIT 1")
        .param(t.id()).query(Long.class).optional().orElse(null));
    return out;
  }

  @PostMapping("/shift/open")
  @Transactional
  public Map<String, Object> openShift(@RequestBody(required = false) Map<String, Object> body, HttpServletRequest req) {
    Auth.CurrentUser cu = CounterController.cashier(req);
    features.require(cu.tenant(), com.courthub.billing.Features.CASH_SHIFTS);
    TenantRow t = cu.tenant();
    long fl = Check.longInt(Check.body(body).getOrDefault("floatCents", 0), "Cash in the drawer", 0, 100_000_000L);
    jdbc.sql("SELECT id FROM tenants WHERE id = ? FOR UPDATE").param(t.id()).query(UUID.class).single(); // one opening at a time
    if (open(t.id()) != null) throw ApiException.conflict("A shift is already open. Close it before opening a new one.", "SHIFT_OPEN");
    int number = jdbc.sql("SELECT COALESCE(MAX(number), 0) + 1 FROM shifts WHERE tenant_id = ?").param(t.id()).query(Integer.class).single();
    jdbc.sql("INSERT INTO shifts (id, tenant_id, number, opened_by, opening_float_cents) VALUES (?, ?, ?, ?, ?)")
        .params(UUID.randomUUID(), t.id(), number, cu.user().id(), fl).update();
    return obj("shift", view(open(t.id()), owner(cu)));
  }

  /** Cash put into the drawer or taken out of it during the shift, with a reason. */
  @PostMapping("/shift/movements")
  @Transactional
  public Map<String, Object> move(@RequestBody(required = false) Map<String, Object> body, HttpServletRequest req) {
    Auth.CurrentUser cu = CounterController.cashier(req);
    features.require(cu.tenant(), com.courthub.billing.Features.CASH_SHIFTS);
    Map<String, Object> b = Check.body(body);
    ShiftRow s = open(cu.tenant().id());
    if (s == null) throw ApiException.conflict("Open a shift first", "NO_SHIFT");
    String kind = Check.oneOf(b.get("kind"), "Kind", List.of("in", "out"));
    long amount = Check.longInt(b.get("amountCents"), "Amount", 1, 100_000_000L);
    String reason = Check.str(b.get("reason"), "Reason", 120).trim();
    if (reason.isBlank()) throw ApiException.bad("Say why the cash was " + ("in".equals(kind) ? "put in" : "taken out"));
    jdbc.sql("INSERT INTO cash_movements (id, tenant_id, shift_id, kind, amount_cents, reason, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .params(UUID.randomUUID(), cu.tenant().id(), s.id(), kind, amount, reason, cu.user().id()).update();
    return obj("shift", view(open(cu.tenant().id()), owner(cu)));
  }

  /**
   * Closes the shift with the counted cash: either a total, or how many of each note and coin (then the total is
   * worked out here). Keeps the closing report and returns it, with what the drawer should have held.
   */
  @PostMapping("/shift/close")
  @Transactional
  public Map<String, Object> close(@RequestBody(required = false) Map<String, Object> body, HttpServletRequest req) {
    Auth.CurrentUser cu = CounterController.cashier(req);
    features.require(cu.tenant(), com.courthub.billing.Features.CASH_SHIFTS);
    TenantRow t = cu.tenant();
    Map<String, Object> b = Check.body(body);
    jdbc.sql("SELECT id FROM tenants WHERE id = ? FOR UPDATE").param(t.id()).query(UUID.class).single();
    ShiftRow s = open(t.id());
    if (s == null) throw ApiException.conflict("No shift is open", "NO_SHIFT");

    Map<String, Integer> counts = null;
    long counted;
    if (b.get("counts") instanceof Map<?, ?> raw && !raw.isEmpty()) {
      counts = new LinkedHashMap<>();
      long sum = 0;
      for (var e : raw.entrySet()) {
        int note;
        try {
          note = Integer.parseInt(String.valueOf(e.getKey()));
        } catch (NumberFormatException ex) {
          throw ApiException.bad("Unknown note or coin " + e.getKey());
        }
        if (!INR_NOTES.contains(note) && note != 2000) throw ApiException.bad("Unknown note or coin " + note);
        Object v = e.getValue() instanceof String str ? (str.isBlank() ? "0" : str.trim()) : e.getValue();
        if (v instanceof String str) {
          try {
            v = Integer.parseInt(str);
          } catch (NumberFormatException ex) {
            throw ApiException.bad("Count of ₹" + note + " must be a whole number");
          }
        }
        int n = Check.integer(v == null ? 0 : v, "Count of ₹" + note, 0, 100_000);
        if (n > 0) counts.put(String.valueOf(note), n);
        sum += (long) note * n * 100;
      }
      counted = sum;
      if (b.get("countedCents") != null && !"".equals(b.get("countedCents"))
          && Check.longInt(b.get("countedCents"), "Counted cash", 0, 100_000_000L) != sum) {
        throw ApiException.bad("The counted total does not match the notes and coins");
      }
    } else {
      if (b.get("countedCents") == null || "".equals(b.get("countedCents"))) throw ApiException.bad("Count the cash in the drawer and enter the total");
      counted = Check.longInt(b.get("countedCents"), "Counted cash", 0, 100_000_000L);
    }
    String note = Check.str(b.getOrDefault("note", ""), "Note", 300, true).trim();

    OffsetDateTime now = jdbc.sql("SELECT now()").query(OffsetDateTime.class).single();
    Map<String, Object> period = sales.between(t.id(), s.openedAt(), now);
    Map<String, Object> cash = cash(s, period);
    long expected = ((Number) cash.get("expectedCents")).longValue();
    Map<String, Object> summary = new LinkedHashMap<>(period);
    summary.put("cash", cash);
    try {
      jdbc.sql("""
          UPDATE shifts SET closed_by = ?, closed_at = ?, expected_cash_cents = ?, counted_cash_cents = ?, counts = ?::jsonb,
                 note = ?, summary = ?::jsonb WHERE id = ?""")
          .params(cu.user().id(), now, expected, counted, counts == null ? null : json.writeValueAsString(counts), note,
              json.writeValueAsString(summary), s.id()).update();
    } catch (com.fasterxml.jackson.core.JsonProcessingException e) {
      throw new IllegalStateException(e);
    }
    return obj("shift", view(byId(t.id(), s.id()), true));
  }

  private ShiftRow byId(UUID tenantId, UUID id) {
    return jdbc.sql(SELECT + " WHERE s.tenant_id = ? AND s.id = ?").params(tenantId, id).query(ShiftRow.class).optional()
        .orElseThrow(() -> ApiException.notFound("Shift"));
  }

  /** Past shifts, newest first (owners only): over or short at a glance. */
  @GetMapping("/shifts")
  public Map<String, Object> history(@RequestParam(defaultValue = "30") int limit, HttpServletRequest req) {
    TenantRow t = Auth.require(req, "court_admin").tenant();
    features.require(t, com.courthub.billing.Features.CASH_SHIFTS);
    List<Map<String, Object>> rows = jdbc.sql(SELECT + " WHERE s.tenant_id = ? ORDER BY s.opened_at DESC LIMIT ?")
        .params(t.id(), Math.max(1, Math.min(limit, 200))).query(ShiftRow.class).list().stream().map(s -> {
          Map<String, Object> m = new LinkedHashMap<>();
          m.put("id", s.id());
          m.put("number", s.number());
          m.put("openedAt", s.openedAt());
          m.put("openedBy", s.openedByName());
          m.put("closedAt", s.closedAt());
          m.put("closedBy", s.closedByName());
          m.put("openingFloatCents", s.openingFloatCents());
          m.put("expectedCashCents", s.expectedCashCents());
          m.put("countedCashCents", s.countedCashCents());
          m.put("differenceCents", s.closedAt() == null ? null : s.countedCashCents() - s.expectedCashCents());
          m.put("note", s.note());
          JsonNode sum = parse(s.summaryJson());
          if (sum != null) m.put("takenCents", sum.path("totals").path("takenCents").asLong());
          return m;
        }).toList();
    return obj("shifts", rows);
  }

  /** One shift's closing report (owners only). */
  @GetMapping("/shifts/{id}")
  public Map<String, Object> one(@PathVariable String id, HttpServletRequest req) {
    TenantRow t = Auth.require(req, "court_admin").tenant();
    features.require(t, com.courthub.billing.Features.CASH_SHIFTS);
    UUID sid = OrderService.parseUuid(id);
    if (sid == null) throw ApiException.notFound("Shift");
    return obj("shift", view(byId(t.id(), sid), true), "currency", t.currency(), "business", t.name());
  }
}
