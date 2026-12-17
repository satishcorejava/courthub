package com.courthub.tables;

import com.courthub.common.ApiException;
import com.courthub.orders.OrderService;
import com.courthub.payments.PaymentGateway;
import com.courthub.payments.Payments;
import com.courthub.tables.TableService.Part;
import com.courthub.tables.TableService.Seating;
import com.courthub.tenant.TenantRow;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;

/**
 * UPI by a one-time QR for a table bill. The QR asks for the bill's UPI part; the other parts staff entered (a split
 * bill's cash or card) are kept with it. Once the payment is confirmed (the Floor asks every few seconds, or the Razorpay
 * webhook arrives) the bill settles by itself. If the bill changed meanwhile, the money counts as received and staff
 * settle the rest.
 */
@Service
public class TableUpiQr implements OrderService.QrPaidHandler {
  private final JdbcClient jdbc;
  private final TableService tables;
  private final OrderService orders;
  private final Payments payments;
  private final ObjectMapper json;

  public TableUpiQr(JdbcClient jdbc, TableService tables, OrderService orders, Payments payments, ObjectMapper json) {
    this.jdbc = jdbc;
    this.tables = tables;
    this.orders = orders;
    this.payments = payments;
    this.json = json;
  }

  record QrRow(UUID id, UUID tenantId, UUID orderId, String provider, String qrId, String upiLink, String imageUrl, Long amountCents,
               Long billCents, String otherParts, Long cashTenderedCents, String status, String paymentId, UUID createdBy,
               OffsetDateTime closesAt) {}

  private static final String COLS = """
      id, tenant_id, order_id, provider, qr_id, upi_link, image_url, amount_cents, bill_cents, other_parts::text AS other_parts,
      cash_tendered_cents, status, payment_id, created_by, closes_at""";

  private QrRow row(UUID tenantId, String id) {
    UUID qid = OrderService.parseUuid(id);
    QrRow r = qid == null ? null : jdbc.sql("SELECT " + COLS + " FROM table_upi_qrs WHERE id = ? AND tenant_id = ?").params(qid, tenantId)
        .query(QrRow.class).optional().orElse(null);
    if (r == null) throw ApiException.notFound("UPI QR");
    return r;
  }

  /** Makes the QR for the bill's UPI part; otherParts (cash, card) and the UPI part must add up to the bill. */
  public Map<String, Object> create(TenantRow t, Seating s, Object rawOtherParts, Object rawTendered, Object rawUpiCents, UUID createdBy) {
    if (!orders.upiQrAvailable(t)) throw ApiException.conflict("UPI QR payments need Razorpay connected (Settings → Payments)", "UPI_QR_UNAVAILABLE");
    long upiCents = com.courthub.common.Check.longInt(rawUpiCents, "UPI amount", 1, 100_000_000L);
    List<Part> other = tables.parseParts(rawOtherParts, true);
    List<Part> all = new ArrayList<>(jdbc.sql("SELECT amount_cents FROM table_upi_qrs WHERE order_id = ? AND status = 'paid'").param(s.id())
        .query(Long.class).list().stream().map(a -> new Part("upi", a, "")).toList());
    all.addAll(other);
    all.add(new Part("upi", upiCents, ""));
    TableService.Checked c = tables.checkParts(t, s, all, rawTendered);
    if (jdbc.sql("SELECT COUNT(*) FROM table_upi_qrs WHERE order_id = ? AND status = 'awaiting'").param(s.id()).query(Integer.class).single() > 0) {
      throw ApiException.conflict("A UPI QR for this bill is already on screen", "UPI_QR_WAITING");
    }
    int number = jdbc.sql("SELECT number FROM orders WHERE id = ?").param(s.id()).query(Integer.class).single();
    PaymentGateway g = payments.forTenant(t);
    Instant closes = Instant.now().plusSeconds(OrderService.UPI_QR_MINUTES * 60L);
    PaymentGateway.UpiQr qr;
    try {
      qr = g == null ? null : g.createUpiQr(s.id(), upiCents, "Bill " + number + " " + t.name(), closes.getEpochSecond());
    } catch (IllegalStateException e) {
      throw new ApiException(502, "Could not make the UPI QR: " + e.getMessage(), "PAYMENT_PROVIDER_ERROR");
    }
    if (qr == null) throw ApiException.conflict("UPI QR payments are not available", "UPI_QR_UNAVAILABLE");
    UUID id = UUID.randomUUID();
    try {
      jdbc.sql("""
          INSERT INTO table_upi_qrs (id, tenant_id, order_id, provider, qr_id, upi_link, image_url, amount_cents, bill_cents, other_parts,
                                     cash_tendered_cents, created_by, closes_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?::jsonb, ?, ?, ?)""")
          .params(id, t.id(), s.id(), g.name(), qr.id(), qr.upiLink(), qr.imageUrl(), upiCents, c.total(), partsJson(other), c.tendered(),
              createdBy, OffsetDateTime.ofInstant(closes, java.time.ZoneOffset.UTC)).update();
    } catch (DuplicateKeyException e) {
      g.closeUpiQr(qr.id());
      throw ApiException.conflict("A UPI QR for this bill is already on screen", "UPI_QR_WAITING");
    }
    return view(row(t.id(), id.toString()));
  }

