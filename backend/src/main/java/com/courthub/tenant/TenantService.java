package com.courthub.tenant;

import com.courthub.common.ApiException;
import com.courthub.config.AppProperties;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;

@Service
public class TenantService {
  private final JdbcClient jdbc;
  private final AppProperties props;
  private final String platformHost;

  public TenantService(JdbcClient jdbc, AppProperties props) {
    this.jdbc = jdbc;
    this.props = props;
    this.platformHost = hostOf(props.publicUrl());
  }

  private static String hostOf(String url) {
    try {
      String h = java.net.URI.create(url == null ? "" : url.trim()).getHost();
      return h == null ? "" : h.toLowerCase(java.util.Locale.ROOT);
    } catch (IllegalArgumentException e) {
      return "";
    }
  }

  /**
   * Addresses no business may take as its own: CourtHub's address, anything under it, and the domain it sits on (with
   * app.courthub.com: courthub.com and everything under that). On a reachable server also names that only work locally.
   */
  public boolean reservedHost(String host) {
    if (platformHost.isEmpty()) return false;
    if (host.equals(platformHost)) return true;
    if (com.courthub.auth.PlatformSetup.isLocal(props.publicUrl())) return false; // development: sindus.localhost and the like
    String base = platformHost.replaceFirst("^(www|app|my|order|orders|portal|admin|console)\\.(?=[^.]+\\.)", "");
    return host.equals(base) || host.endsWith("." + base) || platformHost.endsWith("." + host)
        || host.equals("localhost") || host.endsWith(".localhost") || host.endsWith(".test") || host.endsWith(".local") || host.endsWith(".internal");
  }

  public Optional<TenantRow> byId(UUID id) {
    return jdbc.sql("SELECT * FROM tenants WHERE id = ?").param(id).query(TenantRow.class).optional();
  }

  public Optional<TenantRow> bySlug(String slug) {
    return jdbc.sql("SELECT * FROM tenants WHERE slug = ?").param(slug).query(TenantRow.class).optional();
  }

  public Optional<TenantRow> byDomain(String host) {
    // CourtHub's own address never belongs to a business, whatever is stored.
    if (host == null || host.isBlank() || host.equalsIgnoreCase(platformHost)) return Optional.empty();
    return jdbc.sql("SELECT * FROM tenants WHERE custom_domain = ?").param(host.toLowerCase()).query(TenantRow.class).optional();
  }

  public List<TenantRow> activeTenants() {
    return jdbc.sql("SELECT * FROM tenants WHERE status = 'active' ORDER BY name").query(TenantRow.class).list();
  }

  /** The business shown at a public URL, honouring a branded site (only its own business is visible there). */
  public TenantRow court(String slug, TenantRow siteTenant) {
    TenantRow t = bySlug(slug).orElseThrow(() -> ApiException.notFound("Food court"));
    if (siteTenant != null && !siteTenant.id().equals(t.id())) throw ApiException.notFound("Food court");
    if (!t.active()) throw new ApiException(403, "This food court is temporarily unavailable", "SUSPENDED");
    return t;
  }

  public boolean whiteLabel(TenantRow t) {
    return has(t.id(), "white_label");
  }

  /** Is a plan feature or add-on on for this business? (See billing.Features.) */
  public boolean has(java.util.UUID tenantId, String feature) {
    return Boolean.TRUE.equals(jdbc.sql("SELECT has_feature(?, ?)").params(tenantId, feature).query(Boolean.class).single());
  }

  /** The extra menu languages guests can switch to: none without the Menu languages add-on. */
  public java.util.List<String> langs(TenantRow t) {
    return has(t.id(), "menu_languages") ? com.courthub.menu.MenuLanguages.parse(t.menuLanguages()) : java.util.List.of();
  }

  /** Sellable features that are on for this business, for the staff app to lock or show screens. */
  public java.util.List<String> featuresOn(java.util.UUID tenantId) {
    return jdbc.sql("SELECT key FROM features f WHERE has_feature(?, f.key) ORDER BY sort").param(tenantId).query(String.class).list();
  }

