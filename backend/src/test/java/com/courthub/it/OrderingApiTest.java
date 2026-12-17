package com.courthub.it;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.courthub.common.SecretBox;
import com.fasterxml.jackson.databind.JsonNode;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;

/** Customer ordering, kitchens, payments, alerts and the walls between businesses. */
class OrderingApiTest extends ApiTestBase {
  @Autowired SecretBox secrets;

  Map<String, Object> order(JsonNode item, int qty, String method) {
    return Map.of("customerName", "Test Customer", "paymentMethod", method, "items", List.of(Map.of("itemId", item.path("id").asText(), "qty", qty)));
  }

  @Test
  void backendRefusesCallsThatDidNotComeThroughTheGateway() {
    Api direct = anon();
    direct.internalKey = false;
    Res r = direct.get("/public/courts");
    assertEquals(403, r.status());
    assertEquals("INTERNAL_ONLY", r.code());
  }

  @Test
  void signInChecksPasswordAndReturnsSession() {
    assertEquals(401, anon().post("/auth/login", Map.of("email", "admin@metromall.test", "password", "wrong-password")).status());
    assertEquals(401, anon().post("/auth/login", Map.of("email", "nobody@metromall.test", "password", "demo1234")).status());
    // Signed out is a normal answer so public pages don't log errors; a bad token is flagged so the gateway drops it.
    Res out = anon().get("/auth/me");
    assertEquals(200, out.status());
    assertEquals(false, out.body().path("signedIn").asBoolean(true));
    assertFalse(out.body().has("user"));
    assertTrue(out.headers().firstValue("X-Session-Ended").isEmpty());
    Res bad = anon().as("not-a-token").get("/auth/me");
    assertEquals(false, bad.body().path("signedIn").asBoolean(true));
    assertEquals("1", bad.headers().firstValue("X-Session-Ended").orElse(""));
    assertEquals(401, anon().get("/admin/stalls").status(), "protected endpoints still refuse");
    JsonNode me = metroAdmin().get("/auth/me").body();
    assertEquals("court_admin", me.path("user").path("role").asText());
    assertEquals("metro-mall", me.path("tenant").path("slug").asText());
  }

  @Test
  void pricesAndTaxComeFromTheServer() {
    JsonNode item = firstItem("metro-mall");
    Map<String, Object> body = new java.util.HashMap<>(order(item, 3, "cash"));
    body.put("items", List.of(Map.of("itemId", item.path("id").asText(), "qty", 3, "priceCents", 1)));
    Res r = anon().post("/public/courts/metro-mall/orders", body);
    assertEquals(201, r.status(), r.body().toString());
    long subtotal = item.path("priceCents").asLong() * 3;
    long tax = Math.round(subtotal * 500 / 10000.0); // Metro Mall: 5%
    assertEquals(subtotal + tax, r.body().path("order").path("totalCents").asLong());
    assertEquals("pending", r.body().path("order").path("paymentStatus").asText());
  }

  @Test
  void badOrdersAreRefused() {
    JsonNode item = firstItem("metro-mall");
    assertEquals(400, anon().post("/public/courts/metro-mall/orders", Map.of("customerName", "X", "paymentMethod", "cash", "items", List.of())).status());
    assertEquals(400, anon().post("/public/courts/metro-mall/orders", order(item, 21, "cash")).status());
    assertEquals(400, anon().post("/public/courts/metro-mall/orders", order(item, 1, "bitcoin")).status());
    // An item from another business cannot be ordered here.
    JsonNode techItem = firstItem("tech-park");
    assertEquals(409, anon().post("/public/courts/metro-mall/orders", order(techItem, 1, "cash")).status());
  }

