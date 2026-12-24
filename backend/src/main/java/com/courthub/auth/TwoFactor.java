package com.courthub.auth;

import static com.courthub.common.Rows.camel;
import static com.courthub.common.Rows.obj;

import com.courthub.common.ApiException;
import com.courthub.common.SecretBox;
import com.courthub.config.AppProperties;
import com.courthub.email.Mailer;
import com.webauthn4j.WebAuthnManager;
import com.webauthn4j.converter.AttestedCredentialDataConverter;
import com.webauthn4j.converter.util.ObjectConverter;
import com.webauthn4j.credential.CredentialRecordImpl;
import com.webauthn4j.data.AuthenticationData;
import com.webauthn4j.data.AuthenticationParameters;
import com.webauthn4j.data.AuthenticationRequest;
import com.webauthn4j.data.PublicKeyCredentialParameters;
import com.webauthn4j.data.PublicKeyCredentialType;
import com.webauthn4j.data.RegistrationData;
import com.webauthn4j.data.RegistrationParameters;
import com.webauthn4j.data.RegistrationRequest;
import com.webauthn4j.data.attestation.authenticator.AttestedCredentialData;
import com.webauthn4j.data.attestation.statement.COSEAlgorithmIdentifier;
import com.webauthn4j.data.attestation.statement.NoneAttestationStatement;
import com.webauthn4j.data.client.Origin;
import com.webauthn4j.data.client.challenge.DefaultChallenge;
import com.webauthn4j.server.ServerProperty;
import java.net.URI;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.SecureRandom;
import java.time.Duration;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.Base64;
import java.util.HexFormat;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Two-factor sign-in: required for platform owners, optional for business owners and managers. Methods: passkeys (WebAuthn, checked with webauthn4j), an authenticator
 * app (TOTP, secret stored encrypted, each code usable once) and ten one-time recovery codes (stored hashed). Adding
 * the first method turns two-factor on: recovery codes are made, other sessions end, and the owner is emailed.
 * Every change to a method is emailed to the owner.
 */
@Service
public class TwoFactor {
  public static final int RECOVERY_CODES = 10;
  private static final SecureRandom RANDOM = new SecureRandom();
  private static final Base64.Encoder B64U = Base64.getUrlEncoder().withoutPadding();
  private static final Base64.Decoder B64U_DEC = Base64.getUrlDecoder();
  private static final List<PublicKeyCredentialParameters> ALGS = List.of(
      new PublicKeyCredentialParameters(PublicKeyCredentialType.PUBLIC_KEY, COSEAlgorithmIdentifier.ES256),
      new PublicKeyCredentialParameters(PublicKeyCredentialType.PUBLIC_KEY, COSEAlgorithmIdentifier.EdDSA),
      new PublicKeyCredentialParameters(PublicKeyCredentialType.PUBLIC_KEY, COSEAlgorithmIdentifier.RS256));

  private final JdbcClient jdbc;
  private final SecretBox box;
  private final Mailer mailer;
  private final LoginGuard guard;
  private final WebAuthnManager webauthn = WebAuthnManager.createNonStrictWebAuthnManager();
  private final AttestedCredentialDataConverter credentialData = new AttestedCredentialDataConverter(new ObjectConverter());
  private final Origin origin;
  private final String rpId;

  public TwoFactor(JdbcClient jdbc, SecretBox box, Mailer mailer, LoginGuard guard, AppProperties props) {
    this.jdbc = jdbc;
    this.box = box;
    this.mailer = mailer;
    this.guard = guard;
    URI u = URI.create(props.publicUrl());
    this.rpId = u.getHost();
    this.origin = new Origin(u.getScheme() + "://" + u.getHost() + (u.getPort() == -1 ? "" : ":" + u.getPort()));
  }

  record State(OffsetDateTime mfaEnabledAt, String totpSecret, String totpPending, Long totpLastStep) {}

  private State state(UUID userId) {
    return jdbc.sql("SELECT mfa_enabled_at, totp_secret, totp_pending, totp_last_step FROM users WHERE id = ?").param(userId).query(State.class).single();
  }

  private int passkeyCount(UUID userId) {
    return jdbc.sql("SELECT COUNT(*) FROM user_passkeys WHERE user_id = ?").param(userId).query(Integer.class).single();
  }

