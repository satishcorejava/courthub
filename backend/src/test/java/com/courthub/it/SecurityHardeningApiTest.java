package com.courthub.it;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.courthub.auth.Totp;
import com.fasterxml.jackson.databind.JsonNode;
import java.net.URI;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

/** Limits, sign-in protection and other safeguards that hold whatever the browser sends. */
class SecurityHardeningApiTest extends ApiTestBase {
  static final String OWNER = "owner@sindus.test";

  com.courthub.auth.UserRow user(String email) {
    return jdbc.sql("SELECT * FROM users WHERE lower(email) = ?").param(email).query(com.courthub.auth.UserRow.class).single();
  }

  /** Signed in a while ago: fine for everyday work, not for changes that move money. */
  Api stale(String email) {
    return anon().as(jwtService.issue(user(email), Instant.now().getEpochSecond() - 3600));
  }

  String newStaff(Api owner, String role) {
    String email = role + "-" + System.nanoTime() + "@example.test";
    Res r = owner.post("/admin/users", Map.of("name", "Test Person", "email", email, "password", "copper kettle", "role", role));
    assertEquals(201, r.status(), r.body().toString());
    return email;
  }

  @Test
  void signingOutEndsTheSessionOnTheServer() {
    Api a = login(OWNER, "demo1234"), other = login(OWNER, "demo1234");
    // Renewing a session keeps its id, so signing out ends the older token as well.
    String renewed = a.post("/auth/mfa/confirm", Map.of("method", "password", "password", "demo1234")).body().path("token").asText();
    assertTrue(anon().as(renewed).get("/auth/me").body().path("signedIn").asBoolean());
    assertEquals(200, anon().as(renewed).post("/auth/logout", Map.of()).status());
    assertFalse(a.get("/auth/me").body().path("signedIn").asBoolean());
    assertFalse(anon().as(renewed).get("/auth/me").body().path("signedIn").asBoolean());
    assertTrue(other.get("/auth/me").body().path("signedIn").asBoolean(), "other devices stay signed in");
  }

  @Test
  void tenWrongPasswordsLockABusinessAccountWithoutSayingSo() throws Exception {
    String email = newStaff(login(OWNER, "demo1234"), "cashier");
    Res last = null;
    for (int i = 0; i < 10; i++) last = anon().post("/auth/login", Map.of("email", email, "password", "wrong-guess-" + i));
    Res locked = anon().post("/auth/login", Map.of("email", email, "password", "copper kettle"));
    assertEquals(401, locked.status());
    assertEquals(last.body(), locked.body(), "looks like any wrong password");
    assertNotNull(eventually(() -> jdbc.sql("SELECT 1 FROM emails WHERE to_email = ? AND template = 'account_locked'").param(email)
        .query(Integer.class).optional().orElse(null)));
    jdbc.sql("UPDATE users SET locked_until = now() - interval '1 second' WHERE email = ?").param(email).update();
    login(email, "copper kettle");
  }

  @Test
  void paymentDetailsNeedARecentConfirmationAndOwnersAreTold() throws Exception {
    Api old = stale(OWNER);
    assertEquals(200, old.patch("/admin/settings", Map.of("location", "MG Road, Bengaluru")).status());
    assertEquals("REAUTH_REQUIRED", old.patch("/admin/settings", Map.of("upiId", "thief@okaxis")).code());
    assertEquals("REAUTH_REQUIRED", old.post("/admin/payments/razorpay", Map.of("keyId", "rzp_test_abcdefgh", "keySecret", "x")).code());
    assertEquals("REAUTH_REQUIRED", old.delete("/admin/payments/razorpay").code());
    assertEquals("REAUTH_REQUIRED", old.post("/admin/users", Map.of("name", "M", "email", "m@example.test", "role", "court_admin")).code());
    assertEquals("REAUTH_REQUIRED", old.post("/auth/mfa/totp/start", Map.of()).code(), "or two-factor could lock the owner out");

    assertEquals(400, old.post("/auth/mfa/confirm", Map.of("password", "not it")).status());
    Res ok = old.post("/auth/mfa/confirm", Map.of("password", "demo1234"));
    assertEquals(200, ok.status(), ok.body().toString());
    Api fresh = anon().as(ok.body().path("token").asText());
    assertEquals(200, fresh.patch("/admin/settings", Map.of("upiId", "sindus-new@okaxis")).status());
    String text = eventually(() -> jdbc.sql("SELECT body_text FROM emails WHERE to_email = ? AND template = 'payment_details_changed'").param(OWNER)
        .query(String.class).optional().orElse(null));
    assertTrue(text.contains("sindus-new@okaxis"), text);
    assertEquals(200, old.patch("/admin/settings", Map.of("upiId", "sindus-new@okaxis")).status(), "saving the same ID is not a change");
    // A platform owner cannot confirm with a password.
    assertEquals(false, anon().as(jwtService.issue(user("platform@courthub.test"), null)).post("/auth/mfa/confirm", Map.of("password", "demo1234")).body().has("token"));
  }

