package com.courthub.it;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.courthub.auth.Totp;
import com.fasterxml.jackson.databind.JsonNode;
import java.io.ByteArrayOutputStream;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.MessageDigest;
import java.security.Signature;
import java.security.interfaces.ECPublicKey;
import java.security.spec.ECGenParameterSpec;
import java.time.Instant;
import java.util.Arrays;
import java.util.Base64;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.junit.jupiter.api.Test;

/** Platform owners' two-factor sign-in: authenticator app, recovery codes, passkeys, confirming changes, idle sessions. */
class TwoFactorApiTest extends ApiTestBase {
  private static final String GOOD = "tangerine bicycle lamp";
  private static final Base64.Encoder B64U = Base64.getUrlEncoder().withoutPadding();

  private String link(String to, String template) throws InterruptedException {
    String body = eventually(() -> jdbc.sql("SELECT body_text FROM emails WHERE to_email = ? AND template = ? ORDER BY created_at DESC LIMIT 1")
        .params(to, template).query(String.class).optional().orElse(null));
    assertNotNull(body, "no " + template + " email to " + to);
    Matcher m = Pattern.compile("http://app\\.test/reset/([A-Za-z0-9_-]+)").matcher(body);
    assertTrue(m.find(), body);
    return m.group(1);
  }

  /** A new platform owner who has chosen a password but not set up two-factor; returns their email. */
  private String newOwner() throws InterruptedException {
    String email = "tf-" + System.nanoTime() % 1_000_000_000 + "@example.test";
    assertEquals(201, platform().post("/platform/owners", Map.of("name", "Two Factor", "email", email)).status());
    assertEquals(200, anon().post("/auth/reset", Map.of("token", link(email, "platform_invite"), "password", GOOD)).status());
    return email;
  }

  private static long step() {
    return Totp.step(Instant.now().getEpochSecond());
  }

