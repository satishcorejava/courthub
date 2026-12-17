package com.courthub.it;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.fasterxml.jackson.databind.JsonNode;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

/** Table service: tables and QR codes, waiters, rounds to the kitchens, guest QR orders, split bills. */
class TablesApiTest extends ApiTestBase {

  private static JsonNode table(Api a, String label) {
    for (JsonNode t : a.get("/tables/floor").body().path("tables")) if (t.path("label").asText().equals(label)) return t;
    throw new AssertionError("no table " + label);
  }

  private static String qr(Api owner, String label) {
    for (JsonNode t : owner.get("/tables/setup").body().path("tables")) if (t.path("label").asText().equals(label)) return t.path("qrToken").asText();
    throw new AssertionError("no table " + label);
  }

  private static boolean kitchenHas(Api owner, String stallId, String tableLabel, int round) {
    for (JsonNode tk : owner.get("/kitchen/stalls/" + stallId + "/tickets").body().path("tickets")) {
      if (tk.path("tableLabel").asText().equals(tableLabel) && tk.path("round").asInt() == round) return true;
    }
    return false;
  }

  private static Map<String, Object> items(JsonNode item, int qty) {
    return Map.of("items", List.of(Map.of("itemId", item.path("id").asText(), "qty", qty)));
  }

