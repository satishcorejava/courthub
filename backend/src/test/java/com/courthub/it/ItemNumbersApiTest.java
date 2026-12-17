package com.courthub.it;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.fasterxml.jackson.databind.JsonNode;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;
import org.junit.jupiter.api.Test;

/** Item numbers for the counter keypad: every item has one, unique within the business. */
class ItemNumbersApiTest extends ApiTestBase {

  @Test
  void everyItemHasAUniqueNumberOnTheCounter() {
    JsonNode items = metroAdmin().get("/counter").body().path("items");
    Set<Integer> seen = new HashSet<>();
    for (JsonNode i : items) {
      assertTrue(i.path("code").isInt(), "numbered: " + i);
      assertTrue(seen.add(i.path("code").asInt()), "unique: " + i.path("code"));
    }
    assertTrue(seen.size() > 3);
  }

  @Test
  void newItemsGetTheNextNumberAndOwnersCanChangeIt() {
    Api owner = metroAdmin();
    String stall = owner.get("/admin/stalls").body().path("stalls").get(0).path("id").asText();
    JsonNode existing = owner.get("/admin/items?stallId=" + stall).body().path("items");
    int max = 0;
    for (JsonNode i : existing) max = Math.max(max, i.path("code").asInt());
    int otherCode = existing.get(0).path("code").asInt();

    JsonNode a = owner.post("/admin/items", Map.of("stallId", stall, "name", "Keypad Test A", "priceCents", 1000)).body().path("item");
    assertEquals(max + 1, a.path("code").asInt(), "next number in the stall");

    Res clash = owner.patch("/admin/items/" + a.path("id").asText(), Map.of("code", otherCode));
    assertEquals(409, clash.status());
    assertEquals("CODE_TAKEN", clash.body().path("code").asText());
    // The edit form sends every changed field at once; a taken number saves none of them.
    Res formClash = owner.patch("/admin/items/" + a.path("id").asText(),
        Map.of("name", "Renamed In Form", "description", "New words", "priceCents", 2500, "code", otherCode));
    assertEquals(409, formClash.status());
    int seen = 0;
    for (JsonNode i : owner.get("/admin/items?stallId=" + stall).body().path("items")) {
      if (i.path("id").asText().equals(a.path("id").asText())) {
        assertEquals("Keypad Test A", i.path("name").asText());
        assertEquals(1000, i.path("priceCents").asInt());
        seen++;
      }
    }
    assertEquals(1, seen, "the new item is in the list");
    Res form = owner.patch("/admin/items/" + a.path("id").asText(),
        Map.of("name", "Keypad Test A2", "description", "Edited", "priceCents", 1250, "isVeg", false));
    assertEquals(200, form.status(), form.body().toString());
    assertEquals("Keypad Test A2", form.body().path("item").path("name").asText());
    assertEquals("Edited", form.body().path("item").path("description").asText());
    assertEquals(1250, form.body().path("item").path("priceCents").asInt());
    assertEquals(false, form.body().path("item").path("isVeg").asBoolean());
    assertEquals(400, owner.patch("/admin/items/" + a.path("id").asText(), Map.of("code", 0)).status());
    assertEquals(400, owner.patch("/admin/items/" + a.path("id").asText(), Map.of("code", 1.5)).status());
    assertEquals(400, owner.patch("/admin/items/" + a.path("id").asText(), Map.of("code", "12")).status());

    Res changed = owner.patch("/admin/items/" + a.path("id").asText(), Map.of("code", 9876));
    assertEquals(200, changed.status(), changed.body().toString());
    assertEquals(9876, changed.body().path("item").path("code").asInt());
    // Keeping its own number is fine.
    assertEquals(200, owner.patch("/admin/items/" + a.path("id").asText(), Map.of("code", 9876)).status());

    assertEquals(409, owner.post("/admin/items", Map.of("stallId", stall, "name", "Keypad Test B", "priceCents", 1000, "code", 9876)).status());
    JsonNode b = owner.post("/admin/items", Map.of("stallId", stall, "name", "Keypad Test B", "priceCents", 1000, "code", 9877)).body().path("item");
    assertEquals(9877, b.path("code").asInt());

    // A removed item frees its number.
    assertEquals(200, owner.delete("/admin/items/" + b.path("id").asText()).status());
    assertEquals(200, owner.patch("/admin/items/" + a.path("id").asText(), Map.of("code", 9877)).status());

    // Numbers are per business: another business may use the same one.
    Api sindus = login("owner@sindus.test", "demo1234");
    String sStall = sindus.get("/admin/stalls").body().path("stalls").get(0).path("id").asText();
    assertEquals(201, sindus.post("/admin/items", Map.of("stallId", sStall, "name", "Same Number", "priceCents", 500, "code", 9877)).status());
  }
}