  @Test
  void authenticatorAppRecoveryCodesAndConfirmingChanges() throws Exception {
    String email = newOwner();
    Res first = anon().post("/auth/login", Map.of("email", email, "password", GOOD));
    assertEquals(200, first.status());
    assertFalse(first.body().path("user").path("mfaEnabled").asBoolean());
    Api setup = anon().as(first.body().path("token").asText());
    assertEquals("MFA_SETUP_REQUIRED", setup.get("/platform/overview").code());

    JsonNode start = setup.post("/auth/mfa/totp/start", Map.of()).body();
    String secret = start.path("secret").asText();
    assertTrue(start.path("uri").asText().startsWith("otpauth://totp/CourtHub%3A"), start.toString());
    assertEquals("BAD_CODE", setup.post("/auth/mfa/totp/confirm", Map.of("code", "000000")).code());
    long used = step();
    Res on = setup.post("/auth/mfa/totp/confirm", Map.of("code", Totp.code(secret, used)));
    assertEquals(200, on.status(), on.body().toString());
    assertEquals(10, on.body().path("recoveryCodes").size());
    List<String> codes = new java.util.ArrayList<>();
    on.body().path("recoveryCodes").forEach(c -> codes.add(c.asText()));
    assertEquals(401, setup.get("/auth/mfa").status(), "turning two-factor on ends the password-only session");
    Api owner = anon().as(on.body().path("token").asText());
    assertEquals(200, owner.get("/platform/overview").status());
    assertTrue(owner.get("/auth/me").body().path("user").path("mfaEnabled").asBoolean());
    assertNotNull(eventually(() -> jdbc.sql("SELECT 1 FROM emails WHERE to_email = ? AND template = 'two_factor_changed' LIMIT 1").param(email)
        .query(Integer.class).optional().orElse(null)));
    assertEquals("LAST_METHOD", owner.delete("/auth/mfa/totp").code(), "the only method cannot be removed");

    // Signing in now needs the second step; a password alone gives no session.
    Res pw = anon().post("/auth/login", Map.of("email", email, "password", GOOD));
    assertTrue(pw.body().path("mfaRequired").asBoolean(), pw.body().toString());
    assertFalse(pw.body().has("token"));
    assertTrue(pw.body().path("methods").path("totp").asBoolean());
    assertFalse(pw.body().path("methods").path("passkey").asBoolean());
    String mfaToken = pw.body().path("mfaToken").asText();
    // The code that turned it on cannot be used again; the next one works once.
    assertEquals("BAD_CODE", anon().post("/auth/mfa/verify", Map.of("mfaToken", mfaToken, "method", "totp", "code", Totp.code(secret, used))).code());
    Res in = anon().post("/auth/mfa/verify", Map.of("mfaToken", mfaToken, "method", "totp", "code", Totp.code(secret, used + 1)));
    assertEquals(200, in.status(), in.body().toString());
    assertEquals(400, anon().post("/auth/mfa/verify", Map.of("mfaToken", mfaToken, "method", "totp", "code", Totp.code(secret, used + 1))).status(),
        "the second-step token works once");

    // A recovery code works once, written any way.
    String rec = anon().post("/auth/login", Map.of("email", email, "password", GOOD)).body().path("mfaToken").asText();
    assertEquals(200, anon().post("/auth/mfa/verify", Map.of("mfaToken", rec, "method", "recovery", "code", codes.get(0).toUpperCase().replace("-", " "))).status());
    String rec2 = anon().post("/auth/login", Map.of("email", email, "password", GOOD)).body().path("mfaToken").asText();
    assertEquals("BAD_CODE", anon().post("/auth/mfa/verify", Map.of("mfaToken", rec2, "method", "recovery", "code", codes.get(0))).code());

    // A reset link (only proves the email inbox) still needs the second step.
    anon().post("/auth/forgot", Map.of("email", email));
    Res reset = anon().post("/auth/reset", Map.of("token", link(email, "reset_password"), "password", "copper kettle morning"));
    assertTrue(reset.body().path("mfaRequired").asBoolean(), reset.body().toString());
    assertFalse(reset.body().has("token"));

    // Changes need two-factor confirmed in the last 15 minutes; reading and previews do not.
    Api stale = platformAs(email, 20 * 60);
    assertEquals(200, stale.get("/platform/owners").status());
    Res blocked = stale.post("/platform/owners", Map.of("name", "X", "email", "x-" + System.nanoTime() + "@example.test"));
    assertEquals("REAUTH_REQUIRED", blocked.code(), blocked.body().toString());
    assertEquals("REAUTH_REQUIRED", stale.post("/auth/mfa/recovery-codes", Map.of()).code());
    // (Codes up to the next 30 seconds are used up above; pretend a minute has passed.)
    jdbc.sql("UPDATE users SET totp_last_step = ? WHERE lower(email) = ?").params(step() - 2, email).update();
    Res confirmed = stale.post("/auth/mfa/confirm", Map.of("method", "totp", "code", Totp.code(secret, step())));
    assertEquals(200, confirmed.status(), confirmed.body().toString());
    Api fresh = anon().as(confirmed.body().path("token").asText());
    assertEquals(200, fresh.post("/auth/mfa/recovery-codes", Map.of()).status());

    // 30 minutes without activity ends a platform session.
    jdbc.sql("UPDATE users SET last_seen_at = now() - interval '31 minutes' WHERE lower(email) = ?").param(email).update();
    assertEquals(401, fresh.get("/platform/owners").status());
    assertFalse(fresh.get("/auth/me").body().path("signedIn").asBoolean());

    // Five wrong codes lock the account.
    String lock = anon().post("/auth/login", Map.of("email", email, "password", "copper kettle morning")).body().path("mfaToken").asText();
    for (int i = 0; i < 5; i++) anon().post("/auth/mfa/verify", Map.of("mfaToken", lock, "method", "totp", "code", "12345" + i));
    assertEquals("ACCOUNT_LOCKED", anon().post("/auth/mfa/verify", Map.of("mfaToken", lock, "method", "totp", "code", Totp.code(secret, step() + 1))).code());
  }

  @Test
  void anotherOwnerCanResetLostTwoFactor() throws Exception {
    String email = newOwner();
    Api setup = login(email, GOOD);
    String secret = setup.post("/auth/mfa/totp/start", Map.of()).body().path("secret").asText();
    assertEquals(200, setup.post("/auth/mfa/totp/confirm", Map.of("code", Totp.code(secret, step()))).status());
    Api platform = platform();
    String id = null;
    for (JsonNode o : platform.get("/platform/owners").body().path("owners")) if (o.path("email").asText().equals(email)) {
      assertTrue(o.path("mfa").asBoolean());
      id = o.path("id").asText();
    }
    assertEquals(200, platform.post("/platform/owners/" + id + "/reset-two-factor", Map.of()).status());
    Res again = anon().post("/auth/login", Map.of("email", email, "password", GOOD));
    assertTrue(again.body().has("token"), "signs in with the password, then must set two-factor up again");
    assertEquals("MFA_SETUP_REQUIRED", anon().as(again.body().path("token").asText()).get("/platform/owners").code());
  }

