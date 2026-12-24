package com.courthub.auth;

import static com.courthub.common.Rows.obj;

import com.courthub.common.ApiException;
import com.courthub.common.Check;
import com.courthub.orders.OrderService;
import jakarta.servlet.http.HttpServletRequest;
import java.time.Instant;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * Two-factor sign-in for platform owners.
 * <ul>
 *   <li>Second step of signing in (no session yet, a 5-minute mfaToken from /login or /reset): /passkey-options, /verify.</li>
 *   <li>Setting it up and managing it (signed in): status, authenticator app, passkeys, recovery codes. Once two-factor
 *   is on, changing these needs it confirmed in the last 15 minutes.</li>
 *   <li>Confirming it's you before a platform change: /confirm/options, /confirm.</li>
 * </ul>
 * Endpoints that return a "token" are passed through the gateway, which moves it into the session cookie.
 */
@RestController
@RequestMapping("/api/auth/mfa")
public class MfaController {
  private final TwoFactor tf;
  private final TokenService tokens;
  private final LoginGuard guard;
  private final AuthController auth;
  private final JdbcClient jdbc;

  public MfaController(TwoFactor tf, TokenService tokens, LoginGuard guard, AuthController auth, JdbcClient jdbc) {
    this.tf = tf;
    this.tokens = tokens;
    this.guard = guard;
    this.auth = auth;
    this.jdbc = jdbc;
  }

  private static long now() {
    return Instant.now().getEpochSecond();
  }

  private UserRow fresh(UUID id) {
    return jdbc.sql("SELECT * FROM users WHERE id = ?").param(id).query(UserRow.class).single();
  }

  /** A platform owner (who must use two-factor) or a business owner or manager (who may); it may not be set up yet. */
  private static Auth.CurrentUser owner(HttpServletRequest req) {
    Auth.CurrentUser cu = Auth.require(req);
    if (!cu.user().canUseTwoFactor()) throw ApiException.forbidden();
    return cu;
  }

  /**
   * Changing methods needs a recent confirmation. The one exception is a new platform owner's first method: they can do
   * nothing else until it is added.
   */
  private static void canChange(HttpServletRequest req, Auth.CurrentUser cu) {
    if (cu.user().mfaEnabledAt() != null || !cu.is("platform_admin")) Auth.requireFresh(req);
  }

  // ---------- Second step of signing in ----------

  @PostMapping("/passkey-options")
  public Map<String, Object> loginOptions(@RequestBody(required = false) Map<String, Object> body) {
    UserRow u = tokens.peek(Check.body(body).get("mfaToken"), "mfa_login");
    guard.checkNotLocked(u);
    return tf.passkeyGetOptions(u, "login");
  }

  /** {mfaToken, method: passkey|totp|recovery, code | credential}: the session starts here. */
  @PostMapping("/verify")
  public Map<String, Object> verify(@RequestBody(required = false) Map<String, Object> body) {
    Map<String, Object> b = Check.body(body);
    UserRow u = tokens.peek(b.get("mfaToken"), "mfa_login");
    tf.verify(u, b, "login");
    tokens.consume(b.get("mfaToken"), "mfa_login");
    guard.succeeded(u);
    Map<String, Object> out = new HashMap<>(auth.session(fresh(u.id()), now(), null));
    out.put("recoveryLeft", tf.status(u.id()).get("recoveryLeft"));
    return out;
  }

  // ---------- Confirming it's you ----------

  @PostMapping("/confirm/options")
  public Map<String, Object> confirmOptions(HttpServletRequest req) {
    Auth.CurrentUser cu = owner(req);
    return tf.passkeyGetOptions(cu.user(), "confirm");
  }