  /** Has the QR been paid? Asks the provider (the webhook may not have arrived) and settles the bill if so. */
  public Map<String, Object> check(TenantRow t, String id) {
    QrRow r = row(t.id(), id);
    if ("awaiting".equals(r.status())) {
      PaymentGateway g = payments.gatewayFor(t, r.provider());
      String paymentId = null;
      if (g != null) {
        try {
          paymentId = g.upiQrPayment(r.qrId(), r.amountCents());
        } catch (IllegalStateException e) {
          // provider unreachable: try again on the next check
        }
      }
      if (paymentId != null) paid(t, r, paymentId);
      else if (r.closesAt().toInstant().plusSeconds(120).isBefore(Instant.now())) {
        // Past its closing time and never paid: it cannot be paid any more.
        jdbc.sql("UPDATE table_upi_qrs SET status = 'cancelled' WHERE id = ? AND status = 'awaiting'").param(r.id()).update();
      }
      r = row(t.id(), id);
    }
    return view(r);
  }

  /** The guests did not pay by QR: it is closed (unless the payment arrived meanwhile). */
  public Map<String, Object> cancel(TenantRow t, String id) {
    QrRow r = row(t.id(), id);
    if (!"awaiting".equals(check(t, id).get("status"))) return view(row(t.id(), id));
    PaymentGateway g = payments.gatewayFor(t, r.provider());
    if (g != null) g.closeUpiQr(r.qrId());
    check(t, id); // paid just before the QR closed?
    jdbc.sql("UPDATE table_upi_qrs SET status = 'cancelled' WHERE id = ? AND status = 'awaiting'").param(r.id()).update();
    return view(row(t.id(), id));
  }

  /** Development only: pays a test QR, as a guest's UPI app would. */
  public void testPay(TenantRow t, String id) {
    if (!payments.devMock()) throw ApiException.notFound("Page");
    QrRow r = row(t.id(), id);
    if (!r.qrId().startsWith("mock_qr_")) throw ApiException.notFound("UPI QR");
    com.courthub.payments.Gateways.Mock.payTestQr(r.qrId());
  }

  /** Razorpay webhook: a QR that is not a counter sale's may be a table bill's. */
  @Override
  public String qrPaid(TenantRow t, String provider, String qrId, String paymentId, Long amountCents) {
    QrRow r = jdbc.sql("SELECT " + COLS + " FROM table_upi_qrs WHERE tenant_id = ? AND provider = ? AND qr_id = ?").params(t.id(), provider, qrId)
        .query(QrRow.class).optional().orElse(null);
    if (r == null) return null;
    if (amountCents != null && amountCents.longValue() != r.amountCents()) return "amount_mismatch";
    return paid(t, r, paymentId) ? "paid" : "already_paid";
  }