  // ---------- Passkeys, with a software authenticator ----------

  /** A passkey on a "device": an EC P-256 key, as phones and laptops make. */
  static final class FakeAuthenticator {
    final KeyPair keys;
    final byte[] credentialId = new byte[16];
    int counter;

    FakeAuthenticator() throws Exception {
      KeyPairGenerator g = KeyPairGenerator.getInstance("EC");
      g.initialize(new ECGenParameterSpec("secp256r1"));
      keys = g.generateKeyPair();
      new java.security.SecureRandom().nextBytes(credentialId);
    }

    static byte[] sha256(byte[] b) throws Exception {
      return MessageDigest.getInstance("SHA-256").digest(b);
    }

    static byte[] fixed32(java.math.BigInteger v) {
      byte[] b = v.toByteArray();
      byte[] out = new byte[32];
      System.arraycopy(b, Math.max(0, b.length - 32), out, Math.max(0, 32 - b.length), Math.min(32, b.length));
      return out;
    }

    byte[] authData(boolean attested) throws Exception {
      ByteArrayOutputStream o = new ByteArrayOutputStream();
      o.write(sha256("app.test".getBytes(StandardCharsets.UTF_8)));
      o.write(attested ? 0x45 : 0x05); // user present + verified (+ attested credential data)
      o.write(ByteBuffer.allocate(4).putInt(++counter).array());
      if (attested) {
        o.write(new byte[16]); // AAGUID
        o.write(ByteBuffer.allocate(2).putShort((short) credentialId.length).array());
        o.write(credentialId);
        ECPublicKey pub = (ECPublicKey) keys.getPublic();
        Map<Object, Object> cose = new LinkedHashMap<>();
        cose.put(1, 2);
        cose.put(3, -7);
        cose.put(-1, 1);
        cose.put(-2, fixed32(pub.getW().getAffineX()));
        cose.put(-3, fixed32(pub.getW().getAffineY()));
        o.write(Cbor.encode(cose));
      }
      return o.toByteArray();
    }

    static byte[] clientData(String type, String challenge) {
      return ("{\"type\":\"" + type + "\",\"challenge\":\"" + challenge + "\",\"origin\":\"http://app.test\",\"crossOrigin\":false}")
          .getBytes(StandardCharsets.UTF_8);
    }

    Map<String, Object> create(JsonNode options) throws Exception {
      Map<Object, Object> att = new LinkedHashMap<>();
      att.put("fmt", "none");
      att.put("attStmt", new LinkedHashMap<>());
      att.put("authData", authData(true));
      return Map.of("id", B64U.encodeToString(credentialId), "type", "public-key", "response", Map.of(
          "clientDataJSON", B64U.encodeToString(clientData("webauthn.create", options.path("challenge").asText())),
          "attestationObject", B64U.encodeToString(Cbor.encode(att)), "transports", List.of("internal")));
    }

    Map<String, Object> get(JsonNode options) throws Exception {
      byte[] ad = authData(false);
      byte[] cd = clientData("webauthn.get", options.path("challenge").asText());
      Signature s = Signature.getInstance("SHA256withECDSA");
      s.initSign(keys.getPrivate());
      s.update(ad);
      s.update(sha256(cd));
      return Map.of("id", B64U.encodeToString(credentialId), "type", "public-key", "response", Map.of(
          "clientDataJSON", B64U.encodeToString(cd), "authenticatorData", B64U.encodeToString(ad), "signature", B64U.encodeToString(s.sign()),
          "userHandle", ""));
    }
  }

  /** Just enough CBOR for WebAuthn test data: maps, text, bytes, small integers. */
  static final class Cbor {
    static byte[] encode(Object v) {
      ByteArrayOutputStream o = new ByteArrayOutputStream();
      write(o, v);
      return o.toByteArray();
    }

