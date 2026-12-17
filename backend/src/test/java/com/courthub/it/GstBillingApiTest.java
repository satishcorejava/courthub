package com.courthub.it;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.fasterxml.jackson.databind.JsonNode;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

/** GST bills end to end: settings, a rate per item, parcels with packaging, service charge on tables, the closing report. */
class GstBillingApiTest extends ApiTestBase {

  private static JsonNode item(Api owner, String name) {
    for (JsonNode i : owner.get("/counter").body().path("items")) if (i.path("name").asText().equals(name)) return i;
    throw new AssertionError("no item " + name);
  }

  @Test
  void restaurantBillsWithGstPerItemRateParcelAndServiceCharge() {
    Api owner = login("owner@sindus.test", "demo1234");
    assertEquals(400, owner.patch("/admin/settings", Map.of("taxMode", "gst")).status(), "GST bills need a GSTIN");
    assertEquals(400, owner.patch("/admin/settings", Map.of("taxMode", "gst", "gstin", "27AAPFU0939F1ZW")).status(), "checked GSTIN");
    var saved = owner.patch("/admin/settings", Map.of("taxMode", "gst", "gstin", "27aapfu0939f1zv", "legalName", "Sindu Foods Pvt Ltd",
        "taxRateBp", 500, "serviceChargeBp", 1000, "roundOff", true));
    assertEquals(200, saved.status(), saved.body().toString());
    assertEquals("27AAPFU0939F1ZV", saved.body().path("tenant").path("gstin").asText());
    try {
      // A drink at 18% with ₹10 packaging; everything else at the usual 5%.
      JsonNode menu = owner.get("/counter").body();
      JsonNode food = null, drink = null;
      for (JsonNode i : menu.path("items")) {
        if (!i.path("isAvailable").asBoolean()) continue;
        if (food == null) food = i;
        else if (drink == null && !i.path("stallId").asText().equals(food.path("stallId").asText())) drink = i;
      }
      var edited = owner.patch("/admin/items/" + drink.path("id").asText(), Map.of("taxRateBp", 1800, "packagingCents", 1000));
      assertEquals(200, edited.status(), edited.body().toString());
      assertEquals(1800, edited.body().path("item").path("taxRateBp").asInt());
      assertEquals(1800, item(owner, drink.path("name").asText()).path("taxRateBp").asInt(), "carts get the rate");
      assertEquals(500, item(owner, food.path("name").asText()).path("taxRateBp").asInt(), "others use the usual rate");
      long f = food.path("priceCents").asLong(), d = drink.path("priceCents").asLong();

      // Counter parcel: packaging charged, tax per rate, rounded to the rupee.
      Map<String, Object> sale = new HashMap<>(Map.of("paymentMethod", "upi", "parcel", true, "items",
          List.of(Map.of("itemId", food.path("id").asText(), "qty", 2), Map.of("itemId", drink.path("id").asText(), "qty", 1))));
      var r = owner.post("/counter/orders", sale);
      assertEquals(201, r.status(), r.body().toString());
      JsonNode o = r.body().path("order");
      long pre = 2 * f + d + 1000 + Math.round((2 * f + 1000) * 0.05) + Math.round(d * 0.18); // packaging at the usual rate
      assertTrue(o.path("parcel").asBoolean());
      assertEquals(1000, o.path("packagingCents").asLong());
      assertEquals(Math.round(pre / 100.0) * 100, o.path("totalCents").asLong());
      assertEquals(0, o.path("totalCents").asLong() % 100);
      JsonNode taxes = o.path("taxes");
      assertEquals("gst", taxes.path("mode").asText());
      assertEquals("27AAPFU0939F1ZV", taxes.path("gstin").asText());
      assertEquals(2, taxes.path("rates").size());
      assertEquals(1800, taxes.path("rates").get(1).path("rateBp").asInt());
      assertEquals(d, taxes.path("rates").get(1).path("taxableCents").asLong());
      assertEquals(2 * f + 1000, taxes.path("rates").get(0).path("taxableCents").asLong(), "packaging is taxed at the usual rate");

      // Not a parcel: no packaging.
      sale.put("parcel", false);
      assertEquals(0, owner.post("/counter/orders", sale).body().path("order").path("packagingCents").asLong());

      // Table bills get the service charge, taxed at the usual rate.
      Map<String, Object> table = Map.of("label", "GST1", "area", "GST Hall", "seats", 2);
      assertEquals(201, owner.post("/tables/setup", table).status());
      String tid = null;
      for (JsonNode tb : owner.get("/tables/floor").body().path("tables")) if (tb.path("label").asText().equals("GST1")) tid = tb.path("id").asText();
      var round = owner.post("/tables/" + tid + "/rounds", Map.of("items", List.of(Map.of("itemId", food.path("id").asText(), "qty", 1))));
      assertEquals(201, round.status(), round.body().toString());
      JsonNode bill = round.body().path("order");
      assertEquals(Math.round(f * 0.10), bill.path("serviceChargeCents").asLong());
      assertEquals(0, bill.path("packagingCents").asLong());
      long tablePre = f + bill.path("serviceChargeCents").asLong() + Math.round((f + bill.path("serviceChargeCents").asLong()) * 0.05);
      assertEquals(Math.round(tablePre / 100.0) * 100, bill.path("totalCents").asLong());
      String orderId = bill.path("id").asText();
      var settled = owner.post("/tables/seatings/" + orderId + "/settle",
          Map.of("payments", List.of(Map.of("method", "card", "amountCents", bill.path("totalCents").asLong())))); // card: other tests count the day's table cash
      assertEquals(200, settled.status(), settled.body().toString());

      // The closing report has tax by rate and the charges.
      JsonNode report = owner.get("/counter/report").body();
      boolean has18 = false;
      for (JsonNode row : report.path("taxByRate")) has18 |= row.path("rateBp").asInt() == 1800;
      assertTrue(has18, report.path("taxByRate").toString());
      assertTrue(report.path("charges").path("serviceChargeCents").asLong() > 0);
      assertTrue(report.path("charges").path("packagingCents").asLong() >= 1000);

      // Removing an item's own rate puts it back on the usual rate.
      owner.patch("/admin/items/" + drink.path("id").asText(), Map.of("taxRateBp", "", "packagingCents", 0));
      assertEquals(500, item(owner, drink.path("name").asText()).path("taxRateBp").asInt());
      assertFalse(owner.get("/admin/items?stallId=" + drink.path("stallId").asText()).body().toString().contains("\"taxRateBp\":1800"));
    } finally {
      owner.patch("/admin/settings", Map.of("taxMode", "simple", "gstin", "", "serviceChargeBp", 0, "roundOff", false));
    }
  }
}
