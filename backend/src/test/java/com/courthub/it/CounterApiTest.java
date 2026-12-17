package com.courthub.it;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.fasterxml.jackson.databind.JsonNode;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.Test;

/** Counter billing: the Cashier role, walk-in sales paid on the spot, taking payment for phone orders, closing report. */
class CounterApiTest extends ApiTestBase {

  Api newCashier() {
    String email = "cashier-" + UUID.randomUUID().toString().substring(0, 8) + "@metromall.test";
    Res made = metroAdmin().post("/admin/users", Map.of("name", "Counter One", "email", email, "password", "cashier-pass-1", "role", "cashier"));
    assertEquals(201, made.status(), made.body().toString());
    return login(email, "cashier-pass-1");
  }

  String itemId(Api a, String name) {
    for (JsonNode i : a.get("/counter").body().path("items")) if (i.path("name").asText().equals(name)) return i.path("id").asText();
    throw new AssertionError("no item " + name);
  }

  /** Price with this business's tax, as the server works it out. */
  long withTax(Api a, long subtotal) {
    long bp = a.get("/counter").body().path("business").path("taxRateBp").asLong();
    return subtotal + Math.round(subtotal * bp / 10000.0);
  }

  long cents(JsonNode n) {
    return n.asLong();
  }

  JsonNode report(Api a) {
    Res r = a.get("/counter/report?tz=Asia/Kolkata");
    assertEquals(200, r.status(), r.body().toString());
    return r.body();
  }

  @Test
  void cashierBillsAtTheCounterButCannotManageTheBusiness() {
    Api cashier = newCashier();
    assertEquals("cashier", cashier.get("/auth/me").body().path("user").path("role").asText());
    assertEquals(403, cashier.get("/admin/settings").status(), "no admin screens");
    assertEquals(403, cashier.get("/kitchen/stalls").status(), "no kitchen screens");
    assertEquals(403, login("burgerbarn@metromall.test", "demo1234").get("/counter").status(), "kitchen staff cannot bill");
    assertEquals(401, anon().get("/counter").status());

    String burger = itemId(cashier, "Classic Burger"); // ₹149, 5% tax
    Res sale = cashier.post("/counter/orders", Map.of("items", List.of(Map.of("itemId", burger, "qty", 2)),
        "paymentMethod", "cash", "cashTenderedCents", 50000));
    assertEquals(201, sale.status(), sale.body().toString());
    JsonNode o = sale.body().path("order");
    assertEquals("paid", o.path("paymentStatus").asText(), "paid on the spot");
    assertEquals("counter", o.path("source").asText());
    assertEquals("Counter", o.path("customerName").asText(), "default name");
    long total = withTax(cashier, 2 * 14900);
    assertEquals(total, o.path("totalCents").asLong());
    assertEquals(50000 - total, sale.body().path("changeCents").asLong());
    assertEquals("Counter One", o.path("takenBy").asText());
    assertEquals("new", o.path("tickets").get(0).path("status").asText(), "sent to the kitchen");

    // Short cash, empty cart and unknown methods are refused; card sales keep their slip number.
    assertEquals(400, cashier.post("/counter/orders", Map.of("items", List.of(Map.of("itemId", burger, "qty", 1)),
        "paymentMethod", "cash", "cashTenderedCents", 1000)).status());
    assertEquals(400, cashier.post("/counter/orders", Map.of("items", List.of(), "paymentMethod", "cash")).status());
    assertEquals(400, cashier.post("/counter/orders", Map.of("items", List.of(Map.of("itemId", burger, "qty", 1)), "paymentMethod", "cheque")).status());
    Res card = cashier.post("/counter/orders", Map.of("items", List.of(Map.of("itemId", burger, "qty", 1)),
        "paymentMethod", "card", "paymentRef", "AUTH-778812", "customerName", "Ravi"));
    assertEquals(201, card.status());
    assertEquals("AUTH-778812", card.body().path("order").path("paymentRef").asText());
    assertTrue(cashier.get("/counter").body().path("recent").findValues("number").stream()
        .anyMatch(n -> n.asInt() == card.body().path("order").path("number").asInt()), "listed under recent sales");
  }

  @Test
  void phoneOrdersArePaidAtTheCounter() {
    Api cashier = newCashier();
    String burger = itemId(cashier, "Classic Burger");
    Res placed = anon().post("/public/courts/metro-mall/orders", Map.of("customerName", "Asha", "paymentMethod", "cash",
        "items", List.of(Map.of("itemId", burger, "qty", 1))));
    String id = placed.body().path("order").path("id").asText();
    assertTrue(cashier.get("/counter").body().path("waiting").findValues("id").stream().anyMatch(n -> n.asText().equals(id)));

    Res paid = cashier.patch("/counter/orders/" + id + "/paid", Map.of("paymentMethod", "upi", "paymentRef", "UPI-4455"));
    assertEquals(200, paid.status(), paid.body().toString());
    assertEquals("paid", paid.body().path("order").path("paymentStatus").asText());
    assertEquals("upi", paid.body().path("order").path("paymentMethod").asText(), "records how they actually paid");
    assertEquals(409, cashier.patch("/counter/orders/" + id + "/paid", Map.of("paymentMethod", "cash")).status(), "only once");
    assertEquals(404, cashier.patch("/counter/orders/not-an-id/paid", Map.of()).status());
    // Another business's cashier cannot touch it.
    assertEquals(409, login("owner@sindus.test", "demo1234").patch("/counter/orders/" + id + "/paid", Map.of("paymentMethod", "cash")).status());
  }