  @Test
  void restaurantRunsTablesFromSeatingToSettledSplitBill() {
    Api owner = login("owner@sindus.test", "demo1234");
    // Restaurants have table service on; set up a numbered range in an area.
    assertTrue(owner.get("/tables/setup").body().path("settings").path("tableService").asBoolean());
    var added = owner.post("/tables/setup", Map.of("area", "Test Hall", "prefix", "Q", "from", 1, "to", 3, "seats", 2));
    assertEquals(201, added.status(), added.body().toString());
    assertEquals(3, added.body().path("added").asInt());
    assertEquals(409, owner.post("/tables/setup", Map.of("label", "q2")).status(), "labels are unique, any case");

    // A waiter account works the floor.
    assertEquals(201, owner.post("/admin/users", Map.of("name", "Test Waiter", "email", "waiter@sindus.test", "password", "waiter1234", "role", "waiter")).status());
    Api waiter = login("waiter@sindus.test", "waiter1234");
    assertEquals(403, waiter.get("/counter").status(), "waiters do not bill at the counter");
    assertEquals(403, waiter.get("/tables/setup").status(), "waiters do not set up tables");
    assertEquals("free", table(waiter, "Q1").path("status").asText());

    JsonNode menu = waiter.get("/tables/menu").body();
    JsonNode item = null;
    for (JsonNode i : menu.path("items")) if (i.path("isAvailable").asBoolean()) { item = i; break; }
    String stall = item.path("stallId").asText();
    long price = item.path("priceCents").asLong();

    // Seat, then send round 1: the kitchen sees it with the table and round.
    String q1 = table(waiter, "Q1").path("id").asText();
    var seat = waiter.post("/tables/" + q1 + "/seat", Map.of("guests", 2));
    assertEquals(201, seat.status(), seat.body().toString());
    String order = seat.body().path("order").path("id").asText();
    assertEquals(409, waiter.post("/tables/" + q1 + "/seat", Map.of()).status(), "a table holds one open bill");
    assertEquals("seated", table(waiter, "Q1").path("status").asText());
    var r1 = waiter.post("/tables/" + q1 + "/rounds", items(item, 2));
    assertEquals(201, r1.status(), r1.body().toString());
    assertEquals(order, r1.body().path("order").path("id").asText(), "rounds go onto the open bill");
    assertEquals(2 * price, r1.body().path("order").path("subtotalCents").asLong());
    assertEquals("ordered", table(waiter, "Q1").path("status").asText());
    assertEquals("Test Waiter", table(waiter, "Q1").path("waiterName").asText());
    assertTrue(kitchenHas(owner, stall, "Q1", 1));
    // Open tables are not "to pay at the counter", and not on the pickup board.
    for (JsonNode w : owner.get("/counter").body().path("waiting")) assertFalse(w.path("id").asText().equals(order));

    // A guest orders from the table's QR code: held for a staff OK, not on the bill or the kitchen screen yet.
    String token = qr(owner, "Q1");
    JsonNode guestView = anon().get("/public/tables/" + token).body();
    assertEquals("Q1", guestView.path("table").path("label").asText());
    assertEquals(2 * price, guestView.path("bill").path("subtotalCents").asLong());
    var g = anon().post("/public/tables/" + token + "/order", items(item, 1));
    assertEquals(201, g.status(), g.body().toString());
    assertTrue(g.body().path("confirm").asBoolean());
    assertEquals(2 * price, g.body().path("bill").path("subtotalCents").asLong(), "held round is not billed");
    assertEquals(409, anon().post("/public/tables/" + token + "/order", items(item, 1)).status(), "one waiting guest order at a time");
    assertFalse(kitchenHas(owner, stall, "Q1", 2));
    assertEquals(1, table(waiter, "Q1").path("heldRounds").asInt());
    assertEquals(409, waiter.post("/tables/seatings/" + order + "/settle",
        Map.of("payments", List.of(Map.of("method", "cash", "amountCents", 1)))).status(), "settle waits for the guest order");
    var ok = waiter.post("/tables/seatings/" + order + "/held/2", Map.of("accept", true));
    assertEquals(200, ok.status(), ok.body().toString());
    assertEquals(3 * price, ok.body().path("order").path("subtotalCents").asLong());
    assertTrue(kitchenHas(owner, stall, "Q1", 2));
    // A second guest order is turned down: it disappears.
    anon().post("/public/tables/" + token + "/order", items(item, 5));
    assertEquals(200, waiter.post("/tables/seatings/" + order + "/held/3", Map.of("accept", false)).status());
    assertEquals(3 * price, waiter.get("/tables/seatings/" + order).body().path("order").path("subtotalCents").asLong());
    assertEquals(409, waiter.post("/tables/seatings/" + order + "/held/3", Map.of("accept", false)).status());

    // Guests call the waiter; it shows until cleared.
    assertEquals(200, anon().post("/public/tables/" + token + "/call", Map.of("kind", "waiter")).status());
    assertEquals("waiter", table(waiter, "Q1").path("callKind").asText());
    waiter.post("/tables/" + q1 + "/call/clear", Map.of());
    assertTrue(table(waiter, "Q1").path("callKind").isMissingNode() || table(waiter, "Q1").path("callKind").isNull());

    // Voiding: a line the kitchen has not started can go; once started, only a manager can remove it.
    JsonNode bill = waiter.get("/tables/seatings/" + order).body().path("order");
    JsonNode t1 = bill.path("tickets").get(0), t2 = bill.path("tickets").get(1);
    assertEquals(1, t1.path("round").asInt());
    owner.patch("/kitchen/tickets/" + t1.path("id").asText(), Map.of("status", "preparing"));
    long line1 = t1.path("lines").get(0).path("id").asLong();
    assertEquals(403, waiter.delete("/tables/lines/" + line1).status());
    long line2 = t2.path("lines").get(0).path("id").asLong();
    assertEquals(200, waiter.delete("/tables/lines/" + line2).status());
    assertEquals(2 * price, waiter.get("/tables/seatings/" + order).body().path("order").path("subtotalCents").asLong());

    // Food is ready, then served.
    owner.patch("/kitchen/tickets/" + t1.path("id").asText(), Map.of("status", "ready"));
    assertEquals("ready", table(waiter, "Q1").path("status").asText());
    assertEquals(200, waiter.post("/tables/tickets/" + t1.path("id").asText() + "/served", Map.of()).status());
    assertEquals("served", table(waiter, "Q1").path("status").asText());

    // Move to Q2; merge Q3's bill into it.
    String q2 = table(waiter, "Q2").path("id").asText(), q3 = table(waiter, "Q3").path("id").asText();
    assertEquals(200, waiter.patch("/tables/seatings/" + order, Map.of("tableId", q2)).status());
    assertEquals("free", table(waiter, "Q1").path("status").asText());
    assertEquals(order, table(waiter, "Q2").path("orderId").asText());
    String other = waiter.post("/tables/" + q3 + "/rounds", items(item, 1)).body().path("order").path("id").asText();
    assertEquals(409, waiter.patch("/tables/seatings/" + order, Map.of("tableId", q3)).status(), "cannot move onto an occupied table");
    var merged = waiter.post("/tables/seatings/" + other + "/merge", Map.of("intoId", order));
    assertEquals(200, merged.status(), merged.body().toString());
    assertEquals(3 * price, merged.body().path("order").path("subtotalCents").asLong());
    assertEquals("free", table(waiter, "Q3").path("status").asText());

    // Discounts: not by waiters; the owner gives one, tax is on the discounted amount.
    assertEquals(403, waiter.patch("/tables/seatings/" + order, Map.of("discountCents", 100)).status());
    assertEquals(400, owner.patch("/tables/seatings/" + order, Map.of("discountCents", 3 * price + 1)).status());
    JsonNode disc = owner.patch("/tables/seatings/" + order, Map.of("discountCents", 100)).body().path("order");
    long total = disc.path("totalCents").asLong();
    assertEquals(3 * price - 100 + Math.round((3 * price - 100) * 0.05), total);

    // Split bill: the parts must add up; cash change is returned.
    long cashPart = total / 2, upiPart = total - cashPart;
    assertEquals(400, waiter.post("/tables/seatings/" + order + "/settle",
        Map.of("payments", List.of(Map.of("method", "cash", "amountCents", cashPart)))).status());
    var settled = waiter.post("/tables/seatings/" + order + "/settle", Map.of(
        "payments", List.of(Map.of("method", "cash", "amountCents", cashPart), Map.of("method", "upi", "amountCents", upiPart, "ref", "UPI123")),
        "cashTenderedCents", cashPart + 500));
    assertEquals(200, settled.status(), settled.body().toString());
    assertEquals(500, settled.body().path("changeCents").asLong());
    assertEquals("paid", settled.body().path("order").path("paymentStatus").asText());
    assertEquals(2, settled.body().path("payments").size());
    assertEquals("free", table(waiter, "Q2").path("status").asText());
    assertEquals(409, waiter.post("/tables/seatings/" + order + "/settle",
        Map.of("payments", List.of(Map.of("method", "cash", "amountCents", total)))).status());

    // The closing report counts each part under its own method and person.
    JsonNode report = owner.get("/counter/report?tz=Asia/Kolkata").body();
    long tableCash = 0, tableUpi = 0;
    for (JsonNode r : report.path("taken")) {
      if (!r.path("source").asText().equals("table")) continue;
      if (r.path("method").asText().equals("cash")) tableCash += r.path("totalCents").asLong();
      if (r.path("method").asText().equals("upi")) tableUpi += r.path("totalCents").asLong();
    }
    assertEquals(cashPart, tableCash);
    assertEquals(upiPart, tableUpi);
    boolean waiterListed = false;
    for (JsonNode p : report.path("byPerson")) if (p.path("name").asText().equals("Test Waiter")) waiterListed = true;
    assertTrue(waiterListed);

    // A table opened by mistake can be freed while its bill is empty.
    String again = waiter.post("/tables/" + q1 + "/seat", Map.of()).body().path("order").path("id").asText();
    assertEquals(200, waiter.delete("/tables/seatings/" + again).status());
    assertEquals("free", table(waiter, "Q1").path("status").asText());

    // Tables with guests cannot be removed; free ones can.
    waiter.post("/tables/" + q1 + "/rounds", items(item, 1));
    assertEquals(409, owner.delete("/tables/setup/" + q1).status());
    assertEquals(200, owner.delete("/tables/setup/" + q3).status());
  }

