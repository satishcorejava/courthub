package com.courthub.it;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.fasterxml.jackson.databind.JsonNode;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

/** Menu categories: separate from kitchen stations, ordered by the owner, shown on every menu, a whole section can be sold out. */
class MenuCategoriesApiTest extends ApiTestBase {

  private static List<String> ids(JsonNode arr) {
    List<String> out = new ArrayList<>();
    arr.forEach(n -> out.add(n.path("id").asText()));
    return out;
  }

  private static JsonNode byId(JsonNode arr, String id) {
    for (JsonNode n : arr) if (n.path("id").asText().equals(id)) return n;
    throw new AssertionError("not found " + id);
  }

  @Test
  void restaurantOwnerArrangesTheMenuInCategories() {
    Api owner = login("owner@sindus.test", "demo1234");
    // Existing menus keep working: every item already has a category (one per kitchen station).
    JsonNode all = owner.get("/admin/categories").body();
    assertFalse(all.path("perStall").asBoolean(), "a restaurant's categories are for the whole business");
    assertTrue(all.path("categories").size() >= 1);
    for (JsonNode i : all.path("items")) assertFalse(i.path("categoryId").isMissingNode() || i.path("categoryId").isNull(), i.toString());
    String stall = firstItem("sindus").path("stallId").asText();

    // A new "Test starters" category with two items of the same kitchen station.
    var made = owner.post("/admin/categories", Map.of("name", "Test starters", "emoji", "🥗"));
    assertEquals(201, made.status(), made.body().toString());
    String starters = made.body().path("id").asText();
    assertEquals(409, owner.post("/admin/categories", Map.of("name", "test STARTERS")).status(), "names are unique, any case");
    assertEquals(400, owner.post("/admin/categories", Map.of("name", " ")).status());
    String a = owner.post("/admin/items", Map.of("stallId", stall, "categoryId", starters, "name", "Test Soup", "priceCents", 9900))
        .body().path("item").path("id").asText();
    String b = owner.post("/admin/items", Map.of("stallId", stall, "categoryId", starters, "name", "Test Salad", "priceCents", 8900))
        .body().path("item").path("id").asText();
    assertEquals(starters, owner.get("/admin/items?stallId=" + stall).body().path("items").findValues("categoryId").stream()
        .map(JsonNode::asText).filter(starters::equals).findFirst().orElse(""));

    // Put the category first, and the salad before the soup: every menu follows.
    List<String> order = new ArrayList<>(List.of(starters));
    owner.put("/admin/categories/order", Map.of("ids", order));
    owner.put("/admin/categories/" + starters + "/items/order", Map.of("ids", List.of(b, a)));
    JsonNode menu = anon().get("/public/courts/sindus").body();
    List<String> guestCats = ids(menu.path("categories"));
    guestCats.remove("popular"); // the automatic section comes before the owner's own
    assertEquals(starters, guestCats.get(0));
    List<String> itemOrder = ids(menu.path("items"));
    assertTrue(itemOrder.indexOf(b) < itemOrder.indexOf(a), "the salad comes first");
    assertEquals(starters, byId(menu.path("items"), a).path("categoryId").asText());
    assertEquals(starters, owner.get("/counter").body().path("categories").get(0).path("id").asText(), "the counter has categories too");
    assertEquals(starters, owner.get("/tables/menu").body().path("categories").get(0).path("id").asText(), "and the Floor");
    assertEquals(400, owner.put("/admin/categories/" + starters + "/items/order", Map.of("ids", List.of(all.path("items").get(0).path("id").asText()))).status(),
        "only items of that category");

    // The whole section is sold out today: its items show sold out and cannot be ordered, anywhere.
    assertEquals(200, owner.patch("/admin/categories/" + starters, Map.of("isAvailable", false)).status());
    assertFalse(byId(anon().get("/public/courts/sindus").body().path("items"), a).path("isAvailable").asBoolean());
    var order1 = anon().post("/public/courts/sindus/orders", Map.of("customerName", "T", "paymentMethod", "cash",
        "items", List.of(Map.of("itemId", a, "qty", 1))));
    assertNotEquals(201, order1.status(), order1.body().toString());
    assertTrue(order1.body().path("error").asText().contains("sold out"), order1.body().toString());
    owner.patch("/admin/categories/" + starters, Map.of("isAvailable", true));
    assertTrue(byId(anon().get("/public/courts/sindus").body().path("items"), a).path("isAvailable").asBoolean());

    // A category with items cannot be deleted; move them out (several at once) first.
    var del = owner.delete("/admin/categories/" + starters);
    assertEquals(409, del.status());
    String other = owner.post("/admin/categories", Map.of("name", "Test more")).body().path("id").asText();
    var moved = owner.post("/admin/categories/" + other + "/items", Map.of("itemIds", List.of(a, b)));
    assertEquals(2, moved.body().path("moved").asInt(), moved.body().toString());
    assertEquals(200, owner.delete("/admin/categories/" + starters).status());
    assertFalse(ids(owner.get("/admin/categories").body().path("categories")).contains(starters));
    // Editing an item can move it too.
    String back = all.path("categories").get(0).path("id").asText();
    assertEquals(back, owner.patch("/admin/items/" + a, Map.of("categoryId", back)).body().path("item").path("categoryId").asText());
    owner.patch("/admin/items/" + b, Map.of("categoryId", back));
    assertEquals(200, owner.delete("/admin/categories/" + other).status());

    // Another business cannot touch these.
    assertEquals(404, metroAdmin().patch("/admin/categories/" + back, Map.of("name", "Hacked")).status());
  }

