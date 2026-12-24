package com.courthub.it;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.fasterxml.jackson.databind.JsonNode;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

/** The platform console: its own sign-in, businesses, creating and retiring plans, entitlements and the change log. */
class PlatformConsoleApiTest extends ApiTestBase {
  private static int counter;

  private static JsonNode find(JsonNode list, String field, String value) {
    for (JsonNode n : list) if (n.path(field).asText().equals(value)) return n;
    return null;
  }

  private static String unique(String s) {
    return s + "-" + System.nanoTime() % 1_000_000_000 + counter++;
  }

  private static Map<String, Object> plan(String name, List<String> includes) {
    return new HashMap<>(Map.of("name", name, "priceCents", 199900, "maxStalls", 2, "maxStaff", 5, "bullets", List.of("Small places"), "includes", includes));
  }

  private JsonNode onboard(Api platform, String slug, String planId) {
    Res r = platform.post("/platform/tenants", Map.of("businessType", "restaurant", "name", "Cafe " + slug, "slug", slug, "location", "Pune",
        "planId", planId, "adminName", "Asha", "adminEmail", slug + "@example.test", "trialDays", 14));
    assertEquals(201, r.status(), r.body().toString());
    assertTrue(r.body().path("invited").asBoolean());
    return r.body().path("tenant");
  }

  @Test
  void theConsoleSignInTakesOnlyPlatformOwners() {
    Res owner = anon().post("/auth/login", Map.of("email", "owner@sindus.test", "password", "demo1234", "area", "console"));
    Res wrong = anon().post("/auth/login", Map.of("email", "owner@sindus.test", "password", "not-it-at-all", "area", "console"));
    assertEquals(401, owner.status());
    assertEquals(wrong.body(), owner.body(), "a right password for a business account looks the same as a wrong one");
    assertEquals(200, anon().post("/auth/login", Map.of("email", "owner@sindus.test", "password", "demo1234")).status());
    assertEquals(200, anon().post("/auth/login", Map.of("email", "platform@courthub.test", "password", "demo1234", "area", "console")).status());
  }

  @Test
  void onlyPlatformOwnersReachTheConsoleAndChangesNeedAFreshSecondStep() {
    Api owner = login("owner@sindus.test", "demo1234");
    String id = platform().get("/platform/overview").body().path("tenants").get(0).path("id").asText();
    for (String p : List.of("/platform/entitlements", "/platform/activity", "/platform/tenants/" + id)) {
      assertEquals(401, anon().get(p).status(), p);
      assertEquals(403, owner.get(p).status(), p);
      assertEquals(200, platform().get(p).status(), p);
    }
    assertEquals(403, owner.post("/platform/plans", plan(unique("Nope"), List.of())).status());
    Api stale = platformAs("platform@courthub.test", 20 * 60);
    assertEquals("REAUTH_REQUIRED", stale.post("/platform/plans", plan(unique("Nope"), List.of())).code());
    assertEquals("REAUTH_REQUIRED", stale.delete("/platform/plans/basic").code());
    assertEquals("REAUTH_REQUIRED", stale.patch("/platform/tenants/" + id, Map.of("status", "suspended")).code());
  }

  @Test
  void aPlanIsCreatedOffSaleThenOfferedThenRetired() {
    Api platform = platform();
    String name = unique("Starter");
    Res made = platform.post("/platform/plans", plan(name, List.of("kiosk")));
    assertEquals(201, made.status(), made.body().toString());
    JsonNode p = find(made.body().path("plans"), "name", name);
    String id = p.path("id").asText();
    assertFalse(p.path("onSale").asBoolean());
    assertEquals("all", p.path("audience").asText());
    assertEquals("NAME_TAKEN", platform.post("/platform/plans", plan(name.toUpperCase(), List.of())).code());

    // Off sale: not at sign-up, and a self sign-up cannot choose it by guessing its id.
    assertEquals(null, find(anon().get("/signup/plans").body().path("plans"), "id", id));
    String slug = unique("self");
    Map<String, Object> signup = Map.of("businessType", "restaurant", "name", "Self", "slug", slug, "planId", id, "ownerName", "O",
        "email", slug + "@example.test", "password", "owner-pass-1", "website", "");
    assertEquals(400, anon().post("/signup", signup).status());

    Map<String, Object> edit = plan(name, List.of("kiosk"));
    edit.put("onSale", true);
    edit.put("audience", "restaurant");
    assertEquals(200, platform.put("/platform/plans/" + id, edit).status());
    assertEquals("restaurant", find(anon().get("/signup/plans").body().path("plans"), "id", id).path("audience").asText());
    Res su = anon().post("/signup", signup);
    assertEquals(201, su.status(), su.body().toString());

    // In use: it cannot be deleted. Off sale again: its business keeps it, others are not offered it.
    assertEquals("PLAN_IN_USE", platform.delete("/platform/plans/" + id).code());
    edit.put("onSale", false);
    platform.put("/platform/plans/" + id, edit);
    Api owner = anon().as(su.body().path("token").asText());
    assertEquals(name, find(owner.get("/admin/billing").body().path("plans"), "id", id).path("name").asText());
    String other = unique("other");
    Api second = anon().as(anon().post("/signup", Map.of("businessType", "restaurant", "name", "Other", "slug", other, "planId", "solo", "ownerName", "O",
        "email", other + "@example.test", "password", "owner-pass-1", "website", "")).body().path("token").asText());
    assertEquals(null, find(second.get("/admin/billing").body().path("plans"), "id", id));
    assertEquals(400, second.post("/admin/billing/change-plan", Map.of("planId", id)).status());

    // An unused plan can go.
    String unused = unique("Unused");
    String unusedId = find(platform.post("/platform/plans", plan(unused, List.of())).body().path("plans"), "name", unused).path("id").asText();
    assertEquals(null, find(platform.delete("/platform/plans/" + unusedId).body().path("plans"), "id", unusedId));
    assertEquals(404, platform.delete("/platform/plans/" + unusedId).status());
  }

