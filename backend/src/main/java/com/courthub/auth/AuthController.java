package com.courthub.auth;

import static com.courthub.common.Rows.obj;

import com.courthub.common.ApiException;
import com.courthub.common.Check;
import com.courthub.email.Mailer;
import com.courthub.tenant.TenantRow;
import com.courthub.tenant.TenantService;
import jakarta.servlet.http.HttpServletRequest;
import java.time.Duration;
import java.time.OffsetDateTime;
import java.util.HashMap;
import java.util.Map;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * Sign-in and account security. Endpoints that sign the user in return a token; the Express gateway moves it into
 * an HttpOnly cookie and never shows it to page scripts. The gateway also rate-limits these endpoints.
 */
@RestController
@RequestMapping("/api/auth")
public class AuthController {
  private final JdbcClient jdbc;
  private final PasswordEncoder passwords;
  private final JwtService jwt;
  private final TenantService tenants;
  private final TokenService tokens;
  private final Mailer mailer;
  private final com.courthub.billing.BillingService billing;
  private final LoginGuard guard;
  private final TwoFactor twoFactor;
  // Compared against when the email is unknown, so failed sign-ins take the same time either way.
  private final String dummyHash;

  public AuthController(JdbcClient jdbc, PasswordEncoder passwords, JwtService jwt, TenantService tenants, TokenService tokens, Mailer mailer,
                        com.courthub.billing.BillingService billing, LoginGuard guard, TwoFactor twoFactor) {
    this.billing = billing;
    this.guard = guard;
    this.twoFactor = twoFactor;
    this.jdbc = jdbc;
    this.passwords = passwords;
    this.jwt = jwt;
    this.tenants = tenants;
    this.tokens = tokens;
    this.mailer = mailer;
    this.dummyHash = passwords.encode("not-a-real-password");
  }

  private UserRow user(java.util.UUID id) {
    return jdbc.sql("SELECT * FROM users WHERE id = ?").param(id).query(UserRow.class).single();
  }

  /**
   * Signed in with a password only. For a business account that counts as having just confirmed it is them; a platform
   * owner's confirmation is always two-factor.
   */
  private Map<String, Object> session(UserRow u) {
    return session(u, "platform_admin".equals(u.role()) ? null : java.time.Instant.now().getEpochSecond(), null);
  }

  /** A signed-in session: when they last confirmed it is them, and the session's id if this renews one. Starts a platform owner's idle clock. */
  public Map<String, Object> session(UserRow u, Long confirmedAt, String sessionId) {
    if ("platform_admin".equals(u.role())) jdbc.sql("UPDATE users SET last_seen_at = now() WHERE id = ?").param(u.id()).update();
    return obj("user", u.out(), "token", jwt.issue(u, confirmedAt, sessionId), "maxAgeSeconds", jwt.sessionSeconds(u));
  }

  /**
   * The password was right but this account has two-factor on: no session yet, only a 5-minute token for the
   * second step (POST /api/auth/mfa/verify).
   */
  private Map<String, Object> secondStep(UserRow u) {
    tokens.revoke(u.id(), "mfa_login");
    return obj("mfaRequired", true, "mfaToken", tokens.create(u.id(), "mfa_login", Duration.ofMinutes(5)), "methods", twoFactor.methods(u.id()),
        "name", u.name());
  }

  /** New password, every other session ended (token version bumped), security email sent. */
  private UserRow setPassword(UserRow u, String pw) {
    jdbc.sql("""
        UPDATE users SET password_hash = ?, token_version = token_version + 1, email_verified_at = COALESCE(email_verified_at, now()),
          failed_logins = 0, locked_until = NULL WHERE id = ?""")
        .params(passwords.encode(pw), u.id()).update();
    tokens.revoke(u.id(), "reset_password");
    mailer.send("password_changed", u.email(), obj("name", u.name(), "at", OffsetDateTime.now()), u.tenantId(), null);
    return user(u.id());
  }

