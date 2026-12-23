package com.courthub.billing;

import com.courthub.auth.Auth;
import com.courthub.common.ApiException;
import com.courthub.common.Check;
import com.courthub.orders.OrderService;
import com.courthub.tenant.TenantRow;
import com.courthub.tenant.TenantService;
import jakarta.servlet.http.HttpServletRequest;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

/** Platform only: edit plans and add-ons, and set one business's usage limits. */
@RestController
public class CatalogController {
  private final Catalog catalog;
  private final Limits limits;
  private final TenantService tenants;

  public CatalogController(Catalog catalog, Limits limits, TenantService tenants) {
    this.catalog = catalog;
    this.limits = limits;
    this.tenants = tenants;
  }

  @GetMapping("/api/platform/catalog")
  public Map<String, Object> view(HttpServletRequest req) {
    Auth.require(req, "platform_admin");
    return catalog.view();
  }

  /** What saving this plan would do, without saving. */
  @PostMapping("/api/platform/plans/{id}/preview")
  public Map<String, Object> preview(@PathVariable String id, @RequestBody(required = false) Map<String, Object> body, HttpServletRequest req) {
    Auth.require(req, "platform_admin");
    return catalog.preview(id, body);
  }

  @PutMapping("/api/platform/plans/{id}")
  public Map<String, Object> savePlan(@PathVariable String id, @RequestBody(required = false) Map<String, Object> body, HttpServletRequest req) {
    var cu = Auth.require(req, "platform_admin");
    return catalog.savePlan(id, body, cu.user().email());
  }

  @PostMapping("/api/platform/plans")
  @ResponseStatus(HttpStatus.CREATED)
  public Map<String, Object> createPlan(@RequestBody(required = false) Map<String, Object> body, HttpServletRequest req) {
    var cu = Auth.require(req, "platform_admin");
    return catalog.createPlan(body, cu.user().email());
  }

  @DeleteMapping("/api/platform/plans/{id}")
  public Map<String, Object> deletePlan(@PathVariable String id, HttpServletRequest req) {
    var cu = Auth.require(req, "platform_admin");
    return catalog.deletePlan(id, cu.user().email());
  }

  @PutMapping("/api/platform/features/{key}")
  public Map<String, Object> saveFeature(@PathVariable String key, @RequestBody(required = false) Map<String, Object> body, HttpServletRequest req) {
    var cu = Auth.require(req, "platform_admin");
    return catalog.saveFeature(key, body, cu.user().email());
  }

  /**
   * One business's own limit: {value: n} sets it, {unlimited: true} removes the limit, {reset: true} goes back to the
   * plan's. Optional note. Returns the business's usage.
   */
  @PutMapping("/api/platform/tenants/{id}/limits/{key}")
  public List<Map<String, Object>> setLimit(@PathVariable String id, @PathVariable String key, @RequestBody(required = false) Map<String, Object> body,
                                            HttpServletRequest req) {
    var cu = Auth.require(req, "platform_admin");
    UUID tid = OrderService.parseUuid(id);
    TenantRow t = tid == null ? null : tenants.byId(tid).orElse(null);
    if (t == null) throw ApiException.notFound("Business");
    Limits.Kind k = Limits.kind(key);
    Map<String, Object> b = Check.body(body);
    boolean reset = Boolean.TRUE.equals(b.get("reset"));
    boolean unlimited = Boolean.TRUE.equals(b.get("unlimited"));
    Integer value = reset || unlimited ? null
        : Check.integer(b.get("value"), k.label(), key.equals("staff") || key.equals("stalls") ? 1 : 0, key.equals("stalls") ? Limits.UNLIMITED_STALLS - 1 : 1_000_000);
    String note = Check.str(b.get("note"), "Note", 120, true).trim();
    limits.set(t, key, reset, value, note, cu.user().email());
    return limits.usage(tenants.byId(t.id()).orElseThrow());
  }
}