  @Test
  void foodCourtCategoriesBelongToOneStall() {
    Api metro = metroAdmin();
    JsonNode all = metro.get("/admin/categories").body();
    assertTrue(all.path("perStall").asBoolean());
    JsonNode items = all.path("items");
    String stallA = items.get(0).path("stallId").asText();
    String itemOfB = null;
    for (JsonNode i : items) if (!i.path("stallId").asText().equals(stallA)) { itemOfB = i.path("id").asText(); break; }
    assertEquals(400, metro.post("/admin/categories", Map.of("name", "Combos")).status(), "a food court category needs its stall");
    var made = metro.post("/admin/categories", Map.of("name", "Test combos", "stallId", stallA));
    assertEquals(201, made.status(), made.body().toString());
    String combos = made.body().path("id").asText();
    assertEquals(400, metro.post("/admin/categories/" + combos + "/items", Map.of("itemIds", List.of(itemOfB))).status(),
        "another stall's item cannot go in");
    assertEquals(200, metro.delete("/admin/categories/" + combos).status());
  }

  /** A window of an hour, starting `fromNow` minutes from now, in the business's time zone (India for the demos). */
  private static Map<String, Object> hoursFrom(int fromNow) {
    java.time.LocalTime now = java.time.LocalTime.now(java.time.ZoneId.of("Asia/Kolkata")).withSecond(0).withNano(0);
    return Map.of("days", List.of(1, 2, 3, 4, 5, 6, 7),
        "times", List.of(Map.of("from", now.plusMinutes(fromNow).toString(), "to", now.plusMinutes(fromNow + 60).toString())));
  }

