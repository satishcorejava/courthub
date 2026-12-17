package com.courthub.it;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.fasterxml.jackson.databind.JsonNode;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

/** Telugu / Tamil / Hindi / Kannada menu names: owner settings, editing, and what customers receive. */
class MenuLanguagesApiTest extends ApiTestBase {

  JsonNode item(JsonNode items, String name) {
    for (JsonNode i : items) if (i.path("name").asText().equals(name)) return i;
    throw new AssertionError("no item " + name);
  }

  @Test
  void demoMenusComeWithTranslations() {
    JsonNode court = anon().get("/public/courts/metro-mall").body();
    assertEquals(List.of("te", "ta", "hi", "kn"), JSON.convertValue(court.path("court").path("menuLanguages"), List.class));
    JsonNode biryani = item(court.path("items"), "Chicken Biryani");
    assertEquals("చికెన్ బిర్యానీ", biryani.path("translations").path("te").path("name").asText());
    assertEquals("ಚಿಕನ್ ಬಿರಿಯಾನಿ", biryani.path("translations").path("kn").path("name").asText());
    // Tech Park offers only Tamil and Kannada, so only those are sent.
    JsonNode dosa = item(anon().get("/public/courts/tech-park").body().path("items"), "Masala Dosa");
    assertEquals("மசாலா தோசை", dosa.path("translations").path("ta").path("name").asText());
    assertFalse(dosa.path("translations").has("hi"));
  }

  @Test
  void ownerChoosesLanguagesAndTranslatesItems() {
    Api owner = login("owner@sindus.test", "demo1234");
    JsonNode item = owner.get("/admin/items?stallId=" + owner.get("/admin/stalls").body().path("stalls").get(0).path("id").asText())
        .body().path("items").get(0);
    String id = item.path("id").asText();

    // Turn on Tamil too (order is normalised), reject unknown languages.
    Res s = owner.patch("/admin/settings", Map.of("menuLanguages", List.of("ta", "hi", "te", "ta")));
    assertEquals(200, s.status(), s.body().toString());
    assertEquals(List.of("te", "ta", "hi"), JSON.convertValue(s.body().path("tenant").path("menuLanguages"), List.class));
    assertEquals(400, owner.patch("/admin/settings", Map.of("menuLanguages", List.of("fr"))).status());

    Res saved = owner.patch("/admin/items/" + id, Map.of("translations", Map.of(
        "ta", Map.of("name", "  சோதனை பர்கர்  ", "description", "சுவையானது"),
        "hi", Map.of("name", "", "description", ""))));
    assertEquals(200, saved.status(), saved.body().toString());
    JsonNode tr = saved.body().path("item").path("translations");
    assertEquals("சோதனை பர்கர்", tr.path("ta").path("name").asText(), "spaces trimmed");
    assertFalse(tr.has("hi"), "an emptied translation is removed");
    assertFalse(tr.has("te"), "translations not sent are replaced as a whole");

    JsonNode pub = item(anon().onHost("sindus.localhost").get("/public/courts/sindus").body().path("items"), item.path("name").asText());
    assertEquals("சோதனை பர்கர்", pub.path("translations").path("ta").path("name").asText());
    assertEquals(item.path("name").asText(), pub.path("name").asText(), "English name is unchanged");

    // Switching Tamil off hides it from customers but keeps it for later.
    owner.patch("/admin/settings", Map.of("menuLanguages", List.of("te", "hi")));
    pub = item(anon().onHost("sindus.localhost").get("/public/courts/sindus").body().path("items"), item.path("name").asText());
    assertFalse(pub.path("translations").has("ta"));
    assertTrue(owner.get("/admin/items?stallId=" + item.path("stallId").asText()).body().path("items").findValues("translations")
        .stream().anyMatch(t -> t.has("ta")));
  }

  @Test
  void badTranslationsAreRefused() {
    Api owner = login("owner@sindus.test", "demo1234");
    String stall = owner.get("/admin/stalls").body().path("stalls").get(0).path("id").asText();
    String id = owner.get("/admin/items?stallId=" + stall).body().path("items").get(0).path("id").asText();
    assertEquals(400, owner.patch("/admin/items/" + id, Map.of("translations", Map.of("fr", Map.of("name", "Burger")))).status());
    assertEquals(400, owner.patch("/admin/items/" + id, Map.of("translations", Map.of("te", Map.of("name", "x".repeat(81))))).status());
    assertEquals(400, owner.patch("/admin/items/" + id, Map.of("translations", Map.of("te", Map.of("price", "1")))).status());
    assertEquals(400, owner.patch("/admin/items/" + id, Map.of("translations", Map.of("te", "బర్గర్"))).status());
    // 80 Telugu characters fit even though they take more bytes.
    assertEquals(200, owner.patch("/admin/items/" + id, Map.of("translations", Map.of("te", Map.of("name", "బ".repeat(80))))).status());
    // A new item can be created with its translations.
    Res created = owner.post("/admin/items", Map.of("stallId", stall, "name", "Masala Chai", "priceCents", 4000,
        "translations", Map.of("hi", Map.of("name", "मसाला चाय"))));
    assertEquals(201, created.status(), created.body().toString());
    assertEquals("मसाला चाय", created.body().path("item").path("translations").path("hi").path("name").asText());
  }

  @Test
  void ordersAndKitchensKeepEnglishNames() {
    JsonNode biryani = item(anon().get("/public/courts/metro-mall").body().path("items"), "Chicken Biryani");
    Res placed = anon().post("/public/courts/metro-mall/orders", Map.of("customerName", "Lang", "paymentMethod", "cash",
        "items", List.of(Map.of("itemId", biryani.path("id").asText(), "qty", 1))));
    assertEquals("Chicken Biryani", placed.body().path("order").path("tickets").get(0).path("lines").get(0).path("name").asText());
  }
}