  /** {method, code | credential}, or {method: password, password} without two-factor: renews this session's two-factor time, for the next 15 minutes of changes. */
  @PostMapping("/confirm")
  public Map<String, Object> confirm(@RequestBody(required = false) Map<String, Object> body, HttpServletRequest req) {
    Auth.CurrentUser cu = owner(req);
    Map<String, Object> b = Check.body(body);
    if (cu.user().mfaEnabledAt() != null) {
      tf.verify(cu.user(), b, "confirm");
    } else if (cu.is("platform_admin")) {
      throw new ApiException(403, "Set up two-factor sign-in first.", "MFA_SETUP_REQUIRED");
    } else {
      auth.checkPassword(cu.user(), Check.str(b.get("password"), "Password", 200), "That password is not right");
    }
    jdbc.sql("UPDATE users SET failed_logins = 0 WHERE id = ?").param(cu.user().id()).update();
    return auth.session(cu.user(), now(), Auth.sessionId(req));
  }

  // ---------- Setting up and managing ----------

  @GetMapping
  public Map<String, Object> status(HttpServletRequest req) {
    Auth.CurrentUser cu = owner(req);
    Map<String, Object> out = new HashMap<>(tf.status(cu.user().id()));
    out.put("fresh", Auth.fresh(req));
    return out;
  }

  @PostMapping("/totp/start")
  public Map<String, Object> totpStart(HttpServletRequest req) {
    Auth.CurrentUser cu = owner(req);
    canChange(req, cu);
    return tf.totpStart(cu.user());
  }

  /** {code}: adds the app. When this turned two-factor on, the reply has the recovery codes and a new session. */
  @PostMapping("/totp/confirm")
  public Map<String, Object> totpConfirm(@RequestBody(required = false) Map<String, Object> body, HttpServletRequest req) {
    Auth.CurrentUser cu = owner(req);
    canChange(req, cu);
    return added(req, cu, tf.totpConfirm(cu.user(), Check.body(body).get("code")));
  }

  @DeleteMapping("/totp")
  public Map<String, Object> totpRemove(HttpServletRequest req) {
    Auth.CurrentUser cu = owner(req);
    Auth.requireFresh(req);
    tf.totpRemove(cu.user());
    return tf.status(cu.user().id());
  }

  @PostMapping("/passkey/options")
  public Map<String, Object> passkeyOptions(HttpServletRequest req) {
    Auth.CurrentUser cu = owner(req);
    canChange(req, cu);
    return tf.passkeyCreateOptions(cu.user());
  }

  /** {name, credential}: adds a passkey (same reply as /totp/confirm). */
  @PostMapping("/passkey/finish")
  public Map<String, Object> passkeyFinish(@RequestBody(required = false) Map<String, Object> body, HttpServletRequest req) {
    Auth.CurrentUser cu = owner(req);
    canChange(req, cu);
    Map<String, Object> b = Check.body(body);
    return added(req, cu, tf.passkeyRegister(cu.user(), b.get("name"), b.get("credential")));
  }

  @DeleteMapping("/passkeys/{id}")
  public Map<String, Object> passkeyRemove(@PathVariable String id, HttpServletRequest req) {
    Auth.CurrentUser cu = owner(req);
    Auth.requireFresh(req);
    UUID pid = OrderService.parseUuid(id);
    if (pid == null) throw ApiException.notFound("Passkey");
    tf.passkeyRemove(cu.user(), pid);
    return tf.status(cu.user().id());
  }

  @PostMapping("/recovery-codes")
  public Map<String, Object> recoveryCodes(HttpServletRequest req) {
    Auth.CurrentUser cu = owner(req);
    if (cu.user().mfaEnabledAt() == null) throw new ApiException(403, "Set up two-factor sign-in first.", "MFA_SETUP_REQUIRED");
    Auth.requireFresh(req);
    return obj("recoveryCodes", tf.newRecoveryCodes(cu.user(), true), "status", tf.status(cu.user().id()));
  }

  /**
   * After adding a method. Turning two-factor on ends every other session, so this one gets a new token (with
   * two-factor just confirmed by adding the method); otherwise it keeps its token.
   */
  private Map<String, Object> added(HttpServletRequest req, Auth.CurrentUser cu, List<String> recoveryCodes) {
    Map<String, Object> out = new HashMap<>();
    if (recoveryCodes != null) {
      guard.succeeded(cu.user());
      out.putAll(auth.session(fresh(cu.user().id()), now(), null));
      out.put("recoveryCodes", recoveryCodes);
    }
    out.put("status", tf.status(cu.user().id()));
    return out;
  }
}