  /** Payment methods customers can choose (card/UPI need Razorpay, or the development simulator). */
  public List<String> paymentMethods(TenantRow t) {
    boolean online = (t.razorpayKeyId() != null && !t.razorpayKeyId().isBlank()) || props.mockPayments();
    return online ? List.of("upi", "card", "cash") : List.of("cash");
  }

  /** How bills are taxed: printed on every bill, and needed by carts to show the right totals. */
  public Map<String, Object> taxOut(java.util.UUID tenantId) {
    return com.courthub.common.Rows.camel(jdbc.sql("""
        SELECT tax_mode, gstin, legal_name, prices_include_tax, service_charge_bp, round_off FROM tenants WHERE id = ?""")
        .param(tenantId).query().singleRow());
  }

  public Map<String, Object> publicOut(TenantRow t) {
    Map<String, Object> m = new LinkedHashMap<>();
    m.put("slug", t.slug());
    m.put("name", t.name());
    m.put("location", t.location());
    m.put("taxRateBp", t.taxRateBp());
    m.putAll(taxOut(t.id()));
    m.put("currency", t.currency());
    m.put("businessType", t.businessType());
    m.put("tagline", t.tagline());
    m.put("logo", t.logoData());
    m.put("coverUrl", coverUrl(t));
    m.put("color", t.brandColor());
    m.put("menuLanguages", langs(t));
    m.put("kiosk", has(t.id(), "kiosk"));
    return m;
  }

  /** The public, cacheable link to the business's cover photo, or null when it has none. */
  public String coverUrl(TenantRow t) {
    return jdbc.sql("SELECT version FROM tenant_covers WHERE tenant_id = ?").param(t.id()).query(Long.class).optional()
        .map(v -> "/api/public/courts/" + t.slug() + "/cover?v=" + v).orElse(null);
  }

  public Map<String, Object> brandOut(TenantRow t) {
    Map<String, Object> m = new LinkedHashMap<>();
    m.put("slug", t.slug());
    m.put("name", t.name());
    m.put("location", t.location());
    m.put("businessType", t.businessType());
    m.put("color", t.brandColor());
    m.put("logo", t.logoData());
    m.put("coverUrl", coverUrl(t));
    m.put("tagline", t.tagline());
    m.put("whiteLabel", whiteLabel(t));
    return m;
  }

  /** What a signed-in owner or staff member sees about their own business. */
  public Map<String, Object> tenantOut(TenantRow t) {
    Map<String, Object> m = new LinkedHashMap<>();
    m.put("id", t.id());
    m.put("slug", t.slug());
    m.put("name", t.name());
    m.put("location", t.location());
    m.put("planId", t.planId());
    m.put("status", t.status());
    m.put("businessType", t.businessType());
    m.put("taxRateBp", t.taxRateBp());
    m.putAll(taxOut(t.id()));
    m.put("currency", t.currency());
    m.put("phoneCountryCode", t.phoneCountryCode());
    m.put("brandColor", t.brandColor());
    m.put("logo", t.logoData());
    m.put("coverUrl", coverUrl(t));
    m.put("tagline", t.tagline());
    m.put("customDomain", t.customDomain() == null ? "" : t.customDomain());
    m.put("trialEndsAt", t.trialEndsAt());
    m.put("billingStatus", t.billingStatus());
    m.put("menuLanguages", langs(t));
    // Table service (floor plan, waiters, QR at the table): on by default for restaurants.
    m.put("features", featuresOn(t.id()));
    m.put("tableService", jdbc.sql("SELECT COALESCE(table_service, business_type = 'restaurant') AND has_feature(id, 'table_service') FROM tenants WHERE id = ?")
        .param(t.id()).query(Boolean.class).single());
    m.put("upiId", t.upiId() == null ? "" : t.upiId());
    m.put("createdAt", t.createdAt());
    return m;
  }
}
