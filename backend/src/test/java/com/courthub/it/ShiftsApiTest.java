package com.courthub.it;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.fasterxml.jackson.databind.JsonNode;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.Test;

/** Cash drawer shifts: open with a float, cash in and out, blind count, close with a Z-report, history for the owner. */
class ShiftsApiTest extends ApiTestBase {

  @Test
  void drawerIsOpenedCountedAndClosed() {
    Api owner = login("owner@sindus.test", "demo1234");
    String email = "till-" + UUID.randomUUID().toString().substring(0, 8) + "@sindus.test";
    assertEquals(201, owner.post("/admin/users", Map.of("name", "Till Person", "email", email, "password", "till-pass-12", "role", "cashier")).status());
    Api cashier = login(email, "till-pass-12");

    JsonNode none = cashier.get("/counter/shift").body();
    assertFalse(none.path("shift").isObject(), none.toString());
    assertTrue(none.path("blind").asBoolean());
    assertEquals(500, none.path("notes").get(0).asInt());
    assertEquals(409, cashier.post("/counter/shift/movements", Map.of("kind", "out", "amountCents", 100, "reason", "x")).status(), "no shift open");
    assertEquals(409, cashier.post("/counter/shift/close", Map.of("countedCents", 0)).status());

    var opened = cashier.post("/counter/shift/open", Map.of("floatCents", 200000));
    assertEquals(200, opened.status(), opened.body().toString());
    assertEquals(200000, opened.body().path("shift").path("openingFloatCents").asLong());
    assertEquals(409, cashier.post("/counter/shift/open", Map.of("floatCents", 0)).status(), "one drawer, one open shift");

    // Sales during the shift: only cash changes the drawer.
    String item = firstItem("sindus").path("id").asText();
    var cashSale = cashier.post("/counter/orders", Map.of("paymentMethod", "cash", "items", List.of(Map.of("itemId", item, "qty", 2))));
    assertEquals(201, cashSale.status(), cashSale.body().toString());
    long cashTotal = cashSale.body().path("order").path("totalCents").asLong();
    var upiSale = cashier.post("/counter/orders", Map.of("paymentMethod", "upi", "items", List.of(Map.of("itemId", item, "qty", 1))));
    assertEquals(201, upiSale.status());
    long upiTotal = upiSale.body().path("order").path("totalCents").asLong();

    assertEquals(400, cashier.post("/counter/shift/movements", Map.of("kind", "out", "amountCents", 30000, "reason", " ")).status(), "a reason is needed");
    assertEquals(200, cashier.post("/counter/shift/movements", Map.of("kind", "out", "amountCents", 30000, "reason", "Milk from the dairy")).status());
    var moved = cashier.post("/counter/shift/movements", Map.of("kind", "in", "amountCents", 10000, "reason", "Change from the bank"));
    assertEquals(200, moved.status());

    // The cashier counts blind; the owner sees what the drawer should hold.
    JsonNode blind = moved.body().path("shift").path("cash");
    assertFalse(blind.has("expectedCents"), blind.toString());
    assertEquals(2, blind.path("movements").size());
    long expected = 200000 + cashTotal - 30000 + 10000;
    JsonNode ownerView = owner.get("/counter/shift").body();
    assertFalse(ownerView.path("blind").asBoolean());
    assertEquals(expected, ownerView.path("shift").path("cash").path("expectedCents").asLong(), ownerView.toString());

    // Closing: a total that disagrees with the notes is refused; a count ₹50 short is recorded as short.
    assertEquals(400, cashier.post("/counter/shift/close", Map.of()).status(), "a count is needed");
    assertEquals(400, cashier.post("/counter/shift/close", Map.of("counts", Map.of("500", 1), "countedCents", 1)).status());
    assertEquals(400, cashier.post("/counter/shift/close", Map.of("counts", Map.of("7", 1))).status(), "no ₹7 note");
    var closed = cashier.post("/counter/shift/close", Map.of("countedCents", expected - 5000, "note", "Gave extra change once"));
    assertEquals(200, closed.status(), closed.body().toString());
    JsonNode z = closed.body().path("shift");
    assertEquals(expected, z.path("expectedCashCents").asLong());
    assertEquals(-5000, z.path("differenceCents").asLong());
    assertEquals("Till Person", z.path("closedBy").asText());
    assertEquals(cashTotal + upiTotal, z.path("summary").path("totals").path("takenCents").asLong(), z.toString());
    assertEquals(30000, z.path("summary").path("cash").path("cashOutCents").asLong());
    assertFalse(cashier.get("/counter/shift").body().path("shift").isObject());
    assertEquals(expected - 5000, cashier.get("/counter/shift").body().path("lastFloat").asLong(), "suggested float for the next shift");

    // Counting by notes and coins works out the total.
    assertEquals(200, cashier.post("/counter/shift/open", Map.of("floatCents", 103000)).status());
    var byNotes = cashier.post("/counter/shift/close", Map.of("counts", Map.of("500", 2, "10", "3", "2", "")));
    assertEquals(200, byNotes.status(), byNotes.body().toString());
    assertEquals(103000, byNotes.body().path("shift").path("countedCashCents").asLong());
    assertEquals(0, byNotes.body().path("shift").path("differenceCents").asLong());
    assertEquals(2, byNotes.body().path("shift").path("counts").path("500").asInt());

    // History and Z-reports are for the owner.
    assertEquals(403, cashier.get("/counter/shifts").status());
    JsonNode list = owner.get("/counter/shifts").body().path("shifts");
    assertTrue(list.size() >= 2);
    assertEquals(0, list.get(0).path("differenceCents").asLong());
    assertEquals(-5000, list.get(1).path("differenceCents").asLong());
    var one = owner.get("/counter/shifts/" + list.get(1).path("id").asText());
    assertEquals(200, one.status());
    assertEquals("Gave extra change once", one.body().path("shift").path("note").asText());
  }
}
