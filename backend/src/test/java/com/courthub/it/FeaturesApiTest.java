package com.courthub.it;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.fasterxml.jackson.databind.JsonNode;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.Test;

/** Plans and add-ons: what a plan leaves out is really locked, owners ask for it, the platform switches it on and off. */
class FeaturesApiTest extends ApiTestBase {

  private static JsonNode feature(JsonNode view, String key) {
    for (JsonNode f : view.path("features")) if (f.path("key").asText().equals(key)) return f;
    throw new AssertionError("no feature " + key + " in " + view);
  }

  private Res kioskOrder() {
    JsonNode item = firstItem("tech-park");
    return anon().post("/public/courts/tech-park/orders", Map.of("channel", "kiosk", "customerName", "",
        "items", List.of(Map.of("itemId", item.path("id").asText(), "qty", 1))));
  }

  @Test
  void basicPlanFeaturesAreLockedUntilThePlatformSwitchesThemOn() {
    Api owner = login("admin@techpark.test", "demo1234");
    String tenantId = jdbc.sql("SELECT id FROM tenants WHERE slug = 'tech-park'").query(UUID.class).single().toString();

    // Basic includes no add-ons; the seeded kiosk request shows.
    JsonNode mine = owner.get("/admin/features").body();
    assertEquals("basic", mine.path("plan").path("id").asText());
    JsonNode kiosk = feature(mine, "kiosk");
    assertFalse(kiosk.path("on").asBoolean());
    assertEquals("none", kiosk.path("source").asText());
    assertTrue(kiosk.has("requestedAt"));
    assertEquals(99900, kiosk.path("priceCents").asLong());
    // The staff app gets the features that are on: only the menu languages Tech Park kept from before add-ons.
    assertEquals("[\"menu_languages\"]", owner.get("/auth/me").body().path("tenant").path("features").toString());
    assertEquals("legacy", feature(mine, "menu_languages").path("source").asText());

    // Every locked feature is refused by the API itself, not just hidden.
    Res r = kioskOrder();
    assertEquals(402, r.status(), r.body().toString());
    assertEquals("FEATURE_LOCKED", r.body().path("code").asText());
    assertEquals(402, owner.patch("/tables/settings", Map.of("tableService", true)).status());
    assertEquals(402, owner.put("/admin/categories/popular", Map.of("enabled", true)).status());
    assertEquals(402, owner.post("/counter/shift/open", Map.of("floatCents", 0)).status());
    assertFalse(owner.get("/counter/shift").body().path("available").asBoolean(true));
    String itemId = firstItem("tech-park").path("id").asText();
    assertEquals(402, owner.put("/admin/items/" + itemId + "/options", Map.of("groups", List.of())).status());

    // The owner asks for bookings; asking twice keeps one request.
    owner.post("/admin/features/bookings/request", Map.of());
    JsonNode asked = owner.post("/admin/features/bookings/request", Map.of()).body();
    assertTrue(feature(asked, "bookings").has("requestedAt"));
    assertEquals(1, jdbc.sql("SELECT COUNT(*) FROM feature_requests WHERE tenant_id = ?::uuid AND feature = 'bookings' AND handled_at IS NULL")
        .param(tenantId).query(Integer.class).single());

    // The platform sees the requests and turns the kiosk on, paid for two months.
    Api platform = platform();
    assertEquals(403, owner.get("/platform/features").status());
    JsonNode cat = platform.get("/platform/features").body();
    assertTrue(cat.path("requests").toString().contains("Tech Park"), cat.toString());
    assertTrue(cat.path("matrix").path("pro").toString().contains("kiosk"));
    assertEquals(400, platform.post("/platform/tenants/" + tenantId + "/features/kiosk", Map.of("kind", "paid", "months", 2)).status(),
        "a paid add-on needs the payment's reference");
    JsonNode on = platform.post("/platform/tenants/" + tenantId + "/features/kiosk",
        Map.of("kind", "paid", "months", 2, "reference", "UPI 1234 5678")).body();
    JsonNode k = feature(on, "kiosk");
    assertTrue(k.path("on").asBoolean());
    assertEquals("paid", k.path("source").asText());
    assertFalse(k.has("requestedAt"), "switching it on handles the request");
    assertEquals(199800, k.path("history").get(0).path("amountCents").asLong());
    OffsetDateTime until = OffsetDateTime.parse(k.path("until").asText());
    assertTrue(until.isAfter(OffsetDateTime.now().plusDays(55)) && until.isBefore(OffsetDateTime.now().plusDays(63)), until.toString());
    assertEquals(201, kioskOrder().status());
    assertTrue(owner.get("/auth/me").body().path("tenant").path("features").toString().contains("kiosk"));
    assertEquals(1, jdbc.sql("SELECT COUNT(*) FROM emails WHERE tenant_id = ?::uuid AND template = 'feature_on'").param(tenantId).query(Integer.class).single());

    // Paying again early adds the time on to the end, nothing is lost.
    JsonNode more = platform.post("/platform/tenants/" + tenantId + "/features/kiosk",
        Map.of("kind", "paid", "months", 1, "reference", "UPI 99")).body();
    OffsetDateTime later = OffsetDateTime.parse(feature(more, "kiosk").path("until").asText());
    assertTrue(later.isAfter(until.plusDays(27)), later + " vs " + until);

    // Free needs a reason; with one, Smart menu is on and the Popular section can be switched on.
    assertEquals(400, platform.post("/platform/tenants/" + tenantId + "/features/smart_menu", Map.of("kind", "free")).status());
    String day = java.time.LocalDate.now().plusDays(30).toString();
    JsonNode free = platform.post("/platform/tenants/" + tenantId + "/features/smart_menu", Map.of("kind", "free", "note", "Pilot", "until", day)).body();
    assertEquals("free", feature(free, "smart_menu").path("source").asText());
    assertEquals(200, owner.put("/admin/categories/popular", Map.of("enabled", true)).status());

    // The platform overview counts add-on revenue.
    JsonNode overview = platform.get("/platform/overview").body();
    assertTrue(overview.path("kpis").path("addOnMrrCents").asLong() >= 99900, overview.path("kpis").toString());

    // Stopping switches it off at once; stopping again, or a plan feature, is refused.
    JsonNode off = platform.post("/platform/tenants/" + tenantId + "/features/kiosk/stop", Map.of("reason", "Refunded")).body();
    assertFalse(feature(off, "kiosk").path("on").asBoolean());
    assertEquals(402, kioskOrder().status());
    assertEquals(409, platform.post("/platform/tenants/" + tenantId + "/features/kiosk/stop", Map.of()).status());
    String sindus = jdbc.sql("SELECT id FROM tenants WHERE slug = 'sindus'").query(UUID.class).single().toString();
    assertEquals(409, platform.post("/platform/tenants/" + sindus + "/features/table_service/stop", Map.of()).status());
    assertEquals(409, platform.post("/platform/tenants/" + sindus + "/features/table_service", Map.of("kind", "free", "note", "x")).status());
  }

  @Test
  void ownersSeeWhereEachFeatureComesFrom() {
    JsonNode mine = login("owner@sindus.test", "demo1234").get("/admin/features").body();
    assertEquals("plan", feature(mine, "table_service").path("source").asText());
    assertEquals("paid", feature(mine, "kiosk").path("source").asText());
    assertEquals("free", feature(mine, "cash_shifts").path("source").asText());
    assertTrue(feature(mine, "cash_shifts").path("until").isNull() || !feature(mine, "cash_shifts").has("until"));
    assertEquals("plan", feature(mine, "white_label").path("source").asText());
    assertTrue(mine.path("addOnMonthlyCents").asLong() > 0);
  }
}
