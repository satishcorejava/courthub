package com.courthub.it;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.courthub.auth.PlatformSetup;
import com.fasterxml.jackson.databind.JsonNode;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;

/** Platform owners: invitations, stronger passwords, lockout, switching off, break-glass. The demo platform owner is never changed. */
class PlatformOwnersApiTest extends ApiTestBase {
  @Autowired PlatformSetup setup;
  private static final String GOOD = "tangerine bicycle lamp";

  private static String unique() {
    return "po-" + System.nanoTime() % 1_000_000_000 + "@example.test";
  }

  private String link(String to, String template) throws InterruptedException {
    String body = eventually(() -> jdbc.sql("SELECT body_text FROM emails WHERE to_email = ? AND template = ? ORDER BY created_at DESC LIMIT 1")
        .params(to, template).query(String.class).optional().orElse(null));
    assertNotNull(body, "no " + template + " email to " + to);
    Matcher m = Pattern.compile("http://app\\.test/reset/([A-Za-z0-9_-]+)").matcher(body);
    assertTrue(m.find(), body);
    return m.group(1);
  }

  private static JsonNode owner(JsonNode view, String email) {
    for (JsonNode o : view.path("owners")) if (o.path("email").asText().equals(email)) return o;
    throw new AssertionError("no " + email + " in " + view);
  }

  /** Invites a new platform owner and has them choose a password. */
  private String newOwner(Api platform) throws InterruptedException {
    String email = unique();
    Res r = platform.post("/platform/owners", Map.of("name", "Second Owner", "email", email));
    assertEquals(201, r.status(), r.body().toString());
    String token = link(email, "platform_invite");
    assertEquals(200, anon().post("/auth/reset", Map.of("token", token, "password", GOOD)).status());
    return email;
  }

  @Test
  void invitedOwnerChoosesAStrongPasswordAndOthersAreTold() throws Exception {
    Api platform = platform();
    assertEquals(403, metroAdmin().get("/platform/owners").status());
    String email = unique();
    Res r = platform.post("/platform/owners", Map.of("name", "Second Owner", "email", email));
    assertEquals(201, r.status(), r.body().toString());
    JsonNode o = owner(r.body(), email);
    assertTrue(o.path("invited").asBoolean());
    assertEquals("platform@courthub.test", o.path("invitedBy").asText());
    assertEquals(12, r.body().path("minLength").asInt());
    // No password is set by whoever invites: the account cannot sign in until its owner chooses one.
    assertEquals(401, anon().post("/auth/login", Map.of("email", email, "password", "demo1234")).status());
    assertNotNull(eventually(() -> jdbc.sql("SELECT 1 FROM emails WHERE to_email = 'platform@courthub.test' AND template = 'platform_owner_changed' AND body_text LIKE ?")
        .param("%" + email + "%").query(Integer.class).optional().orElse(null)), "the other owners are told");
    // Same email twice, or a business's email: refused.
    assertEquals("EMAIL_TAKEN", platform.post("/platform/owners", Map.of("name", "X", "email", email)).code());
    assertEquals("EMAIL_TAKEN", platform.post("/platform/owners", Map.of("name", "X", "email", "admin@metromall.test")).code());

    String token = link(email, "platform_invite");
    JsonNode info = anon().post("/auth/reset/info", Map.of("token", token)).body();
    assertEquals(12, info.path("minLength").asInt());
    assertTrue(info.path("platform").asBoolean());
    // Refused passwords do not use the link up.
    assertEquals(400, anon().post("/auth/reset", Map.of("token", token, "password", "owner-pass1")).status());
    assertEquals(400, anon().post("/auth/reset", Map.of("token", token, "password", "Welcome@12345")).status());
    Res set = anon().post("/auth/reset", Map.of("token", token, "password", GOOD));
    assertEquals(200, set.status(), set.body().toString());
    assertEquals(400, anon().post("/auth/reset", Map.of("token", token, "password", GOOD)).status(), "the link works once");
    Api second = login(email, GOOD);
    // Signed in, but nothing on the platform until two-factor is set up.
    assertEquals("MFA_SETUP_REQUIRED", second.get("/platform/owners").code());
    assertEquals(200, second.get("/auth/mfa").status());
    JsonNode after = owner(platform.get("/platform/owners").body(), email);
    assertFalse(after.path("invited").asBoolean());
    assertTrue(after.has("lastLoginAt"));
    // Resending only works for someone who has not chosen a password yet.
    assertEquals("ALREADY_SET", platform.post("/platform/owners/" + after.path("id").asText() + "/resend", Map.of()).code());
  }