  @Test
  void closingReportAddsUpTheDay() {
    Api cashier = newCashier();
    String burger = itemId(cashier, "Classic Burger");
    JsonNode before = report(cashier);
    long one = withTax(cashier, 14900), two = withTax(cashier, 2 * 14900);

    cashier.post("/counter/orders", Map.of("items", List.of(Map.of("itemId", burger, "qty", 1)), "paymentMethod", "cash"));
    Res card = cashier.post("/counter/orders", Map.of("items", List.of(Map.of("itemId", burger, "qty", 2)), "paymentMethod", "card"));
    // The owner refunds the card sale (handed back on the card machine; recorded here).
    Res refund = metroAdmin().patch("/admin/orders/" + card.body().path("order").path("id").asText() + "/payment", Map.of("status", "refunded"));
    assertEquals(200, refund.status(), refund.body().toString());

    JsonNode after = report(cashier);
    JsonNode b = before.path("totals"), a = after.path("totals");
    assertEquals(one + two, cents(a.path("takenCents")) - cents(b.path("takenCents")));
    assertEquals(two, cents(a.path("refundedCents")) - cents(b.path("refundedCents")));
    assertEquals(one, cents(a.path("cashInDrawerCents")) - cents(b.path("cashInDrawerCents")));
    assertEquals(2, a.path("orders").asLong() - b.path("orders").asLong());
    assertTrue(after.path("byPerson").findValues("name").stream().anyMatch(n -> n.asText().equals("Counter One")));
    assertEquals(400, cashier.get("/counter/report?tz=Mars/Base").status());
    assertEquals(400, cashier.get("/counter/report?date=16-12-2026").status());
  }

  @Test
  void upiIdIsCheckedAndShownAtTheCounter() {
    Api owner = login("owner@sindus.test", "demo1234");
    assertEquals(400, owner.patch("/admin/settings", Map.of("upiId", "not a upi id")).status());
    assertEquals(200, owner.patch("/admin/settings", Map.of("upiId", "sindus@okaxis")).status());
    assertEquals("sindus@okaxis", owner.get("/counter").body().path("business").path("upiId").asText());
    assertEquals(200, owner.patch("/admin/settings", Map.of("upiId", "")).status(), "can be cleared");
  }

  @Test
  void kioskOrdersWaitForPaymentAtTheCounter() {
    Api cashier = newCashier();
    String burger = itemId(cashier, "Classic Burger");
    // The kiosk sends no name and no payment method: it is always "pay at the counter".
    Res placed = anon().post("/public/courts/metro-mall/orders", Map.of("channel", "kiosk", "customerName", "",
        "items", List.of(Map.of("itemId", burger, "qty", 2))));
    assertEquals(201, placed.status(), placed.body().toString());
    JsonNode order = placed.body().path("order");
    assertEquals("Guest", order.path("customerName").asText());
    assertEquals("awaiting", order.path("paymentStatus").asText());
    assertTrue(placed.body().path("payment").isMissingNode(), "no online payment is started");
    String id = order.path("id").asText(), ticket = order.path("tickets").get(0).path("id").asText();

    // Held from the kitchen until paid…
    assertEquals(409, metroAdmin().patch("/kitchen/tickets/" + ticket, Map.of("status", "preparing")).status(), "unpaid kiosk order must not be cooked");
    JsonNode waiting = cashier.get("/counter").body().path("waiting");
    JsonNode mine = null;
    for (JsonNode w : waiting) if (w.path("id").asText().equals(id)) mine = w;
    assertTrue(mine != null, "kiosk order waits at the counter");
    assertEquals("kiosk", mine.path("source").asText());

    // …then the cashier takes the money and it goes to the kitchen.
    Res paid = cashier.patch("/counter/orders/" + id + "/paid", Map.of("paymentMethod", "cash"));
    assertEquals(200, paid.status(), paid.body().toString());
    assertEquals("paid", paid.body().path("order").path("paymentStatus").asText());
    assertEquals(200, metroAdmin().patch("/kitchen/tickets/" + ticket, Map.of("status", "preparing")).status());
    assertEquals(409, cashier.patch("/counter/orders/" + id + "/paid", Map.of("paymentMethod", "cash")).status(), "only once");

    // A kiosk order that timed out can still be paid when the customer turns up.
    String late = anon().post("/public/courts/metro-mall/orders", Map.of("channel", "kiosk",
        "items", List.of(Map.of("itemId", burger, "qty", 1)))).body().path("order").path("id").asText();
    jdbc.sql("UPDATE orders SET payment_status = 'expired' WHERE id = ?::uuid").param(late).update();
    assertEquals(200, cashier.patch("/counter/orders/" + late + "/paid", Map.of("paymentMethod", "upi")).status());

    // An ordinary unpaid online card order is not something the counter can mark paid.
    Res card = anon().post("/public/courts/metro-mall/orders", Map.of("customerName", "Ravi", "paymentMethod", "upi",
        "items", List.of(Map.of("itemId", burger, "qty", 1))));
    assertEquals(409, cashier.patch("/counter/orders/" + card.body().path("order").path("id").asText() + "/paid", Map.of("paymentMethod", "cash")).status());

    // The closing report shows kiosk takings separately.
    String today = java.time.LocalDate.now(java.time.ZoneId.of("Asia/Kolkata")).toString();
    JsonNode taken = cashier.get("/counter/report?date=" + today + "&tz=Asia/Kolkata").body().path("taken");
    boolean kioskRow = false;
    for (JsonNode r : taken) kioskRow |= "kiosk".equals(r.path("source").asText());
    assertTrue(kioskRow, taken.toString());
  }
}