  @Test
  void categoriesFollowTheirHoursAndChannels() {
    Api owner = login("owner@sindus.test", "demo1234");
    String stall = firstItem("sindus").path("stallId").asText();
    String cat = owner.post("/admin/categories", Map.of("name", "Test breakfast")).body().path("id").asText();
    String item = owner.post("/admin/items", Map.of("stallId", stall, "categoryId", cat, "name", "Test Idli", "priceCents", 6000))
        .body().path("item").path("id").asText();
    var cart = List.of(Map.of("itemId", item, "qty", 1));

    // Served from two hours from now: guests do not see it and cannot order it; the counter sees it greyed and can sell it.
    var saved = owner.patch("/admin/categories/" + cat, Map.of("hours", hoursFrom(120)));
    assertEquals(200, saved.status(), saved.body().toString());
    assertTrue(byId(saved.body().path("categories"), cat).path("hours").path("days").size() == 7);
    JsonNode guest = anon().get("/public/courts/sindus").body();
    assertFalse(ids(guest.path("categories")).contains(cat));
    assertFalse(ids(guest.path("items")).contains(item), "its items are not on the guest menu");
    var online = anon().post("/public/courts/sindus/orders", Map.of("customerName", "T", "paymentMethod", "cash", "items", cart));
    assertEquals(409, online.status(), online.body().toString());
    assertTrue(online.body().path("error").asText().contains("served"), online.body().toString());
    JsonNode counter = owner.get("/counter").body();
    assertFalse(byId(counter.path("categories"), cat).path("openNow").asBoolean(), "greyed at the counter");
    assertTrue(ids(counter.path("items")).contains(item));
    var sale = owner.post("/counter/orders", Map.of("items", cart, "paymentMethod", "cash"));
    assertEquals(201, sale.status(), "staff can still sell it: " + sale.body());

    // Being served now: on every menu again.
    owner.patch("/admin/categories/" + cat, Map.of("hours", hoursFrom(-30)));
    assertTrue(byId(anon().get("/public/courts/sindus").body().path("categories"), cat).path("openNow").asBoolean());
    assertEquals(400, owner.patch("/admin/categories/" + cat, Map.of("hours", Map.of("days", List.of(), "times", List.of()))).status());

    // Kiosk and counter only: not on the ordering page or a table's QR page, and not orderable there.
    owner.patch("/admin/categories/" + cat, Map.of("hours", "", "channels", List.of("kiosk", "counter")));
    assertFalse(ids(anon().get("/public/courts/sindus").body().path("items")).contains(item));
    assertFalse(ids(anon().get("/public/courts/sindus?channel=table").body().path("items")).contains(item));
    assertTrue(ids(anon().get("/public/courts/sindus?channel=kiosk").body().path("items")).contains(item));
    assertEquals(409, anon().post("/public/courts/sindus/orders", Map.of("customerName", "T", "paymentMethod", "cash", "items", cart)).status());
    assertEquals(201, anon().post("/public/courts/sindus/orders", Map.of("channel", "kiosk", "customerName", "", "items", cart)).status());
    assertFalse(ids(owner.get("/tables/menu").body().path("items")).contains(item), "not on the Floor either");
    assertEquals(400, owner.patch("/admin/categories/" + cat, Map.of("channels", List.of())).status(), "at least one place");

    // A photo and a colour for kiosk tiles.
    String png = "data:image/png;base64," + java.util.Base64.getEncoder().encodeToString(new byte[] {(byte) 0x89, 'P', 'N', 'G', 13, 10, 26, 10, 0});
    var withPhoto = owner.put("/admin/categories/" + cat + "/image", Map.of("image", png));
    assertEquals(200, withPhoto.status(), withPhoto.body().toString());
    String url = byId(withPhoto.body().path("categories"), cat).path("imageUrl").asText();
    assertTrue(url.startsWith("/api/public/categories/" + cat + "/image?v="), url);
    assertEquals(400, owner.patch("/admin/categories/" + cat, Map.of("color", "red")).status());
    assertEquals("#0f766e", owner.patch("/admin/categories/" + cat, Map.of("color", "#0F766E")).body().path("categories").findValues("color")
        .stream().map(JsonNode::asText).filter("#0f766e"::equals).findFirst().orElse(""));
    owner.delete("/admin/categories/" + cat + "/image");
    assertTrue(byId(owner.get("/admin/categories").body().path("categories"), cat).path("imageUrl").isMissingNode()
        || byId(owner.get("/admin/categories").body().path("categories"), cat).path("imageUrl").isNull());

    // Tidy up so the other tests see the usual demo menu.
    owner.delete("/admin/items/" + item);
    owner.delete("/admin/categories/" + cat);
  }