  @Test
  void fiveWrongPasswordsLockAPlatformOwnerUntilReset() throws Exception {
    Api platform = platform();
    String email = newOwner(platform);
    for (int i = 0; i < 5; i++) {
      assertEquals(401, anon().post("/auth/login", Map.of("email", email, "password", "wrong-guess-" + i)).status());
    }
    Res locked = anon().post("/auth/login", Map.of("email", email, "password", GOOD));
    assertEquals(401, locked.status(), "the right password is refused too");
    assertEquals("BAD_CREDENTIALS", locked.code(), "and nothing says the account exists");
    assertNotNull(eventually(() -> jdbc.sql("SELECT 1 FROM emails WHERE to_email = ? AND template = 'account_locked'").param(email)
        .query(Integer.class).optional().orElse(null)));
    // Reset gets them in now; the platform owner's link lasts 30 minutes.
    anon().post("/auth/forgot", Map.of("email", email));
    String token = link(email, "reset_password");
    assertTrue(jdbc.sql("SELECT body_text FROM emails WHERE to_email = ? AND template = 'reset_password'").param(email).query(String.class).single()
        .contains("30 minutes"));
    assertEquals(400, anon().post("/auth/reset", Map.of("token", token, "password", "short-pass1")).status(), "12+ characters");
    assertEquals(200, anon().post("/auth/reset", Map.of("token", token, "password", "copper kettle morning")).status());
    login(email, "copper kettle morning");
    // Business accounts get ten tries (see SecurityHardeningApiTest).
    for (int i = 0; i < 6; i++) anon().post("/auth/login", Map.of("email", "owner@sindus.test", "password", "wrong-guess-" + i));
    login("owner@sindus.test", "demo1234");
  }

  @Test
  void switchingOffEndsTheSessionAndNobodySwitchesThemselvesOff() throws Exception {
    Api platform = platform();
    String email = newOwner(platform);
    Api second = login(email, GOOD);
    String id = owner(platform.get("/platform/owners").body(), email).path("id").asText();
    String me = platform.get("/platform/owners").body().path("me").asText();
    assertEquals("SELF", platform.post("/platform/owners/" + me + "/active", Map.of("active", false)).code());

    Res off = platform.post("/platform/owners/" + id + "/active", Map.of("active", false));
    assertEquals(200, off.status(), off.body().toString());
    assertFalse(owner(off.body(), email).path("isActive").asBoolean());
    assertEquals(401, second.get("/platform/owners").status(), "signed out at once");
    assertEquals(401, anon().post("/auth/login", Map.of("email", email, "password", GOOD)).status());
    assertEquals(200, platform.post("/platform/owners/" + id + "/active", Map.of("active", true)).status());
    login(email, GOOD);
  }

  @Test
  void breakGlassFromTheServerGivesAShortLinkAndOnlyForPlatformOwners() throws Exception {
    String email = unique();
    String out = setup.breakGlass(email);
    assertTrue(out.contains("Created platform owner " + email), out);
    Matcher m = Pattern.compile("http://app\\.test/reset/([A-Za-z0-9_-]+)").matcher(out);
    assertTrue(m.find(), out);
    assertEquals(200, anon().post("/auth/reset", Map.of("token", m.group(1), "password", GOOD)).status());
    Api owner = login(email, GOOD);
    // Running it again for the same person signs them out and gives a fresh link.
    assertTrue(setup.breakGlass(email).contains("Reset access for " + email));
    assertEquals(401, owner.get("/platform/owners").status());
    assertThrows(IllegalStateException.class, () -> setup.breakGlass("admin@metromall.test"));
    assertNotNull(eventually(() -> jdbc.sql("SELECT 1 FROM emails WHERE to_email = 'platform@courthub.test' AND template = 'platform_owner_changed' AND body_text LIKE ? LIMIT 1")
        .param("%" + email + "%break-glass%").query(Integer.class).optional().orElse(null)));
  }
}