  @Test
  void aBusinessOwnerCanTurnTwoFactorOnAndOff() {
    String email = newStaff(login(OWNER, "demo1234"), "court_admin");
    Api me = login(email, "copper kettle");
    assertEquals(403, login(newStaff(me, "cashier"), "copper kettle").get("/auth/mfa").status(), "for owners and managers");
    String secret = me.post("/auth/mfa/totp/start", Map.of()).body().path("secret").asText();
    long step = Instant.now().getEpochSecond() / 30;
    Res on = me.post("/auth/mfa/totp/confirm", Map.of("code", Totp.code(secret, step)));
    assertEquals(200, on.status(), on.body().toString());
    assertEquals(10, on.body().path("recoveryCodes").size());
    assertFalse(me.get("/auth/me").body().path("signedIn").asBoolean(), "earlier sessions end");

    Res first = anon().post("/auth/login", Map.of("email", email, "password", "copper kettle"));
    assertTrue(first.body().path("mfaRequired").asBoolean());
    assertTrue(first.body().path("token").isMissingNode());
    Res second = anon().post("/auth/mfa/verify", Map.of("mfaToken", first.body().path("mfaToken").asText(), "method", "recovery",
        "code", on.body().path("recoveryCodes").get(0).asText()));
    Api in = anon().as(second.body().path("token").asText());
    assertEquals(200, in.get("/admin/settings").status());
    // With two-factor on, a password is not enough to confirm.
    assertEquals(400, in.post("/auth/mfa/confirm", Map.of("method", "password", "password", "copper kettle")).status());
    Res off = in.delete("/auth/mfa/totp");
    assertEquals(200, off.status(), off.body().toString());
    assertFalse(off.body().path("enabled").asBoolean(), "unlike platform owners, they may go back to a password");
    assertTrue(anon().post("/auth/login", Map.of("email", email, "password", "copper kettle")).body().has("token"));
  }

  @Test
  void switchingSomeoneOffEndsTheirSessionsForGood() {
    Api owner = login(OWNER, "demo1234");
    String email = newStaff(owner, "cashier");
    Api them = login(email, "copper kettle");
    String id = user(email).id().toString();
    assertEquals(200, owner.patch("/admin/users/" + id, Map.of("isActive", false)).status());
    assertEquals(200, owner.patch("/admin/users/" + id, Map.of("isActive", true)).status());
    assertFalse(them.get("/auth/me").body().path("signedIn").asBoolean());
    login(email, "copper kettle");
  }

  @Test
  void invitationsNeedAConfirmedEmailAndCannotCarryLinks() {
    Api owner = login(OWNER, "demo1234");
    Map<String, Object> invite = Map.of("name", "New Person", "email", "new-" + System.nanoTime() + "@example.test", "role", "cashier");
    jdbc.sql("UPDATE users SET email_verified_at = NULL WHERE email = ?").param(OWNER).update();
    assertEquals("VERIFY_EMAIL_FIRST", owner.post("/admin/users", invite).code());
    jdbc.sql("UPDATE users SET email_verified_at = now() WHERE email = ?").param(OWNER).update();
    assertEquals(201, owner.post("/admin/users", invite).status());
    for (String bad : List.of("Win a prize https://evil.example", "www.evil.example", "evil.example/win")) {
      assertEquals(400, owner.post("/admin/users", Map.of("name", bad, "email", "x@example.test", "role", "cashier")).status(), bad);
      assertEquals(400, owner.patch("/admin/settings", Map.of("name", bad)).status(), bad);
    }
  }

