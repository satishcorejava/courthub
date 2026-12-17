package com.courthub.it;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.fasterxml.jackson.databind.JsonNode;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

/** Table bills paid by a one-time UPI QR: the bill settles by itself once the payment is confirmed. */
class TableUpiQrApiTest extends ApiTestBase {

  private static JsonNode table(Api a, String label) {
    for (JsonNode t : a.get("/tables/floor").body().path("tables")) if (t.path("label").asText().equals(label)) return t;
    throw new AssertionError("no table " + label);
  }

  @Test
  void tableBillSettlesByItselfOnceTheQrIsPaid() {
    Api owner = login("owner@sindus.test", "demo1234");
    assertTrue(owner.get("/tables/floor").body().path("business").path("upiQr").asBoolean(), "the simulator in tests");
    assertEquals(201, owner.post("/tables/setup", Map.of("area", "UPI Hall", "prefix", "U", "from", 1, "to", 2, "seats", 2)).status());
    JsonNode item = null;
    for (JsonNode i : owner.get("/tables/menu").body().path("items")) if (i.path("isAvailable").asBoolean()) { item = i; break; }
    Map<String, Object> round = Map.of("items", List.of(Map.of("itemId", item.path("id").asText(), "qty", 2)));

    // U1: the whole bill by QR.
    String u1 = table(owner, "U1").path("id").asText();
    JsonNode bill = owner.post("/tables/" + u1 + "/rounds", round).body().path("order");
    String billId = bill.path("id").asText();
    long total = bill.path("totalCents").asLong();
    assertEquals(400, owner.post("/tables/seatings/" + billId + "/upi-qr", Map.of("upiCents", total - 1)).status(), "must add up to the bill");
    var made = owner.post("/tables/seatings/" + billId + "/upi-qr", Map.of("upiCents", total));
    assertEquals(201, made.status(), made.body().toString());
    JsonNode qr = made.body().path("upiQr");
    String qrId = qr.path("id").asText();
    assertEquals("awaiting", qr.path("status").asText());
    assertTrue(qr.path("link").asText().startsWith("upi://pay?"));
    assertTrue(qr.path("test").asBoolean());

    // While it is on screen the bill cannot be settled another way, or get a second QR.
    var cash = owner.post("/tables/seatings/" + billId + "/settle", Map.of("payments", List.of(Map.of("method", "cash", "amountCents", total))));
    assertEquals(409, cash.status());
    assertEquals("UPI_QR_WAITING", cash.body().path("code").asText());
    assertEquals(409, owner.post("/tables/seatings/" + billId + "/upi-qr", Map.of("upiCents", total)).status());
    assertEquals(qrId, owner.get("/tables/seatings/" + billId).body().path("upiQr").path("id").asText(), "the bill screen can show it again");
    assertEquals("awaiting", owner.get("/tables/upi-qrs/" + qrId).body().path("upiQr").path("status").asText());

    // The guests pay: the next check settles the bill and frees the table.
    assertEquals(200, owner.post("/tables/upi-qrs/" + qrId + "/test-pay", Map.of()).status());
    JsonNode done = owner.get("/tables/upi-qrs/" + qrId).body().path("upiQr");
    assertEquals("settled", done.path("status").asText(), done.toString());
    assertEquals("paid", done.path("order").path("paymentStatus").asText());
    assertEquals("upi", done.path("payments").get(0).path("method").asText());
    assertTrue(done.path("payments").get(0).path("ref").asText().startsWith("mock_pay_"));
    assertEquals("free", table(owner, "U1").path("status").asText());

    // U2: a split bill, 1.00 in cash and the rest by QR. First the guests change their mind: cancel.
    String u2 = table(owner, "U2").path("id").asText();
    JsonNode bill2 = owner.post("/tables/" + u2 + "/rounds", round).body().path("order");
    String bill2Id = bill2.path("id").asText();
    long total2 = bill2.path("totalCents").asLong();
    Map<String, Object> split = Map.of("upiCents", total2 - 100, "cashTenderedCents", 500,
        "payments", List.of(Map.of("method", "cash", "amountCents", 100)));
    String cancelId = owner.post("/tables/seatings/" + bill2Id + "/upi-qr", split).body().path("upiQr").path("id").asText();
    assertEquals("cancelled", owner.post("/tables/upi-qrs/" + cancelId + "/cancel", Map.of()).body().path("upiQr").path("status").asText());
    assertFalse(owner.get("/tables/seatings/" + bill2Id).body().path("upiQr").isObject());

    // A new QR; another round is added before the guests pay, so the bill no longer matches: the money counts as received.
    String qr2 = owner.post("/tables/seatings/" + bill2Id + "/upi-qr", split).body().path("upiQr").path("id").asText();
    long added = owner.post("/tables/" + u2 + "/rounds", Map.of("items", List.of(Map.of("itemId", item.path("id").asText(), "qty", 1))))
        .body().path("order").path("totalCents").asLong() - total2;
    owner.post("/tables/upi-qrs/" + qr2 + "/test-pay", Map.of());
    assertEquals("paid", owner.get("/tables/upi-qrs/" + qr2).body().path("upiQr").path("status").asText());
    JsonNode open = owner.get("/tables/seatings/" + bill2Id).body();
    assertEquals(total2 - 100, open.path("upiReceivedCents").asLong());
    assertEquals("pending", open.path("order").path("paymentStatus").asText());

    // Staff settle the rest; the UPI received by QR is part of the bill's payments.
    var rest = owner.post("/tables/seatings/" + bill2Id + "/settle", Map.of("payments", List.of(Map.of("method", "cash", "amountCents", 100 + added))));
    assertEquals(200, rest.status(), rest.body().toString());
    JsonNode pays = rest.body().path("payments");
    assertEquals(2, pays.size());
    JsonNode upi = pays.get(0).path("method").asText().equals("upi") ? pays.get(0) : pays.get(1);
    assertEquals(total2 - 100, upi.path("amountCents").asLong());
    assertTrue(upi.path("ref").asText().startsWith("mock_pay_"));
    assertEquals("settled", owner.get("/tables/upi-qrs/" + qr2).body().path("upiQr").path("status").asText());

    // Another business cannot see it (that one has table service off, so it is refused even earlier).
    int other = metroAdmin().get("/tables/upi-qrs/" + qrId).status();
    assertTrue(other == 403 || other == 404, "status " + other);
  }
}
