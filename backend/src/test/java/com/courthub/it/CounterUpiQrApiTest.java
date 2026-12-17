package com.courthub.it;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.fasterxml.jackson.databind.JsonNode;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

/** Counter UPI by a one-time QR: the sale waits away from the kitchens until the payment is confirmed. */
class CounterUpiQrApiTest extends ApiTestBase {

  private boolean onKitchen(Api a, String stallId, int number) {
    for (JsonNode tk : a.get("/kitchen/stalls/" + stallId + "/tickets").body().path("tickets")) {
      if (tk.path("orderNumber").asInt() == number || tk.path("number").asInt() == number) return true;
    }
    return false;
  }

  @Test
  void qrSaleIsHeldUntilPaidAndCanBeCancelledOrMarkedPaid() {
    Api owner = login("owner@sindus.test", "demo1234");
    assertEquals("test", owner.get("/counter").body().path("business").path("upiQr").asText(), "the simulator in tests");
    JsonNode item = firstItem("sindus");
    Map<String, Object> sale = Map.of("paymentMethod", "upi", "upiQr", true, "items", List.of(Map.of("itemId", item.path("id").asText(), "qty", 1)));

    var made = owner.post("/counter/orders", sale);
    assertEquals(201, made.status(), made.body().toString());
    JsonNode o = made.body().path("order");
    String id = o.path("id").asText();
    assertEquals("awaiting", o.path("paymentStatus").asText());
    assertTrue(made.body().path("upi").path("link").asText().startsWith("upi://pay?"), made.body().toString());
    assertTrue(made.body().path("upi").path("test").asBoolean());
    assertFalse(onKitchen(owner, item.path("stallId").asText(), o.path("number").asInt()), "not cooked before it is paid");
    assertEquals("awaiting", owner.get("/counter/orders/" + id + "/upi").body().path("order").path("paymentStatus").asText());

    // The customer pays; the next check confirms it and the kitchen gets the order.
    assertEquals(200, owner.post("/counter/orders/" + id + "/upi/test-pay", Map.of()).status());
    JsonNode paid = owner.get("/counter/orders/" + id + "/upi").body().path("order");
    assertEquals("paid", paid.path("paymentStatus").asText());
    assertTrue(paid.path("paymentRef").asText().startsWith("mock_pay_"));
    assertTrue(onKitchen(owner, item.path("stallId").asText(), o.path("number").asInt()));

    // The customer pays another way instead: the QR sale is dropped and counts nowhere.
    var second = owner.post("/counter/orders", sale).body().path("order");
    JsonNode dropped = owner.post("/counter/orders/" + second.path("id").asText() + "/upi/cancel", Map.of()).body().path("order");
    assertEquals("expired", dropped.path("paymentStatus").asText());
    assertFalse(onKitchen(owner, item.path("stallId").asText(), second.path("number").asInt()));

    // The payment was made but not confirmed (no internet at the till): staff can mark it paid with the UPI reference.
    var third = owner.post("/counter/orders", sale).body().path("order");
    var marked = owner.patch("/counter/orders/" + third.path("id").asText() + "/paid", Map.of("paymentMethod", "upi", "paymentRef", "UTR4455"));
    assertEquals(200, marked.status(), marked.body().toString());
    assertEquals("paid", marked.body().path("order").path("paymentStatus").asText());
    assertEquals("UTR4455", marked.body().path("order").path("paymentRef").asText());

    // Another business's order cannot be checked from here.
    Api metro = metroAdmin();
    assertEquals(404, metro.get("/counter/orders/" + id + "/upi").status());
  }
}