  @Test
  void aBusinessCannotTakeCourtHubsOwnAddress() {
    Res r = login("owner@sindus.test", "demo1234").patch("/admin/branding", Map.of("customDomain", "app.test"));
    assertEquals("DOMAIN_RESERVED", r.code(), r.body().toString());
    // Even if it were stored, CourtHub's address still shows CourtHub.
    jdbc.sql("UPDATE tenants SET custom_domain = 'app.test' WHERE slug = 'tech-park'").update();
    assertEquals("platform", anon().onHost("app.test").get("/site").body().path("mode").asText());
  }

  @Test
  void largeBodiesAreRefused() throws Exception {
    byte[] big = new byte[1_100_000];
    java.util.Arrays.fill(big, (byte) ' ');
    assertEquals(413, anon().post("/auth/login", big).status());
    assertEquals(413, anon().post("/webhooks/billing", java.util.Arrays.copyOf(big, 300_000)).status());
    // Sent without its length: stopped while it is being read.
    HttpRequest chunked = HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + port + "/api/auth/login"))
        .header("X-Internal-Key", "test-internal-key").header("Content-Type", "application/json")
        .POST(HttpRequest.BodyPublishers.ofInputStream(() -> new java.io.ByteArrayInputStream(big))).build();
    assertEquals(4, CLIENT.send(chunked, HttpResponse.BodyHandlers.ofString()).statusCode() / 100);
  }

  @Test
  void theInternalKeyIsNeededHoweverThePathIsWritten() throws Exception {
    for (String path : List.of("/api/health", "/%61pi/health", "/API/health", "/error", "/")) {
      HttpResponse<String> r = CLIENT.send(HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + port + path)).build(), HttpResponse.BodyHandlers.ofString());
      assertEquals(403, r.statusCode(), path);
    }
  }

  @Test
  void platformChangesNeedConfirmingHoweverThePathIsWritten() {
    Api stale = platformAs("platform@courthub.test", 3600);
    Map<String, Object> body = Map.of("name", "X", "email", "x-" + System.nanoTime() + "@example.test");
    assertEquals("REAUTH_REQUIRED", stale.post("/platform/owners", body).code());
    Res odd = stale.post("/%70latform/owners", body);
    assertTrue(odd.status() >= 400, odd.body().toString());
    assertFalse(odd.body().has("owner"));
  }

  @Test
  void onePhoneCannotPileUpUnpaidOrders() {
    JsonNode item = firstItem("metro-mall");
    Map<String, Object> order = Map.of("customerName", "Asha", "customerPhone", "98450 11223", "paymentMethod", "cash",
        "items", List.of(Map.of("itemId", item.path("id").asText(), "qty", 1)));
    for (int i = 0; i < 3; i++) {
      Res r = anon().post("/public/courts/metro-mall/orders", order);
      assertEquals(201, r.status(), r.body().toString());
    }
    Map<String, Object> again = new java.util.HashMap<>(order);
    again.put("customerPhone", "+91-9845011223");
    assertEquals("UNPAID_ORDERS", anon().post("/public/courts/metro-mall/orders", again).code(), "the same number written another way");
  }

  @Test
  void passwordsLongerThanBcryptReadsAreRefused() {
    Api owner = login(OWNER, "demo1234");
    Res r = owner.post("/admin/users", Map.of("name", "Long", "email", "long@example.test", "role", "cashier", "password", "copper kettle ".repeat(6)));
    assertEquals(400, r.status());
    assertTrue(r.error().contains("too long"), r.error());
  }
}
