package com.courthub.tax;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;

/**
 * Works out every bill's totals: tax per item rate (GST: shown as CGST + SGST halves), prices with or without tax,
 * discount spread over the rates, service charge on table bills, packaging on parcels, and round-off to the rupee.
 * The browser has the same calculation (frontend/src/bill.js) for carts; the server's figures are the ones charged.
 */
@Service
public class TaxService {
  private final JdbcClient jdbc;
  private final ObjectMapper json;

  public TaxService(JdbcClient jdbc, ObjectMapper json) {
    this.jdbc = jdbc;
    this.json = json;
  }

  public record Settings(String taxMode, String gstin, String legalName, boolean pricesIncludeTax, int taxRateBp, int serviceChargeBp,
                         boolean roundOff) {}

  /** amountCents: unit price × quantity, as on the menu. */
  public record LineIn(long amountCents, int rateBp) {}

  public record Rate(int rateBp, long taxableCents, long taxCents) {}

  public record Result(long subtotal, long discount, long serviceCharge, long packaging, long tax, long roundOff, long total, List<Rate> rates) {}

  public Settings settings(UUID tenantId) {
    return jdbc.sql("""
        SELECT tax_mode, gstin, legal_name, prices_include_tax, tax_rate_bp, service_charge_bp, round_off FROM tenants WHERE id = ?""")
        .param(tenantId).query(Settings.class).single();
  }

  /**
   * The calculation. Discount comes off the food, shared across the rates in proportion. Service charge is a share of the
   * food after discount. Packaging and service charge are taxed at the business's usual rate. With prices that include
   * tax, everything charged includes its tax and the tax lines only show how much of it is tax.
   */
  public static Result compute(Settings s, List<LineIn> lines, long discount, boolean serviceCharge, long packaging) {
    long subtotal = lines.stream().mapToLong(LineIn::amountCents).sum();
    discount = Math.max(0, Math.min(discount, subtotal));
    TreeMap<Integer, Long> gross = new TreeMap<>();
    for (LineIn l : lines) gross.merge(l.rateBp(), l.amountCents(), Long::sum);
    // Share the discount out; the largest rate takes what rounding leaves over.
    long left = discount;
    List<Integer> keys = new ArrayList<>(gross.keySet());
    for (int i = 0; i < keys.size(); i++) {
      int r = keys.get(i);
      long share = i == keys.size() - 1 ? left : subtotal == 0 ? 0 : discount * gross.get(r) / subtotal;
      gross.put(r, gross.get(r) - share);
      left -= share;
    }
    long sc = serviceCharge && s.serviceChargeBp() > 0 ? Math.round((subtotal - discount) * s.serviceChargeBp() / 10000.0) : 0;
    if (sc + packaging > 0) gross.merge(s.taxRateBp(), sc + packaging, Long::sum);

    List<Rate> rates = new ArrayList<>();
    long tax = 0, charged = 0;
    for (var e : gross.entrySet()) {
      int r = e.getKey();
      long g = e.getValue();
      if (g == 0) continue;
      long taxable, t;
      if (s.pricesIncludeTax()) {
        taxable = Math.round(g * 10000.0 / (10000 + r));
        t = g - taxable;
      } else {
        taxable = g;
        t = Math.round(g * r / 10000.0);
      }
      rates.add(new Rate(r, taxable, t));
      tax += t;
      charged += taxable + t;
    }
    long roundOff = s.roundOff() ? Math.round(charged / 100.0) * 100 - charged : 0;
    return new Result(subtotal, discount, sc, packaging, tax, roundOff, charged + roundOff, rates);
  }

  /**
   * Re-prices an order from its lines (a table's held guest rounds are left out) and saves the totals. Returns the total.
   * Service charge applies to table bills; packaging to parcels and online pickup orders.
   */
  public long recompute(UUID tenantId, UUID orderId) {
    Settings s = settings(tenantId);
    record L(Long amount, Integer rate, Long packaging) {}
    List<L> rows = jdbc.sql("""
        SELECT ol.unit_price_cents * ol.qty AS amount, COALESCE(ol.tax_rate_bp, ?) AS rate, ol.packaging_cents * ol.qty AS packaging
        FROM order_lines ol JOIN order_tickets tk ON tk.id = ol.ticket_id WHERE tk.order_id = ? AND NOT tk.held""")
        .params(s.taxRateBp(), orderId).query(L.class).list();
    record O(String source, Boolean parcel, Long discountCents) {}
    O o = jdbc.sql("SELECT source, parcel, discount_cents FROM orders WHERE id = ?").param(orderId).query(O.class).single();
    boolean packed = Boolean.TRUE.equals(o.parcel()) || "online".equals(o.source());
    long packaging = packed ? rows.stream().mapToLong(L::packaging).sum() : 0;
    Result r = compute(s, rows.stream().map(l -> new LineIn(l.amount(), l.rate())).toList(), o.discountCents() == null ? 0 : o.discountCents(),
        "table".equals(o.source()), packaging);
    jdbc.sql("""
        UPDATE orders SET subtotal_cents = ?, discount_cents = ?, service_charge_cents = ?, packaging_cents = ?, tax_cents = ?,
                          round_off_cents = ?, total_cents = ?, taxes = ?::jsonb WHERE id = ?""")
        .params(r.subtotal(), r.discount(), r.serviceCharge(), r.packaging(), r.tax(), r.roundOff(), r.total(), taxesJson(s, r), orderId).update();
    return r.total();
  }

  private String taxesJson(Settings s, Result r) {
    Map<String, Object> m = new LinkedHashMap<>();
    m.put("mode", s.taxMode());
    m.put("inclusive", s.pricesIncludeTax());
    if ("gst".equals(s.taxMode())) {
      m.put("gstin", s.gstin());
      m.put("legalName", s.legalName());
    }
    m.put("rates", r.rates());
    try {
      return json.writeValueAsString(m);
    } catch (JsonProcessingException e) {
      throw new IllegalStateException(e);
    }
  }

  /** A GSTIN: 2-digit state code, PAN (5 letters, 4 digits, 1 letter), entity number, 'Z', check character. */
  public static boolean validGstin(String g) {
    if (g == null || !g.matches("^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$")) return false;
    String chars = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
    int sum = 0;
    for (int i = 0; i < 14; i++) {
      int v = chars.indexOf(g.charAt(i)) * (i % 2 == 0 ? 1 : 2);
      sum += v / 36 + v % 36;
    }
    return chars.charAt((36 - sum % 36) % 36) == g.charAt(14);
  }
}
