package com.courthub.orders;

import static com.courthub.common.Rows.obj;

import com.courthub.common.Rows;
import java.time.OffsetDateTime;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;

/** Money taken in a period, for the day's closing report and for each cash drawer shift. */
@Service
public class SalesReport {
  private final JdbcClient jdbc;

  public SalesReport(JdbcClient jdbc) {
    this.jdbc = jdbc;
  }

  /**
   * Taken by method and source, refunds, by person, tax by rate and charges. Everything paid in the period counts as taken,
   * even if refunded later (refunds are listed separately, by when they happened).
   */
  public Map<String, Object> between(UUID tenantId, OffsetDateTime from, OffsetDateTime to) {
    // Everything paid during the day counts as taken, even if it was refunded later (refunds are listed separately).
    // A settled table bill may be split over several payments (order_payments): each part counts under its own method
    // and person; the order's tax counts once, with its first part.
    List<Map<String, Object>> taken = Rows.camel(jdbc.sql(PAID_PARTS + """
        SELECT method, source, COUNT(DISTINCT order_id) AS orders, SUM(amount_cents) AS total_cents, SUM(tax_cents) AS tax_cents
        FROM parts GROUP BY method, source ORDER BY method, source""").params(tenantId, from, to).query().listOfRows());
    List<Map<String, Object>> refunds = Rows.camel(jdbc.sql("""
        SELECT payment_method AS method, COUNT(*) AS orders, SUM(total_cents) AS total_cents
        FROM orders WHERE tenant_id = ? AND refunded_at >= ? AND refunded_at < ?
        GROUP BY payment_method ORDER BY payment_method""").params(tenantId, from, to).query().listOfRows());
    List<Map<String, Object>> byPerson = Rows.camel(jdbc.sql(PAID_PARTS + """
        SELECT u.name, p.method, COUNT(DISTINCT p.order_id) AS orders, SUM(p.amount_cents) AS total_cents
        FROM parts p JOIN users u ON u.id = p.taken_by
        GROUP BY u.name, p.method ORDER BY u.name, p.method""").params(tenantId, from, to).query().listOfRows());
    // Tax by rate for the day's paid bills (what goes into the GST return). Bills from before per-rate tax count as one rate.
    List<Map<String, Object>> taxByRate = Rows.camel(jdbc.sql("""
        WITH paid AS (SELECT * FROM orders WHERE tenant_id = ? AND paid_at >= ? AND paid_at < ? AND payment_status IN ('paid','refunded'))
        SELECT rate_bp, SUM(taxable) AS taxable_cents, SUM(tax) AS tax_cents FROM (
          SELECT (r->>'rateBp')::int AS rate_bp, (r->>'taxableCents')::bigint AS taxable, (r->>'taxCents')::bigint AS tax
          FROM paid o, jsonb_array_elements(o.taxes->'rates') r WHERE o.taxes IS NOT NULL
          UNION ALL
          SELECT NULL, o.total_cents - o.tax_cents, o.tax_cents FROM paid o WHERE o.taxes IS NULL) x
        GROUP BY rate_bp ORDER BY rate_bp NULLS FIRST""").params(tenantId, from, to).query().listOfRows());
    Map<String, Object> charges = Rows.camel(jdbc.sql("""
        SELECT COALESCE(SUM(discount_cents), 0) AS discount_cents, COALESCE(SUM(service_charge_cents), 0) AS service_charge_cents,
               COALESCE(SUM(packaging_cents), 0) AS packaging_cents, COALESCE(SUM(round_off_cents), 0) AS round_off_cents
        FROM orders WHERE tenant_id = ? AND paid_at >= ? AND paid_at < ? AND payment_status IN ('paid','refunded')""")
        .params(tenantId, from, to).query().singleRow());

    // A split bill counts once, not once per payment method.
    long paidOrders = jdbc.sql("SELECT COUNT(*) FROM orders WHERE tenant_id = ? AND paid_at >= ? AND paid_at < ? AND payment_status IN ('paid','refunded')")
        .params(tenantId, from, to).query(Long.class).single();
    long cashIn = sum(taken.stream().filter(r -> "cash".equals(r.get("method"))).toList());
    long cashOut = sum(refunds.stream().filter(r -> "cash".equals(r.get("method"))).toList());
    long allIn = sum(taken), allOut = sum(refunds);
    Map<String, Object> out = new LinkedHashMap<>();
    out.put("taken", taken);
    out.put("refunds", refunds);
    out.put("byPerson", byPerson);
    out.put("taxByRate", taxByRate);
    out.put("charges", charges);
    out.put("totals", obj("takenCents", allIn, "refundedCents", allOut, "netCents", allIn - allOut,
        "cashTakenCents", cashIn, "cashRefundedCents", cashOut,
        "cashInDrawerCents", cashIn - cashOut, "orders", paidOrders,
        "taxCents", taken.stream().mapToLong(r -> ((Number) r.get("taxCents")).longValue()).sum()));
    return out;
  }

  /** Money taken in a period, one row per payment: an order's own payment, or each part of a split table bill. */
  private static final String PAID_PARTS = """
      WITH paid AS (
        SELECT * FROM orders WHERE tenant_id = ? AND paid_at >= ? AND paid_at < ? AND payment_status IN ('paid','refunded')),
      parts AS (
        SELECT o.id AS order_id, o.source, o.payment_method AS method, o.total_cents AS amount_cents, o.tax_cents, o.taken_by
        FROM paid o WHERE NOT EXISTS (SELECT 1 FROM order_payments p WHERE p.order_id = o.id)
        UNION ALL
        SELECT o.id, o.source, p.method, p.amount_cents,
               CASE WHEN p.id = (SELECT p2.id FROM order_payments p2 WHERE p2.order_id = o.id ORDER BY p2.created_at, p2.id LIMIT 1)
                    THEN o.tax_cents ELSE 0 END,
               p.taken_by
        FROM paid o JOIN order_payments p ON p.order_id = o.id)
      """;

  static long sum(List<Map<String, Object>> rows) {
    return rows.stream().mapToLong(r -> ((Number) r.get("totalCents")).longValue()).sum();
  }
}
