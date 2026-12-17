package com.courthub.it;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.fasterxml.jackson.databind.JsonNode;
import java.util.List;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.junit.jupiter.api.Test;

/** Sign-up, invitations, password reset and change, email confirmation, subscription billing and its lock. */
class AccountsAndBillingApiTest extends ApiTestBase {
  static int counter = 0;

  String unique(String prefix) {
    return prefix + System.nanoTime() % 1_000_000_000 + (counter++);
  }

  /** The one-time link in the latest email of a template to an address (mock mailer keeps the text). */
  String linkToken(String to, String template, String kind) throws InterruptedException {
    String body = eventually(() -> jdbc.sql("SELECT body_text FROM emails WHERE to_email = ? AND template = ? ORDER BY created_at DESC LIMIT 1")
        .params(to, template).query(String.class).optional().orElse(null));
    assertNotNull(body, "no " + template + " email to " + to);
    Matcher m = Pattern.compile("http://app\\.test/" + kind + "/([A-Za-z0-9_-]+)").matcher(body);
    assertTrue(m.find(), body);
    return m.group(1);
  }

  Map<String, Object> signupBody(String slug, String email) {
    return Map.of("businessType", "restaurant", "name", "Test Grill " + slug, "slug", slug, "planId", "solo",
        "ownerName", "Owner", "email", email, "password", "owner-pass-1", "website", "");
  }

  @Test
  void invitationLinkSetsPasswordOnce() throws Exception {
    Api admin = metroAdmin();
    String email = unique("invitee") + "@metromall.test";
    String stall = admin.get("/admin/stalls").body().path("stalls").get(0).path("id").asText();
    Res r = admin.post("/admin/users", Map.of("name", "New Cook", "email", email, "role", "stall_staff", "stallId", stall));
    assertEquals(201, r.status(), r.body().toString());
    assertTrue(r.body().path("invited").asBoolean());
    String token = linkToken(email, "account_ready", "reset");

    assertEquals(400, anon().post("/auth/reset", Map.of("token", token, "password", "short")).status(), "weak password");
    Res set = anon().post("/auth/reset", Map.of("token", token, "password", "cook-pass-1"));
    assertEquals(200, set.status(), set.body().toString());
    assertFalse(set.body().path("token").asText().isEmpty());
    assertEquals(400, anon().post("/auth/reset", Map.of("token", token, "password", "cook-pass-2")).status(), "link is single-use");
    assertEquals("stall_staff", login(email, "cook-pass-1").get("/auth/me").body().path("user").path("role").asText());
    assertEquals(409, admin.post("/admin/users", Map.of("name", "Dup", "email", email.toUpperCase(), "role", "stall_staff", "stallId", stall)).status());
  }

  @Test
  void changingPasswordSignsOutOtherSessions() throws Exception {
    String email = unique("owner") + "@example.test";
    Res su = anon().post("/signup", signupBody(unique("grill-"), email));
    assertEquals(201, su.status(), su.body().toString());
    Api deviceA = anon().as(su.body().path("token").asText());
    Api deviceB = login(email, "owner-pass-1");

    assertEquals(400, deviceA.post("/auth/change-password", Map.of("currentPassword", "nope-nope-1", "newPassword", "owner-pass-2")).status());
    Res changed = deviceA.post("/auth/change-password", Map.of("currentPassword", "owner-pass-1", "newPassword", "owner-pass-2"));
    assertEquals(200, changed.status());
    assertFalse(deviceB.get("/auth/me").body().path("signedIn").asBoolean(), "other devices are signed out");
    assertEquals("1", deviceB.get("/auth/me").headers().firstValue("X-Session-Ended").orElse(""));
    assertFalse(deviceA.get("/auth/me").body().path("signedIn").asBoolean(), "the old token stops working too");
    assertEquals(401, deviceA.get("/admin/settings").status());
    assertEquals(200, anon().as(changed.body().path("token").asText()).get("/auth/me").status(), "the new token works");
    assertEquals(401, anon().post("/auth/login", Map.of("email", email, "password", "owner-pass-1")).status());
    assertNotNull(eventually(() -> jdbc.sql("SELECT 1 FROM emails WHERE to_email = ? AND template = 'password_changed'").param(email)
        .query(Integer.class).optional().orElse(null)));
  }

  @Test
  void forgotPasswordDoesNotRevealAccounts() throws Exception {
    Res unknown = anon().post("/auth/forgot", Map.of("email", "nobody-at-all@example.test"));
    Res known = anon().post("/auth/forgot", Map.of("email", "admin@techpark.test"));
    assertEquals(unknown.status(), known.status());
    assertEquals(unknown.body(), known.body());
    assertEquals(0, jdbc.sql("SELECT COUNT(*) FROM emails WHERE to_email = 'nobody-at-all@example.test'").query(Integer.class).single());
    assertNotNull(linkToken("admin@techpark.test", "reset_password", "reset"));
    // Only a hash of the token is stored.
    String token = linkToken("admin@techpark.test", "reset_password", "reset");
    assertEquals(0, jdbc.sql("SELECT COUNT(*) FROM auth_tokens WHERE token_hash = ?").param(token).query(Integer.class).single());
  }

