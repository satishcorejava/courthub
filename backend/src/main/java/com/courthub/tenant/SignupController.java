package com.courthub.tenant;

import static com.courthub.common.Rows.camel;
import static com.courthub.common.Rows.obj;

import com.courthub.auth.Auth;
import com.courthub.auth.JwtService;
import com.courthub.common.ApiException;
import com.courthub.common.Check;
import jakarta.servlet.http.HttpServletRequest;
import java.util.Map;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

/**
 * Self-service sign-up: an owner creates their business, picks a plan and starts a free trial, then is signed in.
 * Only on the platform site, not on a business's own web address. The gateway rate-limits it per IP and turns
 * the returned token into the session cookie.
 */
@RestController
@RequestMapping("/api/signup")
public class SignupController {
  private final JdbcClient jdbc;
  private final TenantCreator creator;
  private final TenantService tenants;
  private final JwtService jwt;
  private final int trialDays;
  private final boolean enabled;
  private final com.courthub.email.Mailer mailer;
  private final com.courthub.auth.TokenService tokens;

  public SignupController(JdbcClient jdbc, TenantCreator creator, TenantService tenants, JwtService jwt,
                          @Value("${courthub.trial-days:14}") int trialDays, @Value("${courthub.signup-enabled:true}") boolean enabled,
                          com.courthub.email.Mailer mailer, com.courthub.auth.TokenService tokens) {
    this.mailer = mailer;
    this.tokens = tokens;
    this.jdbc = jdbc;
    this.creator = creator;
    this.tenants = tenants;
    this.jwt = jwt;
    this.trialDays = trialDays;
    this.enabled = enabled;
  }

  private void guard(HttpServletRequest req) {
    if (Auth.site(req) != null) throw ApiException.notFound("Page");
    if (!enabled) throw new ApiException(403, "Sign-up is closed. Please contact us to get started.", "SIGNUP_CLOSED");
  }

  @GetMapping("/plans")
  public Map<String, Object> plans(HttpServletRequest req) {
    guard(req);
    return obj("plans", camel(jdbc.sql("SELECT id, name, price_cents, currency, max_stalls, notifications, white_label, features, audience FROM plans WHERE on_sale ORDER BY sort")
        .query().listOfRows()), "trialDays", trialDays);
  }

  @GetMapping("/check")
  public Map<String, Object> check(@RequestParam(required = false) String slug, HttpServletRequest req) {
    guard(req);
    try {
      return obj("available", true, "slug", creator.checkSlug(slug));
    } catch (ApiException e) {
      return obj("available", false, "reason", e.getMessage());
    }
  }

  @PostMapping
  @ResponseStatus(HttpStatus.CREATED)
  public Map<String, Object> signup(@RequestBody(required = false) Map<String, Object> body, HttpServletRequest req) {
    guard(req);
    Map<String, Object> b = Check.body(body);
    // Hidden field people never see; simple bots fill in every field.
    if (b.get("website") instanceof String s && !s.isBlank()) throw new ApiException(400, "Could not create your account", "REJECTED");
    var created = creator.create(obj("businessType", b.getOrDefault("businessType", "food_court"), "name", b.get("name"), "slug", b.get("slug"),
        "location", b.get("location"), "planId", b.get("planId"), "adminName", b.get("ownerName"), "adminEmail", b.get("email"),
        "adminPassword", b.get("password")), "self", trialDays);
    // Self sign-ups confirm their email (the account works straight away; the dashboard shows a reminder).
    jdbc.sql("UPDATE users SET email_verified_at = NULL WHERE id = ?").param(created.user().id()).update();
    String token = tokens.create(created.user().id(), "verify_email", java.time.Duration.ofDays(2));
    mailer.send("welcome", created.user().email(), obj("name", created.user().name(), "tenantName", created.tenant().name(),
        "trialDays", trialDays, "link", mailer.link("verify/" + token)), created.tenant().id(), null);
    return obj("user", created.user().out(), "tenant", tenants.tenantOut(created.tenant()),
        "token", jwt.issue(created.user(), java.time.Instant.now().getEpochSecond()), "maxAgeSeconds", jwt.sessionSeconds());
  }
}