  @Test
  void popularSectionShowsTheTopSellersToGuests() {
    Api owner = login("owner@sindus.test", "demo1234");
    JsonNode menu = owner.get("/counter").body();
    List<String> sellable = new ArrayList<>();
    for (JsonNode i : menu.path("items")) if (i.path("isAvailable").asBoolean()) sellable.add(i.path("id").asText());
    String star = sellable.get(sellable.size() - 1); // sold far more than anything else in the last 14 days
    for (int n = 0; n < 3; n++) {
      var sale = owner.post("/counter/orders", Map.of("paymentMethod", "cash", "items", List.of(
          Map.of("itemId", star, "qty", 20), Map.of("itemId", sellable.get(0), "qty", 2), Map.of("itemId", sellable.get(1), "qty", 2))));
      assertEquals(201, sale.status(), sale.body().toString());
    }
    // Worked out once a day; turning it on again works it out afresh.
    assertEquals(200, owner.put("/admin/categories/popular", Map.of("enabled", true)).status());
    JsonNode guest = anon().get("/public/courts/sindus").body();
    JsonNode first = guest.path("categories").get(0);
    assertEquals("popular", first.path("id").asText(), guest.path("categories").toString());
    assertTrue(first.path("auto").asBoolean());
    assertEquals(star, first.path("itemIds").get(0).asText(), "the best seller first");
    assertTrue(first.path("itemIds").size() >= 3 && first.path("itemIds").size() <= 8);
    assertEquals(star, owner.get("/admin/categories").body().path("popular").path("itemIds").get(0).asText(), "the owner sees it too");
    assertEquals("popular", anon().get("/public/courts/sindus?channel=kiosk").body().path("categories").get(0).path("id").asText());
    assertNotEquals("popular", owner.get("/counter").body().path("categories").get(0).path("id").asText(), "not at the counter");

    // A sold-out item drops out of it (it stays in its own section).
    owner.patch("/admin/items/" + star, Map.of("isAvailable", false));
    assertFalse(ids(anon().get("/public/courts/sindus").body().path("categories")).isEmpty());
    JsonNode again = anon().get("/public/courts/sindus").body().path("categories").get(0);
    assertFalse(again.path("itemIds").toString().contains(star));
    owner.patch("/admin/items/" + star, Map.of("isAvailable", true));

    // The owner can turn it off.
    owner.put("/admin/categories/popular", Map.of("enabled", false));
    assertFalse(ids(anon().get("/public/courts/sindus").body().path("categories")).contains("popular"));
    assertFalse(owner.get("/admin/categories").body().path("popular").path("enabled").asBoolean());
    owner.put("/admin/categories/popular", Map.of("enabled", true));
  }

  @Test
  void wholeCategoryFromATemplate() {
    Api owner = login("owner@sindus.test", "demo1234");
    String stall = firstItem("sindus").path("stallId").asText();
    var bad = owner.post("/admin/categories/template", Map.of("name", "Test sweets", "emoji", "🍮", "stallId", stall,
        "items", List.of(Map.of("name", "Test Kheer", "priceCents", 9000), Map.of("name", "Test Halwa"))));
    assertEquals(400, bad.status(), "every item needs a price");
    assertFalse(owner.get("/admin/categories").body().path("categories").toString().contains("Test sweets"), "nothing half-made");
    assertEquals(400, owner.post("/admin/categories/template", Map.of("name", "Test sweets", "stallId", stall,
        "items", List.of(Map.of("name", "Test Kheer", "priceCents", 9000), Map.of("name", "test kheer", "priceCents", 9000)))).status());

    var made = owner.post("/admin/categories/template", Map.of("name", "Test sweets", "emoji", "🍮", "stallId", stall,
        "items", List.of(Map.of("name", "Test Kheer", "priceCents", 9000, "isVeg", true), Map.of("name", "Test Halwa", "priceCents", 8000))));
    assertEquals(201, made.status(), made.body().toString());
    String cat = made.body().path("id").asText();
    List<JsonNode> mine = new ArrayList<>();
    for (JsonNode i : made.body().path("items")) if (i.path("categoryId").asText().equals(cat)) mine.add(i);
    assertEquals(2, mine.size());
    assertEquals("Test Kheer", mine.get(0).path("name").asText(), "in the template's order");
    assertTrue(mine.get(0).path("code").asInt() > 0 && mine.get(1).path("code").asInt() > mine.get(0).path("code").asInt(), "numbered in the station's series");
    assertEquals(409, owner.post("/admin/categories/template", Map.of("name", "Test sweets", "stallId", stall,
        "items", List.of(Map.of("name", "Test Rabri", "priceCents", 9000)))).status(), "same name as a category");

    // Another business's station is refused.
    String metroStall = metroAdmin().get("/admin/categories").body().path("items").get(0).path("stallId").asText();
    assertEquals(400, owner.post("/admin/categories/template", Map.of("name", "Test other", "stallId", metroStall,
        "items", List.of(Map.of("name", "Test X", "priceCents", 100)))).status());

    for (JsonNode i : mine) owner.delete("/admin/items/" + i.path("id").asText());
    owner.delete("/admin/categories/" + cat);
  }
}