  @Test
  void signupSendsWelcomeAndConfirmsEmail() throws Exception {
    String email = unique("welcome") + "@example.test";
    String slug = unique("diner-");
    assertTrue(anon().get("/signup/check?slug=" + slug).body().path("available").asBoolean());
    assertFalse(anon().get("/signup/check?slug=metro-mall").body().path("available").asBoolean());
    assertFalse(anon().get("/signup/check?slug=admin").body().path("available").asBoolean(), "reserved word");
    Map<String, Object> bot = new java.util.HashMap<>(signupBody(unique("bot-"), unique("bot") + "@example.test"));
    bot.put("website", "http://spam.example");
    assertEquals(400, anon().post("/signup", bot).status(), "honeypot field");

    Res su = anon().post("/signup", signupBody(slug, email));
    Api owner = anon().as(su.body().path("token").asText());
    JsonNode me = owner.get("/auth/me").body();
    assertFalse(me.path("user").path("emailVerified").asBoolean());
    assertEquals("trialing", me.path("billing").path("status").asText());
    assertEquals(1, owner.get("/admin/stalls").body().path("stalls").size(), "restaurant starts with a Kitchen station");

    String token = linkToken(email, "welcome", "verify");
    assertEquals(200, anon().post("/auth/verify", Map.of("token", token)).status());
    assertTrue(owner.get("/auth/me").body().path("user").path("emailVerified").asBoolean());
    assertEquals(400, anon().post("/auth/verify", Map.of("token", token)).status());
  }

  @Test
  void subscriptionDuringTrialAndCancellation() throws Exception {
    String email = unique("sub") + "@example.test";
    Res su = anon().post("/signup", signupBody(unique("sub-"), email));
    Api owner = anon().as(su.body().path("token").asText());

    Res start = owner.post("/admin/billing/subscribe", Map.of("planId", "solo"));
    assertEquals(200, start.status(), start.body().toString());
    assertFalse(start.body().path("checkout").path("firstChargeAt").isNull(), "first charge waits for the trial to end");
    assertEquals(402, owner.post("/admin/billing/confirm", Map.of("mockResult", "failed")).status());
    JsonNode ok = owner.post("/admin/billing/confirm", Map.of("mockResult", "success")).body();
    assertEquals("authenticated", ok.path("state").path("status").asText());
    assertEquals(409, owner.post("/admin/billing/subscribe", Map.of("planId", "solo")).status());
    assertNotNull(eventually(() -> jdbc.sql("SELECT 1 FROM emails WHERE to_email = ? AND template = 'subscription_started'").param(email)
        .query(Integer.class).optional().orElse(null)));

    JsonNode cancelled = owner.post("/admin/billing/cancel", null).body();
    assertEquals("cancelled", cancelled.path("state").path("status").asText());
    assertEquals(409, metroAdmin().post("/admin/billing/subscribe", Map.of("planId", "pro")).status(), "invoice-billed business");
  }

  @Test
  void orderingPausesAfterTrialAndGracePeriod() {
    String slug = unique("late-");
    Res su = anon().post("/signup", signupBody(slug, unique("late") + "@example.test"));
    Api owner = anon().as(su.body().path("token").asText());
    String stall = owner.get("/admin/stalls").body().path("stalls").get(0).path("id").asText();
    Res item = owner.post("/admin/items", Map.of("stallId", stall, "name", "Fries", "description", "", "priceCents", 9900, "isVeg", true));
    assertEquals(201, item.status(), item.body().toString());
    Map<String, Object> order = Map.of("customerName", "Late", "paymentMethod", "cash",
        "items", List.of(Map.of("itemId", item.body().path("item").path("id").asText(), "qty", 1)));
    assertEquals(201, anon().post("/public/courts/" + slug + "/orders", order).status());

    // Trial ended 2 days ago: still inside the 3-day grace period.
    jdbc.sql("UPDATE tenants SET trial_ends_at = now() - interval '2 days' WHERE slug = ?").param(slug).update();
    assertEquals("warn", owner.get("/auth/me").body().path("billing").path("level").asText());
    assertEquals(201, anon().post("/public/courts/" + slug + "/orders", order).status());

    // Grace period over: online ordering pauses, the owner can still sign in and subscribe.
    jdbc.sql("UPDATE tenants SET trial_ends_at = now() - interval '4 days' WHERE slug = ?").param(slug).update();
    assertFalse(anon().get("/public/courts/" + slug).body().path("court").path("acceptingOrders").asBoolean());
    Res refused = anon().post("/public/courts/" + slug + "/orders", order);
    assertEquals(403, refused.status());
    assertEquals("ORDERING_PAUSED", refused.code());
    assertEquals("locked", owner.get("/auth/me").body().path("billing").path("level").asText());

    owner.post("/admin/billing/subscribe", Map.of("planId", "solo"));
    owner.post("/admin/billing/confirm", Map.of("mockResult", "success"));
    assertTrue(anon().get("/public/courts/" + slug).body().path("court").path("acceptingOrders").asBoolean(), "subscribing turns ordering back on");
    assertEquals(1, jdbc.sql("SELECT COUNT(*) FROM billing_invoices bi JOIN tenants t ON t.id = bi.tenant_id WHERE t.slug = ?")
        .param(slug).query(Integer.class).single(), "first month recorded");
  }
}