  /** Records the payment exactly once, then settles the bill with the other parts kept with the QR. */
  private boolean paid(TenantRow t, QrRow r, String paymentId) {
    int changed = jdbc.sql("UPDATE table_upi_qrs SET status = 'paid', payment_id = ?, paid_at = now() WHERE id = ? AND status IN ('awaiting', 'cancelled')")
        .params(paymentId, r.id()).update();
    if (changed == 0) return false;
    try {
      Seating s = tables.seating(t.id(), r.orderId().toString());
      tables.settle(t, s, parts(r.otherParts()), r.cashTenderedCents(), r.createdBy());
    } catch (ApiException e) {
      // The bill changed (or was settled another way): the money counts as received; staff settle the rest.
      orders.getOrder(r.orderId()).ifPresent(orders::publish);
    }
    return true;
  }

  /** What the Floor shows: the QR, its state and, once settled, the receipt. */
  Map<String, Object> view(QrRow r) {
    Map<String, Object> m = new LinkedHashMap<>();
    m.put("id", r.id());
    m.put("orderId", r.orderId());
    m.put("status", r.status());
    m.put("amountCents", r.amountCents());
    m.put("billCents", r.billCents());
    m.put("link", r.upiLink());
    m.put("imageUrl", r.imageUrl());
    m.put("secondsLeft", Math.max(0, r.closesAt().toInstant().getEpochSecond() - Instant.now().getEpochSecond()));
    m.put("test", r.qrId().startsWith("mock_"));
    if (r.paymentId() != null) m.put("paymentId", r.paymentId());
    m.put("otherParts", parts(r.otherParts())); // the bill's other payments (cash, card), for settling by hand
    if (r.cashTenderedCents() != null) m.put("cashTenderedCents", r.cashTenderedCents());
    if ("settled".equals(r.status())) {
      orders.getOrder(r.orderId()).ifPresent(o -> m.put("order", o));
      m.put("payments", tables.payments(r.orderId()));
      if (r.cashTenderedCents() != null) {
        long cash = parts(r.otherParts()).stream().filter(p -> "cash".equals(p.get("method")))
            .mapToLong(p -> ((Number) p.get("amountCents")).longValue()).sum();
        m.put("changeCents", r.cashTenderedCents() - cash);
      }
    }
    return m;
  }

  /** For the bill screen: a QR still on screen, and UPI already received by QR. */
  public Map<String, Object> forBill(UUID tenantId, UUID orderId) {
    Map<String, Object> m = new LinkedHashMap<>();
    jdbc.sql("SELECT " + COLS + " FROM table_upi_qrs WHERE order_id = ? AND tenant_id = ? AND status = 'awaiting'").params(orderId, tenantId)
        .query(QrRow.class).optional().ifPresent(r -> m.put("upiQr", view(r)));
    long received = jdbc.sql("SELECT COALESCE(SUM(amount_cents), 0) FROM table_upi_qrs WHERE order_id = ? AND tenant_id = ? AND status = 'paid'")
        .params(orderId, tenantId).query(Long.class).single();
    if (received > 0) m.put("upiReceivedCents", received);
    return m;
  }

  private String partsJson(List<Part> parts) {
    try {
      return json.writeValueAsString(parts.stream().map(p -> Map.of("method", p.method(), "amountCents", p.amount(), "ref", p.ref())).toList());
    } catch (Exception e) {
      throw new IllegalStateException(e);
    }
  }

  private List<Map<String, Object>> parts(String raw) {
    try {
      return raw == null ? List.of() : json.readValue(raw, new TypeReference<List<Map<String, Object>>>() {});
    } catch (Exception e) {
      return List.of();
    }
  }
}