  @Test
  void aBusinessIsOnboardedByInvitationChangedAndSuspended() {
    Api platform = platform();
    String slug = unique("onb");
    String id = onboard(platform, slug, "basic").path("id").asText();
    // The owner chooses their own password from the email; nobody else ever knows it.
    String mail = jdbc.sql("SELECT body_text FROM emails WHERE to_email = ? AND template = 'account_ready'").param(slug + "@example.test").query(String.class).single();
    String token = mail.replaceAll("(?s).*/reset/([A-Za-z0-9_-]+).*", "$1");
    Res in = anon().post("/auth/reset", Map.of("token", token, "password", "asha-chose-this-1"));
    assertEquals(200, in.status(), in.body().toString());
    Api owner = anon().as(in.body().path("token").asText());

    String path = "/platform/tenants/" + id;
    assertEquals(200, platform.patch(path, Map.of("name", "Asha's Cafe", "location", "Mumbai")).status());
    assertEquals(400, platform.patch(path, Map.of("name", " ")).status());
    assertEquals(200, platform.patch(path, Map.of("planId", "pro")).status());
    assertEquals(200, platform.patch(path, Map.of("status", "suspended", "reason", "Unpaid invoice")).status());
    assertEquals(403, owner.get("/admin/features").status());
    assertEquals(200, platform.patch(path, Map.of("status", "active")).status());

    JsonNode d = platform.get(path).body();
    assertEquals("Asha's Cafe", d.path("tenant").path("name").asText());
    assertEquals("trialing", d.path("billing").path("status").asText());
    String manager = d.path("managers").get(0).path("id").asText();
    assertFalse(d.toString().toLowerCase().contains("password_hash") || d.toString().contains("passwordHash"));
    String log = d.path("activity").toString();
    for (String s : List.of("added on the Basic plan with a 14-day trial", "renamed to Asha's Cafe", "plan changed from Basic to Pro", "suspended (Unpaid invoice)", "reactivated")) {
      assertTrue(log.contains(s), s + " in " + log);
    }

    // A password link goes only to this business's own managers.
    assertEquals(200, platform.post(path + "/managers/" + manager + "/sign-in-link", Map.of()).status());
    assertEquals(1, jdbc.sql("SELECT COUNT(*) FROM emails WHERE to_email = ? AND template = 'reset_password'").param(slug + "@example.test").query(Integer.class).single());
    String otherId = onboard(platform, unique("onb"), "basic").path("id").asText();
    assertEquals(404, platform.post("/platform/tenants/" + otherId + "/managers/" + manager + "/sign-in-link", Map.of()).status());
  }

  @Test
  void entitlementsShowWhereEachFeatureComesFrom() {
    Api platform = platform();
    String id = onboard(platform, unique("ent"), "basic").path("id").asText();
    String base = "/platform/tenants/" + id + "/features/";
    platform.post(base + "kiosk", Map.of("kind", "paid", "months", 1, "reference", "UPI 123456"));
    platform.post(base + "bookings", Map.of("kind", "free", "note", "Pilot"));
    platform.post(base + "smart_menu", Map.of("kind", "free", "note", "Pilot"));
    platform.post(base + "smart_menu/stop", Map.of("reason", "Pilot over"));
    JsonNode on = find(platform.get("/platform/entitlements").body().path("tenants"), "id", id).path("on");
    assertEquals("paid", on.path("kiosk").path("source").asText());
    assertTrue(on.path("kiosk").has("until"));
    assertEquals("free", on.path("bookings").path("source").asText());
    assertFalse(on.path("bookings").has("until"));
    assertFalse(on.has("smart_menu"));
    // It agrees with the rule the app itself uses, for every business and feature.
    for (JsonNode t : platform.get("/platform/entitlements").body().path("tenants")) {
      var really = jdbc.sql("SELECT key FROM features f WHERE has_feature(?::uuid, f.key)").param(t.path("id").asText()).query(String.class).list();
      var shown = new java.util.HashSet<String>();
      t.path("on").fieldNames().forEachRemaining(shown::add);
      assertEquals(new java.util.HashSet<>(really), shown, t.path("name").asText());
    }
    platform.patch("/platform/tenants/" + id, Map.of("planId", "pro"));
    assertEquals("plan", find(platform.get("/platform/entitlements").body().path("tenants"), "id", id).path("on").path("kiosk").path("source").asText());

    String log = platform.get("/platform/activity?kind=entitlement").body().toString();
    assertTrue(log.contains("stopped (Pilot over)"), log);
    assertFalse(log.contains("plan changed"));
    assertEquals(400, platform.get("/platform/activity?kind=nope").status());
  }
}