    private static void head(ByteArrayOutputStream o, int major, long n) {
      if (n < 24) o.write((major << 5) | (int) n);
      else if (n < 256) { o.write((major << 5) | 24); o.write((int) n); }
      else { o.write((major << 5) | 25); o.write((int) (n >> 8)); o.write((int) n & 0xff); }
    }

    private static void write(ByteArrayOutputStream o, Object v) {
      if (v instanceof Integer i) {
        if (i >= 0) head(o, 0, i); else head(o, 1, -1L - i);
      } else if (v instanceof String s) {
        byte[] b = s.getBytes(StandardCharsets.UTF_8);
        head(o, 3, b.length);
        o.writeBytes(b);
      } else if (v instanceof byte[] b) {
        head(o, 2, b.length);
        o.writeBytes(b);
      } else if (v instanceof Map<?, ?> m) {
        head(o, 5, m.size());
        m.forEach((k, x) -> { write(o, k); write(o, x); });
      } else {
        throw new IllegalArgumentException(String.valueOf(v));
      }
    }
  }

  @Test
  void passkeySignInAndConfirm() throws Exception {
    String email = newOwner();
    Api setup = login(email, GOOD);
    FakeAuthenticator device = new FakeAuthenticator();
    JsonNode createOpts = setup.post("/auth/mfa/passkey/options", Map.of()).body();
    assertEquals("app.test", createOpts.path("rp").path("id").asText(), createOpts.toString());
    assertEquals("required", createOpts.path("authenticatorSelection").path("userVerification").asText());
    Res added = setup.post("/auth/mfa/passkey/finish", Map.of("name", "Test laptop", "credential", device.create(createOpts)));
    assertEquals(200, added.status(), added.body().toString());
    assertEquals(10, added.body().path("recoveryCodes").size());
    Api owner = anon().as(added.body().path("token").asText());
    assertEquals("Test laptop", owner.get("/auth/mfa").body().path("passkeys").get(0).path("name").asText());

    // Sign in with the passkey.
    Res pw = anon().post("/auth/login", Map.of("email", email, "password", GOOD));
    assertTrue(pw.body().path("methods").path("passkey").asBoolean());
    String mfaToken = pw.body().path("mfaToken").asText();
    JsonNode getOpts = anon().post("/auth/mfa/passkey-options", Map.of("mfaToken", mfaToken)).body();
    assertEquals(1, getOpts.path("allowCredentials").size());
    // A signature from another device's key is refused.
    FakeAuthenticator other = new FakeAuthenticator();
    System.arraycopy(device.credentialId, 0, other.credentialId, 0, 16);
    assertEquals("BAD_CODE", anon().post("/auth/mfa/verify", Map.of("mfaToken", mfaToken, "method", "passkey", "credential", other.get(getOpts))).code());
    getOpts = anon().post("/auth/mfa/passkey-options", Map.of("mfaToken", mfaToken)).body();
    Map<String, Object> assertion = device.get(getOpts);
    Res in = anon().post("/auth/mfa/verify", Map.of("mfaToken", mfaToken, "method", "passkey", "credential", assertion));
    assertEquals(200, in.status(), in.body().toString());
    assertNotNull(jdbc.sql("SELECT last_used_at FROM user_passkeys WHERE name = 'Test laptop' AND user_id = (SELECT id FROM users WHERE email = ?)")
        .param(email).query(java.time.OffsetDateTime.class).single());

    // Confirming a change with the passkey; a replayed assertion (old challenge) is refused.
    Api stale = platformAs(email, 20 * 60);
    assertEquals(400, stale.post("/auth/mfa/confirm", new HashMap<>(Map.of("method", "passkey", "credential", assertion))).status(),
        "an old signature cannot be replayed");
    JsonNode confirmOpts = stale.post("/auth/mfa/confirm/options", Map.of()).body();
    Res ok = stale.post("/auth/mfa/confirm", Map.of("method", "passkey", "credential", device.get(confirmOpts)));
    assertEquals(200, ok.status(), ok.body().toString());
    Api fresh = anon().as(ok.body().path("token").asText());
    String pid = fresh.get("/auth/mfa").body().path("passkeys").get(0).path("id").asText();
    assertEquals("LAST_METHOD", fresh.delete("/auth/mfa/passkeys/" + pid).code());
    assertTrue(Arrays.equals(device.credentialId, Base64.getUrlDecoder().decode(getOpts.path("allowCredentials").get(0).path("id").asText())));
  }
}