  public boolean enabled(UUID userId) {
    return state(userId).mfaEnabledAt() != null;
  }

  /** Which ways this person can confirm a sign-in (no secrets). */
  public Map<String, Object> methods(UUID userId) {
    State s = state(userId);
    return obj("passkey", passkeyCount(userId) > 0, "totp", s.totpSecret() != null, "recovery", recoveryLeft(userId) > 0);
  }

  public Map<String, Object> status(UUID userId) {
    State s = state(userId);
    return obj("enabled", s.mfaEnabledAt() != null, "enabledAt", s.mfaEnabledAt(), "totp", s.totpSecret() != null,
        "passkeys", camel(jdbc.sql("SELECT id, name, created_at, last_used_at FROM user_passkeys WHERE user_id = ? ORDER BY created_at")
            .param(userId).query().listOfRows()),
        "recoveryLeft", recoveryLeft(userId), "freshMinutes", Auth.FRESH_MINUTES);
  }

  private int recoveryLeft(UUID userId) {
    return jdbc.sql("SELECT COUNT(*) FROM recovery_codes WHERE user_id = ? AND used_at IS NULL").param(userId).query(Integer.class).single();
  }

  private void tell(UserRow u, String what) {
    mailer.send("two_factor_changed", u.email(), obj("name", u.name(), "what", what, "at", OffsetDateTime.now()), u.tenantId(), null);
  }

  // ---------- Authenticator app ----------

  /** Starts (or restarts) adding an authenticator app: the secret to scan, kept pending until a code confirms it. */
  public Map<String, Object> totpStart(UserRow u) {
    String secret = Totp.newSecret();
    jdbc.sql("UPDATE users SET totp_pending = ? WHERE id = ?").params(box.encrypt(secret), u.id()).update();
    return obj("secret", secret, "uri", Totp.uri(secret, u.email()));
  }

  /** Confirms the pending app with a code from it. Returns recovery codes when this turned two-factor on. */
  @Transactional
  public List<String> totpConfirm(UserRow u, Object code) {
    State s = state(u.id());
    if (s.totpPending() == null) throw ApiException.conflict("Start adding the app again", "NO_PENDING_APP");
    String secret = box.decrypt(s.totpPending());
    long step = Totp.match(secret, code instanceof String c ? c : null, Instant.now().getEpochSecond(), null);
    if (step < 0) throw new ApiException(400, "That code is not right. Check the time on your phone is set automatically, then try the newest code.", "BAD_CODE");
    jdbc.sql("UPDATE users SET totp_secret = totp_pending, totp_pending = NULL, totp_last_step = ? WHERE id = ?").params(step, u.id()).update();
    boolean replaced = s.totpSecret() != null;
    tell(u, replaced ? "Your authenticator app was replaced with a new one" : "An authenticator app was added for two-factor sign-in");
    return turnOn(u, s);
  }

  @Transactional
  public void totpRemove(UserRow u) {
    State s = state(u.id());
    if (s.totpSecret() == null) return;
    boolean last = passkeyCount(u.id()) == 0;
    if (last && "platform_admin".equals(u.role())) throw ApiException.conflict("Add a passkey first: platform owners need at least one way to confirm sign-in.", "LAST_METHOD");
    jdbc.sql("UPDATE users SET totp_secret = NULL, totp_pending = NULL, totp_last_step = NULL WHERE id = ?").param(u.id()).update();
    tell(u, "Your authenticator app was removed from two-factor sign-in");
    if (last) turnOff(u);
  }

  // ---------- Passkeys ----------

  private byte[] challenge(UUID userId, String purpose) {
    byte[] c = new byte[32];
    RANDOM.nextBytes(c);
    jdbc.sql("DELETE FROM webauthn_challenges WHERE user_id = ? AND (purpose = ? OR expires_at < now())").params(userId, purpose).update();
    jdbc.sql("INSERT INTO webauthn_challenges (id, user_id, purpose, challenge, expires_at) VALUES (?, ?, ?, ?, ?)")
        .params(UUID.randomUUID(), userId, purpose, c, OffsetDateTime.now().plus(Duration.ofMinutes(5))).update();
    return c;
  }