  @Test
  void cardOrderReachesKitchenOnlyAfterPayment() {
    JsonNode item = firstItem("metro-mall");
    Res placed = anon().post("/public/courts/metro-mall/orders", order(item, 1, "upi"));
    assertEquals(201, placed.status());
    String id = placed.body().path("order").path("id").asText(), token = placed.body().path("trackToken").asText();
    assertEquals("mock", placed.body().path("payment").path("provider").asText());
    String ticket = placed.body().path("order").path("tickets").get(0).path("id").asText();

    Api admin = metroAdmin();
    assertEquals(409, admin.patch("/kitchen/tickets/" + ticket, Map.of("status", "preparing")).status(), "unpaid order must not be cooked");
    assertEquals(404, anon().get("/public/orders/" + id + "?token=wrong").status(), "tracking needs the secret token");
    assertEquals(402, anon().post("/public/orders/" + id + "/pay/confirm", Map.of("token", token, "mockResult", "failed")).status());
    Res paid = anon().post("/public/orders/" + id + "/pay/confirm", Map.of("token", token, "mockResult", "success"));
    assertEquals("paid", paid.body().path("order").path("paymentStatus").asText());
    assertEquals(200, admin.patch("/kitchen/tickets/" + ticket, Map.of("status", "preparing")).status());
    assertEquals(409, admin.patch("/kitchen/tickets/" + ticket, Map.of("status", "collected")).status(), "steps cannot be skipped");

    assertEquals("refunded", admin.patch("/admin/orders/" + id + "/payment", Map.of("status", "refunded")).body().path("order").path("paymentStatus").asText());
    assertEquals(409, admin.patch("/admin/orders/" + id + "/payment", Map.of("status", "refunded")).status(), "no double refunds");
  }

  @Test
  void readyAlertIsSentOnceWhenEveryStallIsDone() throws Exception {
    JsonNode item = firstItem("metro-mall");
    Map<String, Object> body = new java.util.HashMap<>(order(item, 1, "cash"));
    body.put("notifyChannel", "whatsapp");
    body.put("customerPhone", "98765 43210");
    Res placed = anon().post("/public/courts/metro-mall/orders", body);
    assertEquals(201, placed.status(), placed.body().toString());
    assertEquals("+91••••••3210", placed.body().path("order").path("notifyTo").asText());
    UUID orderId = UUID.fromString(placed.body().path("order").path("id").asText());
    Api admin = metroAdmin();
    for (JsonNode t : placed.body().path("order").path("tickets")) {
      admin.patch("/kitchen/tickets/" + t.path("id").asText(), Map.of("status", "preparing"));
      admin.patch("/kitchen/tickets/" + t.path("id").asText(), Map.of("status", "ready"));
    }
    String status = eventually(() -> jdbc.sql("SELECT status FROM notifications WHERE order_id = ? AND event = 'ready'").param(orderId)
        .query(String.class).optional().filter("sent"::equals).orElse(null));
    assertEquals("sent", status);
    assertEquals(1, jdbc.sql("SELECT COUNT(*) FROM notifications WHERE order_id = ?").param(orderId).query(Integer.class).single());

    body.put("notifyChannel", "sms");
    body.put("customerPhone", "12");
    assertEquals(400, anon().post("/public/courts/metro-mall/orders", body).status(), "invalid phone number");
    body.put("customerPhone", "98765 43210");
    assertEquals(400, anon().post("/public/courts/tech-park/orders", Map.of("customerName", "X", "paymentMethod", "cash", "notifyChannel", "sms",
        "customerPhone", "9876543210", "items", List.of(Map.of("itemId", firstItem("tech-park").path("id").asText(), "qty", 1)))).status(),
        "Basic plan has no alerts");
  }

  @Test
  void razorpayPaymentAndSignedWebhook() {
    UUID tenant = jdbc.sql("SELECT id FROM tenants WHERE slug = 'tech-park'").query(UUID.class).single();
    jdbc.sql("UPDATE tenants SET razorpay_key_id = 'rzp_test_techpark1', razorpay_key_secret_enc = ?, razorpay_webhook_secret_enc = ? WHERE id = ?")
        .params(secrets.encrypt("tp-key-secret"), secrets.encrypt("tp-hook-secret"), tenant).update();
    try {
      fakeHttp.body = "{\"id\":\"order_TP1\"}";
      JsonNode item = firstItem("tech-park");
      Res placed = anon().post("/public/courts/tech-park/orders", order(item, 1, "card"));
      JsonNode pay = placed.body().path("payment");
      assertEquals("razorpay", pay.path("provider").asText(), placed.body().toString());
      assertEquals("rzp_test_techpark1", pay.path("keyId").asText());
      assertFalse(pay.toString().contains("tp-key-secret"), "the secret never goes to the browser");
      long total = placed.body().path("order").path("totalCents").asLong();
      String id = placed.body().path("order").path("id").asText();

      byte[] wrongAmount = webhook("order_TP1", "pay_A", total - 100);
      assertEquals("amount_mismatch", anonWithSignature(tenant, wrongAmount, SecretBox.hmacHex("tp-hook-secret", wrongAmount))
          .body().path("result").asText(), "a payment for the wrong amount does not release the order");
      byte[] good = webhook("order_TP1", "pay_B", total);
      Res forged = anonWithSignature(tenant, good, "forged");
      assertEquals(400, forged.status());
      Res ok = anonWithSignature(tenant, good, SecretBox.hmacHex("tp-hook-secret", good));
      assertEquals("paid", ok.body().path("result").asText(), ok.body().toString());
      assertEquals("paid", jdbc.sql("SELECT payment_status FROM orders WHERE id = ?").param(UUID.fromString(id)).query(String.class).single());
      assertEquals("already_paid", anonWithSignature(tenant, good, SecretBox.hmacHex("tp-hook-secret", good)).body().path("result").asText());
    } finally {
      jdbc.sql("UPDATE tenants SET razorpay_key_id = '', razorpay_key_secret_enc = '', razorpay_webhook_secret_enc = '' WHERE id = ?").param(tenant).update();
    }
  }