  @Test
  void tableServiceIsOffForFoodCourtsAndQrCodesAreSecret() {
    Api metro = metroAdmin();
    assertFalse(metro.get("/tables/setup").body().path("settings").path("tableService").asBoolean());
    assertEquals(403, metro.get("/tables/floor").status());
    assertEquals(201, metro.post("/tables/setup", Map.of("label", "F1")).status());
    String token = qr(metro, "F1");
    assertEquals(403, anon().get("/public/tables/" + token).status(), "guests cannot order while it is off");
    assertEquals(404, anon().get("/public/tables/0123456789abcdef01234567").status());
    assertEquals(404, anon().get("/public/tables/not-a-token").status());

    // Switching it on works; a new QR code retires the old one.
    assertEquals(200, metro.patch("/tables/settings", Map.of("tableService", true)).status());
    assertEquals(200, anon().get("/public/tables/" + token).status());
    String id = table(metro, "F1").path("id").asText();
    metro.patch("/tables/setup/" + id, Map.of("newQr", true));
    assertEquals(404, anon().get("/public/tables/" + token).status());
    // Another business cannot see or use these tables.
    Api sindus = login("owner@sindus.test", "demo1234");
    assertEquals(404, sindus.post("/tables/" + id + "/seat", Map.of()).status());
    metro.patch("/tables/settings", Map.of("tableService", false));
  }
}