  /** Uses up the latest live challenge for this purpose (once). */
  private byte[] takeChallenge(UUID userId, String purpose) {
    record C(UUID id, byte[] challenge) {}
    C c = jdbc.sql("SELECT id, challenge FROM webauthn_challenges WHERE user_id = ? AND purpose = ? AND used_at IS NULL AND expires_at > now() ORDER BY expires_at DESC LIMIT 1")
        .params(userId, purpose).query(C.class).optional()
        .orElseThrow(() -> new ApiException(400, "That took too long. Please try again.", "CHALLENGE_EXPIRED"));
    if (jdbc.sql("UPDATE webauthn_challenges SET used_at = now() WHERE id = ? AND used_at IS NULL").param(c.id()).update() == 0) {
      throw new ApiException(400, "Please try again.", "CHALLENGE_EXPIRED");
    }
    return c.challenge();
  }

  private static byte[] uuidBytes(UUID id) {
    return ByteBuffer.allocate(16).putLong(id.getMostSignificantBits()).putLong(id.getLeastSignificantBits()).array();
  }

  private List<String> credentialIds(UUID userId) {
    return jdbc.sql("SELECT credential_id FROM user_passkeys WHERE user_id = ?").param(userId).query(String.class).list();
  }

  /** Options for navigator.credentials.create(): binary values as base64url. */
  public Map<String, Object> passkeyCreateOptions(UserRow u) {
    List<Map<String, Object>> exclude = new ArrayList<>();
    for (String id : credentialIds(u.id())) exclude.add(obj("type", "public-key", "id", id));
    return obj(
        "challenge", B64U.encodeToString(challenge(u.id(), "register")),
        "rp", obj("id", rpId, "name", "CourtHub"),
        "user", obj("id", B64U.encodeToString(uuidBytes(u.id())), "name", u.email(), "displayName", u.name()),
        "pubKeyCredParams", List.of(obj("type", "public-key", "alg", -7), obj("type", "public-key", "alg", -8), obj("type", "public-key", "alg", -257)),
        "excludeCredentials", exclude,
        "authenticatorSelection", obj("residentKey", "preferred", "userVerification", "required"),
        "attestation", "none",
        "timeout", 120000);
  }

  /** Options for navigator.credentials.get(), for signing in or confirming. */
  public Map<String, Object> passkeyGetOptions(UserRow u, String purpose) {
    List<Map<String, Object>> allow = new ArrayList<>();
    for (String id : credentialIds(u.id())) allow.add(obj("type", "public-key", "id", id));
    if (allow.isEmpty()) throw ApiException.conflict("No passkey is set up for this account", "NO_PASSKEY");
    return obj("challenge", B64U.encodeToString(challenge(u.id(), purpose)), "rpId", rpId, "allowCredentials", allow,
        "userVerification", "required", "timeout", 120000);
  }

  private static byte[] b64(Map<?, ?> m, String key) {
    if (!(m.get(key) instanceof String s) || s.isEmpty() || s.length() > 20000) throw ApiException.bad("The passkey reply is incomplete");
    try {
      return B64U_DEC.decode(s.replace('+', '-').replace('/', '_').replace("=", ""));
    } catch (IllegalArgumentException e) {
      throw ApiException.bad("The passkey reply is incomplete");
    }
  }

  /** Saves a new passkey from navigator.credentials.create(). Returns recovery codes when this turned two-factor on. */
  @Transactional
  public List<String> passkeyRegister(UserRow u, Object nameIn, Object credential) {
    if (!(credential instanceof Map<?, ?> c) || !(c.get("response") instanceof Map<?, ?> r)) throw ApiException.bad("The passkey reply is incomplete");
    String name = nameIn instanceof String s && !s.isBlank() ? s.trim() : "Passkey";
    if (name.length() > 60) name = name.substring(0, 60);
    byte[] challenge = takeChallenge(u.id(), "register");
    Set<String> transports = new HashSet<>();
    if (r.get("transports") instanceof List<?> l) for (Object t : l) if (t instanceof String ts && ts.length() < 30) transports.add(ts);
    RegistrationData data;
    try {
      data = webauthn.verify(new RegistrationRequest(b64(r, "attestationObject"), b64(r, "clientDataJSON"), transports),
          new RegistrationParameters(new ServerProperty(origin, rpId, new DefaultChallenge(challenge)), ALGS, true, true));
    } catch (RuntimeException e) {
      throw new ApiException(400, "This passkey could not be checked. Please try again.", "BAD_PASSKEY");
    }
    var auth = data.getAttestationObject().getAuthenticatorData();
    AttestedCredentialData acd = auth.getAttestedCredentialData();
    String credId = B64U.encodeToString(acd.getCredentialId());
    if (!jdbc.sql("SELECT 1 FROM user_passkeys WHERE credential_id = ?").param(credId).query().listOfRows().isEmpty()) {
      throw ApiException.conflict("That passkey is already added", "PASSKEY_EXISTS");
    }
    State s = state(u.id());
    jdbc.sql("INSERT INTO user_passkeys (id, user_id, credential_id, data, sign_count, name) VALUES (?, ?, ?, ?, ?, ?)")
        .params(UUID.randomUUID(), u.id(), credId, credentialData.convert(acd), auth.getSignCount(), name).update();
    tell(u, "A passkey (\"" + name + "\") was added for two-factor sign-in");
    return turnOn(u, s);
  }