  @PostMapping("/login")
  public Map<String, Object> login(@RequestBody(required = false) Map<String, Object> body, HttpServletRequest req) {
    Map<String, Object> b = Check.body(body);
    String email = Check.email(b.get("email"));
    String pw = Check.str(b.get("password"), "Password", 200);
    UserRow u = jdbc.sql("SELECT * FROM users WHERE lower(email) = ?").param(email).query(UserRow.class).optional().orElse(null);
    boolean platform = u != null && "platform_admin".equals(u.role());
    if (u != null && guard.lockedUntil(u) != null) {
      // The usual answer, in the usual time, so a lock does not reveal which emails have accounts. They have been emailed.
      passwords.matches(pw, dummyHash);
      throw wrong();
    }
    boolean ok = passwords.matches(pw, u == null ? dummyHash : u.passwordHash());
    TenantRow site = Auth.site(req);
    // The platform console's own sign-in only takes platform owners; anyone else gets the usual answer, which gives nothing away.
    if ("console".equals(b.get("area")) && !platform) throw wrong();
    if (!ok || u == null || !Boolean.TRUE.equals(u.isActive()) || (site != null && !site.id().equals(u.tenantId()))) {
      if (!ok && u != null && Boolean.TRUE.equals(u.isActive())) guard.failed(u);
      throw wrong();
    }
    if (u.tenantId() != null && !tenants.byId(u.tenantId()).map(TenantRow::active).orElse(false)) {
      throw new ApiException(403, "This food court account is suspended. Contact the platform administrator.", "SUSPENDED");
    }
    if (u.mfaEnabledAt() != null) return secondStep(u);
    guard.succeeded(u);
    return session(u);
  }

  private static ApiException wrong() {
    return new ApiException(401, "Wrong email or password", "BAD_CREDENTIALS");
  }

  /** Ends this session on the server too, so a copy of its cookie stops working. Other devices stay signed in. */
  @PostMapping("/logout")
  public Map<String, Object> logout(HttpServletRequest req) {
    String id = Auth.sessionId(req);
    if (Auth.optional(req) != null && !id.isEmpty()) {
      jdbc.sql("INSERT INTO ended_sessions (id, expires_at) VALUES (?, ?) ON CONFLICT DO NOTHING")
          .params(id, OffsetDateTime.now().plusSeconds(jwt.sessionSeconds())).update();
    }
    return obj("ok", true);
  }

  /** An ended session is only worth remembering until its token would have run out anyway. */
  @org.springframework.scheduling.annotation.Scheduled(fixedRate = 3_600_000, initialDelay = 60_000)
  public void forgetEndedSessions() {
    jdbc.sql("DELETE FROM ended_sessions WHERE expires_at < now()").update();
  }

  /**
   * Who is signed in. Signed out is a normal answer ({"signedIn": false}), not a 401, because every page asks this on load
   * and browsers log each 401 as an error. A session that has ended (password changed, account removed, expired)
   * is flagged with X-Session-Ended so the gateway drops its cookie. A suspended business still gets its 403.
   */
  @GetMapping("/me")
  public Map<String, Object> me(HttpServletRequest req, jakarta.servlet.http.HttpServletResponse res) {
    boolean suspended = req.getAttribute(Auth.ERROR_ATTR) instanceof ApiException e && e.status() == 403;
    if (Auth.optional(req) == null && !suspended) {
      if (req.getHeader("Authorization") != null) res.setHeader("X-Session-Ended", "1");
      return obj("signedIn", false);
    }
    Auth.CurrentUser cu = Auth.require(req);
    Map<String, Object> out = new HashMap<>();
    out.put("signedIn", true);
    out.put("user", cu.user().out());
    out.put("tenant", cu.tenant() == null ? null : tenants.tenantOut(cu.tenant()));
    if (cu.tenant() != null) out.put("billing", billing.state(cu.tenant()));
    if (cu.user().canUseTwoFactor()) out.put("mfa", twoFactor.methods(cu.user().id()));
    if (cu.user().stallId() != null) {
      out.put("stall", jdbc.sql("SELECT id, name, emoji FROM stalls WHERE id = ?").param(cu.user().stallId()).query().singleRow());
    }
    return out;
  }