  private byte[] webhook(String orderId, String paymentId, long amount) {
    return ("{\"event\":\"payment.captured\",\"payload\":{\"payment\":{\"entity\":{\"id\":\"" + paymentId + "\",\"order_id\":\"" + orderId
        + "\",\"amount\":" + amount + "}}}}").getBytes(StandardCharsets.UTF_8);
  }

  /** Sends a webhook with an X-Razorpay-Signature header (signed with the business's webhook secret when real). */
  private Res anonWithSignature(UUID tenant, byte[] body, String sig) {
    try {
      var req = java.net.http.HttpRequest.newBuilder(java.net.URI.create("http://127.0.0.1:" + port + "/api/webhooks/razorpay/" + tenant))
          .header("X-Internal-Key", "test-internal-key").header("Content-Type", "application/json").header("X-Razorpay-Signature", sig)
          .POST(java.net.http.HttpRequest.BodyPublishers.ofByteArray(body)).build();
      var r = CLIENT.send(req, java.net.http.HttpResponse.BodyHandlers.ofString());
      return new Res(r.statusCode(), JSON.readTree(r.body()), r.headers());
    } catch (Exception e) {
      throw new IllegalStateException(e);
    }
  }

  @Test
  void businessesCannotSeeEachOther() {
    Api metro = metroAdmin();
    Api tech = login("admin@techpark.test", "demo1234");
    JsonNode item = firstItem("tech-park");
    Res placed = anon().post("/public/courts/tech-park/orders", order(item, 1, "cash"));
    String orderId = placed.body().path("order").path("id").asText();
    String ticket = placed.body().path("order").path("tickets").get(0).path("id").asText();
    assertEquals(404, metro.patch("/kitchen/tickets/" + ticket, Map.of("status", "preparing")).status());
    assertEquals(404, metro.patch("/admin/orders/" + orderId + "/payment", Map.of("status", "paid")).status());
    assertTrue(metro.get("/admin/orders").body().path("orders").findValuesAsText("id").stream().noneMatch(orderId::equals));
    assertEquals(200, tech.patch("/admin/orders/" + orderId + "/payment", Map.of("status", "paid")).status());
    // Kitchen staff and owners stay out of the platform admin.
    assertEquals(403, metro.get("/platform/overview").status());
    assertEquals(403, login("burgerbarn@metromall.test", "demo1234").get("/admin/orders").status());
  }

  @Test
  void brandedWebAddressShowsOnlyItsOwnBusiness() {
    Api sindus = anon().onHost("sindus.localhost");
    JsonNode courts = sindus.get("/public/courts").body().path("courts");
    assertEquals(1, courts.size());
    assertEquals("sindus", courts.get(0).path("slug").asText());
    assertEquals(404, sindus.get("/public/courts/metro-mall").status());
    assertEquals(401, sindus.post("/auth/login", Map.of("email", "admin@metromall.test", "password", "demo1234")).status(),
        "another business's staff cannot sign in on a branded site");
    assertEquals(404, sindus.get("/signup/plans").status());
  }

  @Test
  void planLimitsAreEnforced() {
    Api tech = login("admin@techpark.test", "demo1234"); // Basic plan: 4 stalls, no own web address
    int have = tech.get("/admin/stalls").body().path("stalls").size();
    for (int i = have; i < 4; i++) {
      assertEquals(201, tech.post("/admin/stalls", Map.of("name", "Extra " + i, "emoji", "🍴", "cuisine", "")).status());
    }
    Res over = tech.post("/admin/stalls", Map.of("name", "One too many", "emoji", "🍴", "cuisine", ""));
    assertEquals(402, over.status(), over.body().toString());
    assertEquals(402, tech.patch("/admin/branding", Map.of("customDomain", "order.techpark.example")).status());
  }
}