  @Transactional
  public void passkeyRemove(UserRow u, UUID id) {
    String name = jdbc.sql("SELECT name FROM user_passkeys WHERE id = ? AND user_id = ?").params(id, u.id()).query(String.class).optional()
        .orElseThrow(() -> ApiException.notFound("Passkey"));
    boolean last = passkeyCount(u.id()) <= 1 && state(u.id()).totpSecret() == null;
    if (last && "platform_admin".equals(u.role())) {
      throw ApiException.conflict("Add another passkey or an authenticator app first: platform owners need at least one way to confirm sign-in.", "LAST_METHOD");
    }
    jdbc.sql("DELETE FROM user_passkeys WHERE id = ?").param(id).update();
    tell(u, "The passkey \"" + name + "\" was removed from two-factor sign-in");
    if (last) turnOff(u);
  }

  /** A business owner removed their last method: back to a password only. */
  private void turnOff(UserRow u) {
    jdbc.sql("DELETE FROM recovery_codes WHERE user_id = ?").param(u.id()).update();
    jdbc.sql("UPDATE users SET mfa_enabled_at = NULL WHERE id = ?").param(u.id()).update();
    tell(u, "Two-factor sign-in was turned off for your account");
  }

  // ---------- Recovery codes ----------

  private static String hash(String code) {
    try {
      String norm = code.toLowerCase().replaceAll("[^a-z0-9]", "");
      return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(norm.getBytes(StandardCharsets.UTF_8)));
    } catch (NoSuchAlgorithmException e) {
      throw new IllegalStateException(e);
    }
  }

  /** Ten new codes (shown once); any older ones stop working. */
  @Transactional
  public List<String> newRecoveryCodes(UserRow u, boolean announce) {
    jdbc.sql("DELETE FROM recovery_codes WHERE user_id = ?").param(u.id()).update();
    String alphabet = "abcdefghjkmnpqrstuvwxyz23456789";
    List<String> codes = new ArrayList<>();
    for (int i = 0; i < RECOVERY_CODES; i++) {
      StringBuilder sb = new StringBuilder();
      for (int j = 0; j < 10; j++) {
        if (j == 5) sb.append('-');
        sb.append(alphabet.charAt(RANDOM.nextInt(alphabet.length())));
      }
      codes.add(sb.toString());
      jdbc.sql("INSERT INTO recovery_codes (id, user_id, code_hash) VALUES (?, ?, ?)").params(UUID.randomUUID(), u.id(), hash(sb.toString())).update();
    }
    if (announce) tell(u, "New recovery codes were made; the old ones no longer work");
    return codes;
  }

  /** First method added: two-factor is on, with recovery codes; every other session ends. */
  private List<String> turnOn(UserRow u, State before) {
    if (before.mfaEnabledAt() != null) return null;
    jdbc.sql("UPDATE users SET mfa_enabled_at = now(), token_version = token_version + 1 WHERE id = ?").param(u.id()).update();
    tell(u, "Two-factor sign-in was turned on for your account");
    return newRecoveryCodes(u, false);
  }

  // ---------- Checking a second step ----------

  /**
   * Checks a second step for signing in ("login") or confirming ("confirm"): {method: totp|recovery|passkey, code, credential}.
   * Wrong answers count towards the account lockout.
   */
  @Transactional(noRollbackFor = ApiException.class)
  public void verify(UserRow u, Map<String, Object> b, String purpose) {
    guard.checkNotLocked(u);
    String method = b.get("method") instanceof String m ? m : "";
    boolean ok = switch (method) {
      case "totp" -> totpOk(u, b.get("code"));
      case "recovery" -> recoveryOk(u, b.get("code"));
      case "passkey" -> passkeyOk(u, b.get("credential"), purpose);
      default -> throw ApiException.bad("Choose how to confirm");
    };
    if (!ok) {
      guard.failed(u);
      throw new ApiException(400, switch (method) {
        case "recovery" -> "That recovery code is not right, or has been used.";
        case "passkey" -> "That passkey did not work. Please try again.";
        default -> "That code is not right. Try the newest code in your app.";
      }, "BAD_CODE");
    }
    if (method.equals("recovery")) {
      int left = recoveryLeft(u.id());
      tell(u, "A recovery code was used to sign in (" + left + " left)" + (left <= 3 ? ". Make new codes soon." : ""));
    }
  }

  private boolean totpOk(UserRow u, Object code) {
    State s = state(u.id());
    if (s.totpSecret() == null) return false;
    long step = Totp.match(box.decrypt(s.totpSecret()), code instanceof String c ? c : null, Instant.now().getEpochSecond(), s.totpLastStep());
    if (step < 0) return false;
    // Only one request can move the step forward, so a code cannot be used twice even at the same moment.
    return jdbc.sql("UPDATE users SET totp_last_step = ? WHERE id = ? AND (totp_last_step IS NULL OR totp_last_step < ?)")
        .params(step, u.id(), step).update() == 1;
  }

  private boolean recoveryOk(UserRow u, Object code) {
    if (!(code instanceof String c) || c.length() > 40) return false;
    return jdbc.sql("UPDATE recovery_codes SET used_at = now() WHERE user_id = ? AND code_hash = ? AND used_at IS NULL")
        .params(u.id(), hash(c)).update() == 1;
  }

  private boolean passkeyOk(UserRow u, Object credential, String purpose) {
    if (!(credential instanceof Map<?, ?> c) || !(c.get("response") instanceof Map<?, ?> r) || !(c.get("id") instanceof String rawId)) return false;
    String credId = rawId.replace('+', '-').replace('/', '_').replace("=", "");
    record P(UUID id, byte[] data, long signCount) {}
    P p = jdbc.sql("SELECT id, data, sign_count FROM user_passkeys WHERE user_id = ? AND credential_id = ?").params(u.id(), credId)
        .query(P.class).optional().orElse(null);
    byte[] challenge = takeChallenge(u.id(), purpose);
    if (p == null) return false;
    try {
      AttestedCredentialData acd = credentialData.convert(p.data());
      var record = new CredentialRecordImpl(new NoneAttestationStatement(), null, null, null, p.signCount(), acd, null, null, null, null);
      byte[] userHandle = r.get("userHandle") instanceof String uh && !uh.isEmpty() ? b64(r, "userHandle") : null;
      AuthenticationData data = webauthn.verify(
          new AuthenticationRequest(B64U_DEC.decode(credId), userHandle, b64(r, "authenticatorData"), b64(r, "clientDataJSON"), null, b64(r, "signature")),
          new AuthenticationParameters(new ServerProperty(origin, rpId, new DefaultChallenge(challenge)), record, List.of(B64U_DEC.decode(credId)), true, true));
      jdbc.sql("UPDATE user_passkeys SET sign_count = ?, last_used_at = now() WHERE id = ?").params(data.getAuthenticatorData().getSignCount(), p.id()).update();
      return true;
    } catch (RuntimeException e) {
      return false;
    }
  }

  /** Removes every method (break-glass, or another owner resetting it): the owner sets two-factor up again at next sign-in. */
  @Transactional
  public void clear(UUID userId) {
    jdbc.sql("DELETE FROM user_passkeys WHERE user_id = ?").param(userId).update();
    jdbc.sql("DELETE FROM recovery_codes WHERE user_id = ?").param(userId).update();
    jdbc.sql("DELETE FROM webauthn_challenges WHERE user_id = ?").param(userId).update();
    jdbc.sql("UPDATE users SET mfa_enabled_at = NULL, totp_secret = NULL, totp_pending = NULL, totp_last_step = NULL, token_version = token_version + 1 WHERE id = ?")
        .param(userId).update();
  }
}
