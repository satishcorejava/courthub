package com.courthub.tenant;

import com.courthub.auth.Auth;
import jakarta.servlet.http.HttpServletRequest;
import java.util.Map;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;

/** Tells the browser whether it is on the platform site or on one business's own branded web address. */
@RestController
public class SiteController {
  private final TenantService tenants;

  public SiteController(TenantService tenants) {
    this.tenants = tenants;
  }

  @GetMapping("/api/site")
  public Map<String, Object> site(HttpServletRequest req) {
    TenantRow t = Auth.site(req);
    if (t == null) return Map.of("mode", "platform");
    return Map.of("mode", "tenant", "brand", tenants.brandOut(t), "active", t.active());
  }

  @GetMapping("/api/health")
  public Map<String, Object> health() {
    return Map.of("ok", true);
  }
}
