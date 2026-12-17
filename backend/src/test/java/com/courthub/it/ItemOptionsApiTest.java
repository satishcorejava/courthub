package com.courthub.it;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.fasterxml.jackson.databind.JsonNode;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

/** Sizes and add-ons: the owner sets them up, every order prices them, the kitchen and the bill show them. */
class ItemOptionsApiTest extends ApiTestBase {

  private static String choice(JsonNode options, String name) {
    for (JsonNode g : options) for (JsonNode c : g.path("choices")) if (c.path("name").asText().equals(name)) return c.path("id").asText();
    throw new AssertionError("no choice " + name);
  }

  private static Map<String, Object> line(String itemId, int qty, String... choices) {
    return Map.of("itemId", itemId, "qty", qty, "options", List.of((Object[]) choices));
  }

  @Test
  void sizesAndAddOnsArePricedCheckedAndShown() {
    Api owner = login("owner@sindus.test", "demo1234");
    JsonNode item = firstItem("sindus");
    String id = item.path("id").asText();
    long base = item.path("priceCents").asLong();

    // Bad set-ups are refused.
    assertEquals(400, owner.put("/admin/items/" + id + "/options", Map.of("groups", List.of(
        Map.of("name", "Size", "min", 2, "max", 1, "choices", List.of(Map.of("name", "Regular")))))).status(), "min more than max");
    assertEquals(400, owner.put("/admin/items/" + id + "/options", Map.of("groups", List.of(
        Map.of("name", "Size", "min", 1, "max", 1, "choices", List.of())))).status(), "no choices");

    var saved = owner.put("/admin/items/" + id + "/options", Map.of("groups", List.of(
        Map.of("name", "Size", "min", 1, "max", 1, "choices", List.of(Map.of("name", "Regular", "priceCents", 0), Map.of("name", "Large", "priceCents", 5000))),
        Map.of("name", "Extras", "min", 0, "max", 1, "choices", List.of(Map.of("name", "Cheese", "priceCents", 2000), Map.of("name", "Sauce", "priceCents", 1000))))));
    assertEquals(200, saved.status(), saved.body().toString());
    JsonNode opts = saved.body().path("options");
    String regular = choice(opts, "Regular"), large = choice(opts, "Large"), cheese = choice(opts, "Cheese"), sauce = choice(opts, "Sauce");
    try {
      // Menus carry the options.
      JsonNode publicItem = null;
      for (JsonNode i : anon().get("/public/courts/sindus").body().path("items")) if (i.path("id").asText().equals(id)) publicItem = i;
      assertEquals(2, publicItem.path("options").size());
      boolean counterHas = false;
      for (JsonNode i : owner.get("/counter").body().path("items")) counterHas |= i.path("id").asText().equals(id) && i.path("options").size() == 2;
      assertTrue(counterHas, "the counter menu has the options");

      // A size must be chosen; extras are limited.
      assertEquals(400, owner.post("/counter/orders", Map.of("paymentMethod", "cash", "items", List.of(line(id, 1)))).status(), "size is required");
      assertEquals(400, owner.post("/counter/orders", Map.of("paymentMethod", "cash", "items", List.of(line(id, 1, regular, large)))).status(), "one size only");
      assertEquals(400, owner.post("/counter/orders", Map.of("paymentMethod", "cash", "items", List.of(line(id, 1, large, cheese, sauce)))).status(), "one extra at most");

      // Priced from the server; the same choices merge into one line, different ones stay apart.
      var sale = owner.post("/counter/orders", Map.of("paymentMethod", "cash", "items", List.of(
          line(id, 1, large, cheese), line(id, 1, cheese, large), line(id, 1, regular))));
      assertEquals(201, sale.status(), sale.body().toString());
      List<JsonNode> lines = new ArrayList<>();
      for (JsonNode tk : sale.body().path("order").path("tickets")) tk.path("lines").forEach(lines::add);
      assertEquals(2, lines.size());
      JsonNode big = lines.stream().filter(l -> l.path("qty").asInt() == 2).findFirst().orElseThrow();
      assertEquals(base + 7000, big.path("unitPriceCents").asLong());
      assertEquals("Large · Cheese", big.path("options").asText());
      JsonNode small = lines.stream().filter(l -> l.path("qty").asInt() == 1).findFirst().orElseThrow();
      assertEquals(base, small.path("unitPriceCents").asLong());
      assertEquals("Regular", small.path("options").asText());
      assertEquals(3 * base + 2 * 7000, sale.body().path("order").path("subtotalCents").asLong());

      // The kitchen sees the options.
      String stall = item.path("stallId").asText();
      boolean seen = false;
      for (JsonNode tk : owner.get("/kitchen/stalls/" + stall + "/tickets").body().path("tickets")) {
        for (JsonNode l : tk.path("lines")) seen |= "Large · Cheese".equals(l.path("options").asText());
      }
      assertTrue(seen);

      // A sold-out choice, and a choice that was removed, are refused.
      var soldOut = owner.put("/admin/items/" + id + "/options", Map.of("groups", List.of(
          Map.of("id", opts.get(0).path("id").asText(), "name", "Size", "min", 1, "max", 1, "choices", List.of(
              Map.of("id", regular, "name", "Regular", "priceCents", 0), Map.of("id", large, "name", "Large", "priceCents", 5000, "isAvailable", false))))));
      assertEquals(200, soldOut.status(), soldOut.body().toString());
      assertEquals(regular, choice(soldOut.body().path("options"), "Regular"), "kept choices keep their ids");
      var r1 = owner.post("/counter/orders", Map.of("paymentMethod", "cash", "items", List.of(line(id, 1, large))));
      assertEquals(409, r1.status());
      var r2 = owner.post("/counter/orders", Map.of("paymentMethod", "cash", "items", List.of(line(id, 1, regular, cheese))));
      assertEquals(409, r2.status(), "Extras were removed");
      assertEquals("ITEM_UNAVAILABLE", r2.body().path("code").asText());

      // Guests order with options from the public page too.
      var online = anon().post("/public/courts/sindus/orders", Map.of("customerName", "Opt", "paymentMethod", "cash",
          "items", List.of(line(id, 1, regular))));
      assertEquals(201, online.status(), online.body().toString());
    } finally {
      owner.put("/admin/items/" + id + "/options", Map.of("groups", List.of()));
    }
    // Without options the item orders as before.
    assertEquals(201, owner.post("/counter/orders", Map.of("paymentMethod", "cash", "items", List.of(Map.of("itemId", id, "qty", 1)))).status());
  }
}
