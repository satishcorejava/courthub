package com.courthub.auth;

import static com.courthub.common.Rows.obj;

import com.courthub.common.ApiException;
import com.courthub.common.Check;
import com.courthub.orders.OrderService;
import jakarta.servlet.http.HttpServletRequest;
import java.util.Map;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

/** Platform only: who the platform owners are, inviting one, switching one off or on. */
@RestController
public class PlatformOwnersController {
  private final PlatformOwners owners;

  public PlatformOwnersController(PlatformOwners owners) {
    this.owners = owners;
  }

  private Map<String, Object> view(Auth.CurrentUser cu) {
    return obj("owners", owners.list(), "me", cu.user().id(), "minLength", PasswordPolicy.PLATFORM_MIN,
        "inviteHours", PlatformOwners.INVITE_TTL.toHours());
  }

  @GetMapping("/api/platform/owners")
  public Map<String, Object> list(HttpServletRequest req) {
    return view(Auth.require(req, "platform_admin"));
  }

  /** {name, email}: they get an email to choose their own password. */
  @PostMapping("/api/platform/owners")
  @ResponseStatus(HttpStatus.CREATED)
  public Map<String, Object> invite(@RequestBody(required = false) Map<String, Object> body, HttpServletRequest req) {
    var cu = Auth.require(req, "platform_admin");
    Map<String, Object> b = Check.body(body);
    owners.invite(b.get("name"), b.get("email"), cu.user().email());
    return view(cu);
  }

  @PostMapping("/api/platform/owners/{id}/resend")
  public Map<String, Object> resend(@PathVariable String id, HttpServletRequest req) {
    var cu = Auth.require(req, "platform_admin");
    owners.resend(uuid(id), cu.user().email());
    return view(cu);
  }

  /** {active: true|false}. */
  @PostMapping("/api/platform/owners/{id}/active")
  public Map<String, Object> active(@PathVariable String id, @RequestBody(required = false) Map<String, Object> body, HttpServletRequest req) {
    var cu = Auth.require(req, "platform_admin");
    owners.setActive(uuid(id), Check.bool(Check.body(body).get("active"), "active"), cu.user());
    return view(cu);
  }

  @PostMapping("/api/platform/owners/{id}/reset-two-factor")
  public Map<String, Object> resetTwoFactor(@PathVariable String id, HttpServletRequest req) {
    var cu = Auth.require(req, "platform_admin");
    owners.resetTwoFactor(uuid(id), cu.user());
    return view(cu);
  }

  private static UUID uuid(String id) {
    UUID u = OrderService.parseUuid(id);
    if (u == null) throw ApiException.notFound("Platform owner");
    return u;
  }
}