  /** Always answers the same way, so nobody can use it to find out which emails have accounts. */
  @PostMapping("/forgot")
  public Map<String, Object> forgot(@RequestBody(required = false) Map<String, Object> body, HttpServletRequest req) {
    String email = Check.email(Check.body(body).get("email"));
    UserRow u = jdbc.sql("SELECT * FROM users WHERE lower(email) = ? AND is_active").param(email).query(UserRow.class).optional().orElse(null);
    TenantRow site = Auth.site(req);
    if (u != null && (site == null || site.id().equals(u.tenantId()))) {
      // Platform owners' links are shorter-lived: their account can change every business.
      boolean platform = "platform_admin".equals(u.role());
      String token = tokens.create(u.id(), "reset_password", platform ? Duration.ofMinutes(30) : Duration.ofHours(1));
      Map<String, Object> d = new HashMap<>(obj("name", u.name(), "link", mailer.link("reset/" + token)));
      if (platform) d.put("minutes", 30);
      mailer.send("reset_password", u.email(), d, u.tenantId(), null);
    }
    return obj("ok", true);
  }

  /** Also used by the "Set my password" link in invitation emails. Signs the user in. */
  @PostMapping("/reset")
  @Transactional
  public Map<String, Object> reset(@RequestBody(required = false) Map<String, Object> body) {
    Map<String, Object> b = Check.body(body);
    UserRow who = tokens.peek(b.get("token"), "reset_password");
    String pw = PasswordPolicy.check(b.get("password"), who.role(), who.email()); // checked before the link is used up
    UserRow u = setPassword(tokens.consume(b.get("token"), "reset_password"), pw);
    // A reset link only proves access to the email inbox: anyone with two-factor on still needs their second step.
    if (u.mfaEnabledAt() != null) return secondStep(u);
    guard.succeeded(u);
    return session(u);
  }

  /** For the set-password page: whose link it is and how long the password must be. Does not use the link up. */
  @PostMapping("/reset/info")
  public Map<String, Object> resetInfo(@RequestBody(required = false) Map<String, Object> body) {
    UserRow who = tokens.peek(Check.body(body).get("token"), "reset_password");
    return obj("name", who.name(), "minLength", PasswordPolicy.min(who.role()), "platform", "platform_admin".equals(who.role()));
  }

  @PostMapping("/verify")
  public Map<String, Object> verify(@RequestBody(required = false) Map<String, Object> body) {
    UserRow u = tokens.consume(Check.body(body).get("token"), "verify_email");
    jdbc.sql("UPDATE users SET email_verified_at = COALESCE(email_verified_at, now()) WHERE id = ?").param(u.id()).update();
    return obj("ok", true, "email", u.email());
  }

  @PostMapping("/resend-verification")
  public Map<String, Object> resendVerification(HttpServletRequest req) {
    UserRow u = Auth.require(req).user();
    if (u.emailVerifiedAt() != null) throw ApiException.conflict("Your email is already confirmed", "ALREADY_VERIFIED");
    tokens.revoke(u.id(), "verify_email");
    String token = tokens.create(u.id(), "verify_email", Duration.ofDays(2));
    mailer.send("verify_email", u.email(), obj("name", u.name(), "link", mailer.link("verify/" + token)), u.tenantId(), null);
    return obj("ok", true);
  }

  /** Keeps this device signed in (new token) and signs out every other one. */
  @PostMapping("/change-password")
  @Transactional(noRollbackFor = ApiException.class)
  public Map<String, Object> changePassword(@RequestBody(required = false) Map<String, Object> body, HttpServletRequest req) {
    UserRow u = Auth.require(req).user();
    Map<String, Object> b = Check.body(body);
    String current = Check.str(b.get("currentPassword"), "Current password", 200);
    String pw = PasswordPolicy.check(b.get("newPassword"), u.role(), u.email());
    checkPassword(u, current, "Your current password is not right");
    return session(setPassword(u, pw), Auth.confirmedAt(req), null); // this device stays signed in as it was
  }

  /** The signed-in person's own password; wrong guesses count towards the lockout. */
  public void checkPassword(UserRow u, String given, String message) {
    guard.checkNotLocked(u);
    if (passwords.matches(given, u.passwordHash())) return;
    guard.failed(u);
    throw ApiException.bad(message);
  }
}
