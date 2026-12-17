package com.courthub.unit;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.courthub.billing.SubscriptionGateway;
import com.courthub.common.ApiException;
import com.courthub.common.Http;
import com.courthub.common.SecretBox;
import com.courthub.config.AppProperties;
import com.courthub.email.EmailTemplates;
import com.courthub.notify.Notifier;
import com.courthub.orders.OrderService;
import com.courthub.payments.Gateways;
import com.courthub.payments.PaymentGateway;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.net.http.HttpRequest;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

/** Pure logic that guards money and accounts: encryption, Razorpay signatures, phone numbers, email escaping. */
class SecurityPiecesTest {
  static AppProperties props(String encryptionKey) {
    return new AppProperties("k", "a-jwt-secret-that-is-long-enough-for-hs256!", 12, false, "mock", 15, null, "http://localhost", encryptionKey,
        14, true, null, null, null);
  }

  /** Records requests and answers with a canned response, so no test talks to Razorpay. */
  static class FakeHttp extends Http {
    final List<HttpRequest> requests = new ArrayList<>();
    int status = 200;
    String body = "{\"id\":\"order_TEST123\"}";

    @Override
    protected Response send(HttpRequest req) {
      requests.add(req);
      try {
        return new Response(status, new ObjectMapper().readTree(body));
      } catch (Exception e) {
        throw new IllegalStateException(e);
      }
    }
  }

  // ---------------------------------------------------------------- encryption of stored secrets

  @Test
  void secretBoxRoundTripsAndUsesFreshIv() {
    SecretBox box = new SecretBox(props(""));
    String a = box.encrypt("rzp-secret"), b = box.encrypt("rzp-secret");
    assertNotEquals(a, b, "same secret must encrypt differently each time");
    assertFalse(a.contains("rzp-secret"));
    assertEquals("rzp-secret", box.decrypt(a));
    assertEquals("", box.decrypt(""));
  }

  @Test
  void secretBoxRejectsTamperingAndWrongKey() {
    SecretBox box = new SecretBox(props("00".repeat(32)));
    String enc = box.encrypt("rzp-secret");
    String[] parts = enc.split(":");
    byte[] ct = java.util.Base64.getDecoder().decode(parts[2]);
    ct[0] ^= 1; // flip one bit of the ciphertext
    String tampered = parts[0] + ":" + parts[1] + ":" + java.util.Base64.getEncoder().encodeToString(ct);
    assertThrows(IllegalStateException.class, () -> box.decrypt(tampered));
    assertThrows(IllegalStateException.class, () -> new SecretBox(props("11".repeat(32))).decrypt(enc));
    assertThrows(IllegalStateException.class, () -> new SecretBox(props("abcd")));
  }

  // ---------------------------------------------------------------- Razorpay customer payments

  @Test
  void razorpayCheckoutSignatureIsVerified() {
    var g = new Gateways.Razorpay("rzp_test_key", "key-secret", "hook-secret", new FakeHttp());
    String sig = SecretBox.hmacHex("key-secret", "order_1|pay_1".getBytes(StandardCharsets.UTF_8));
    assertEquals("pay_1", g.verify("order_1", Map.of("razorpay_order_id", "order_1", "razorpay_payment_id", "pay_1", "razorpay_signature", sig)));
    assertNull(g.verify("order_1", Map.of("razorpay_order_id", "order_1", "razorpay_payment_id", "pay_2", "razorpay_signature", sig)), "other payment id");
    assertNull(g.verify("order_2", Map.of("razorpay_order_id", "order_1", "razorpay_payment_id", "pay_1", "razorpay_signature", sig)), "other order");
    assertNull(g.verify("order_1", Map.of("razorpay_order_id", "order_1", "razorpay_payment_id", "pay_1", "razorpay_signature", "00")));
    assertNull(g.verify("order_1", Map.of()));
  }

  @Test
  void razorpayWebhookNeedsValidSignature() {
    var g = new Gateways.Razorpay("rzp_test_key", "key-secret", "hook-secret", new FakeHttp());
    byte[] body = """
        {"event":"payment.captured","payload":{"payment":{"entity":{"id":"pay_9","order_id":"order_9","amount":15645}}}}""".getBytes(StandardCharsets.UTF_8);
    PaymentGateway.WebhookEvent ev = g.parseWebhook(body, SecretBox.hmacHex("hook-secret", body));
    assertEquals(new PaymentGateway.WebhookEvent("paid", "order_9", "pay_9", 15645L), ev);
    assertThrows(ApiException.class, () -> g.parseWebhook(body, SecretBox.hmacHex("wrong", body)));
    assertThrows(ApiException.class, () -> g.parseWebhook(body, null));
    var noSecret = new Gateways.Razorpay("rzp_test_key", "key-secret", "", new FakeHttp());
    assertThrows(ApiException.class, () -> noSecret.parseWebhook(body, "any-signature"));
  }

  @Test
  void razorpayOrderIsCreatedForExactAmountWithBasicAuth() {
    FakeHttp http = new FakeHttp();
    var g = new Gateways.Razorpay("rzp_test_key", "key-secret", "", http);
    assertEquals("order_TEST123", g.createOrder(java.util.UUID.randomUUID(), 15645, "INR", Map.of()));
    HttpRequest req = http.requests.get(0);
    assertEquals("https://api.razorpay.com/v1/orders", req.uri().toString());
    assertEquals(Http.basic("rzp_test_key", "key-secret"), req.headers().firstValue("Authorization").orElseThrow());
    http.status = 400;
    http.body = "{\"error\":{\"description\":\"Amount too low\"}}";
    IllegalStateException e = assertThrows(IllegalStateException.class, () -> g.createOrder(java.util.UUID.randomUUID(), 1, "INR", Map.of()));
    assertEquals("Amount too low", e.getMessage());
  }

  @Test
  void razorpayCounterUpiQrIsMadeCheckedAndConfirmedByWebhook() {
    FakeHttp http = new FakeHttp();
    var g = new Gateways.Razorpay("rzp_test_key", "key-secret", "hook-secret", http);
    http.body = "{\"id\":\"qr_ABC\",\"image_url\":\"https://rzp.io/i/x\",\"image_content\":\"upi://pay?pa=rzp.qr@icici&am=156.45\"}";
    PaymentGateway.UpiQr qr = g.createUpiQr(java.util.UUID.randomUUID(), 15645, "Order 101 Sindu's", 1_900_000_000L);
    assertEquals(new PaymentGateway.UpiQr("qr_ABC", "upi://pay?pa=rzp.qr@icici&am=156.45", "https://rzp.io/i/x"), qr);
    assertEquals("https://api.razorpay.com/v1/payments/qr_codes", http.requests.get(0).uri().toString());

    // Only a captured payment of the exact amount counts.
    http.body = "{\"items\":[{\"id\":\"pay_low\",\"status\":\"captured\",\"amount\":100},{\"id\":\"pay_ok\",\"status\":\"captured\",\"amount\":15645}]}";
    assertEquals("pay_ok", g.upiQrPayment("qr_ABC", 15645));
    assertEquals("https://api.razorpay.com/v1/payments/qr_codes/qr_ABC/payments", http.requests.get(1).uri().toString());
    http.body = "{\"items\":[{\"id\":\"pay_f\",\"status\":\"failed\",\"amount\":15645}]}";
    assertNull(g.upiQrPayment("qr_ABC", 15645));

    byte[] body = """
        {"event":"qr_code.credited","payload":{"payment":{"entity":{"id":"pay_Q","amount":15645}},"qr_code":{"entity":{"id":"qr_ABC"}}}}"""
        .getBytes(StandardCharsets.UTF_8);
    assertEquals(new PaymentGateway.WebhookEvent("paid", "qr_ABC", "pay_Q", 15645L), g.parseWebhook(body, SecretBox.hmacHex("hook-secret", body)));
  }

  @Test
  void mockGatewayOnlyPaysOnSuccess() {
    var g = new Gateways.Mock();
    assertNull(g.verify("mock_order_1", Map.of("mockResult", "failed")));
    assertTrue(g.verify("mock_order_1", Map.of("mockResult", "success")).startsWith("mock_pay_"));
  }

  // ---------------------------------------------------------------- Razorpay subscriptions (plan billing)

  @Test
  void subscriptionCheckoutSignatureUsesPaymentThenSubscription() {
    var g = new SubscriptionGateway.Razorpay("rzp_test_platform", "plat-secret", "plat-hook", new FakeHttp());
    String sig = SecretBox.hmacHex("plat-secret", "pay_5|sub_5".getBytes(StandardCharsets.UTF_8));
    assertTrue(g.verifyCheckout("sub_5", Map.of("razorpay_subscription_id", "sub_5", "razorpay_payment_id", "pay_5", "razorpay_signature", sig)));
    assertFalse(g.verifyCheckout("sub_6", Map.of("razorpay_subscription_id", "sub_5", "razorpay_payment_id", "pay_5", "razorpay_signature", sig)));
    byte[] body = """
        {"event":"subscription.charged","payload":{"subscription":{"entity":{"id":"sub_5","current_end":1800000000}},
         "payment":{"entity":{"id":"pay_7","amount":299900,"currency":"INR"}}}}""".getBytes(StandardCharsets.UTF_8);
    SubscriptionGateway.Event ev = g.parseWebhook(body, SecretBox.hmacHex("plat-hook", body));
    assertEquals("subscription.charged", ev.event());
    assertEquals("sub_5", ev.subscriptionId());
    assertEquals(299900, ev.payment().amountCents());
    assertThrows(ApiException.class, () -> g.parseWebhook(body, "forged"));
  }

  @Test
  void addOnOrderSignatureAndPaidLinkWebhook() {
    var g = new SubscriptionGateway.Razorpay("rzp_test_platform", "plat-secret", "plat-hook", new FakeHttp());
    String sig = SecretBox.hmacHex("plat-secret", "order_8|pay_8".getBytes(StandardCharsets.UTF_8));
    assertTrue(g.verifyOrder("order_8", Map.of("razorpay_order_id", "order_8", "razorpay_payment_id", "pay_8", "razorpay_signature", sig)));
    assertFalse(g.verifyOrder("order_9", Map.of("razorpay_order_id", "order_8", "razorpay_payment_id", "pay_8", "razorpay_signature", sig)));
    assertFalse(g.verifyOrder("order_8", Map.of("razorpay_order_id", "order_8", "razorpay_payment_id", "pay_9", "razorpay_signature", sig)));
    byte[] body = """
        {"event":"payment_link.paid","payload":{"payment_link":{"entity":{"id":"plink_3","status":"paid"}},
         "order":{"entity":{"id":"order_3"}},"payment":{"entity":{"id":"pay_3","amount":89700,"currency":"INR"}}}}""".getBytes(StandardCharsets.UTF_8);
    SubscriptionGateway.Event ev = g.parseWebhook(body, SecretBox.hmacHex("plat-hook", body));
    assertEquals("plink_3", ev.linkId());
    assertNull(ev.orderId(), "a paid link is matched by its link id only");
    assertNull(ev.subscriptionId());
    assertEquals("pay_3", ev.payment().id());
    byte[] order = """
        {"event":"order.paid","payload":{"order":{"entity":{"id":"order_4"}},"payment":{"entity":{"id":"pay_4","amount":99900,"currency":"INR"}}}}"""
        .getBytes(StandardCharsets.UTF_8);
    assertEquals("order_4", g.parseWebhook(order, SecretBox.hmacHex("plat-hook", order)).orderId());
  }

  // ---------------------------------------------------------------- phone numbers, order status, emails

  @Test
  void phoneNumbersAreNormalisedToE164() {
    assertEquals("+919876543210", Notifier.normalizePhone("98765 43210", "+91"));
    assertEquals("+919876543210", Notifier.normalizePhone("098765-43210", "+91"));
    assertEquals("+447700900123", Notifier.normalizePhone("0044 7700 900123", "+91"));
    assertEquals("+14155550100", Notifier.normalizePhone("+1 (415) 555-0100", "+91"));
    assertEquals("", Notifier.normalizePhone("  ", "+91"));
    assertThrows(ApiException.class, () -> Notifier.normalizePhone("12", "+91"));
    assertThrows(ApiException.class, () -> Notifier.normalizePhone("call me", "+91"));
  }

  @Test
  void orderStatusFollowsSlowestStall() {
    assertEquals("new", OrderService.deriveStatus(List.of("new", "new")));
    assertEquals("preparing", OrderService.deriveStatus(List.of("ready", "new")));
    assertEquals("ready", OrderService.deriveStatus(List.of("ready", "collected")));
    assertEquals("collected", OrderService.deriveStatus(List.of("collected", "collected")));
  }

  @Test
  void emailsEscapeUserTextInHtml() {
    var r = EmailTemplates.render("account_ready", Map.of("name", "<script>x</script>", "tenantName", "Tom & \"Jerry\"",
        "role", "manager", "link", "https://example.test/reset/abc"));
    assertFalse(r.html().contains("<script>x"), "names must be escaped in HTML");
    assertTrue(r.html().contains("&lt;script&gt;"));
    assertTrue(r.html().contains("Tom &amp; &quot;Jerry&quot;"));
    assertTrue(r.text().contains("https://example.test/reset/abc"));
  }

  @Test
  void everyEmailTemplateRenders() {
    Map<String, Object> d = new java.util.HashMap<>(Map.of("name", "Pat", "tenantName", "Diner", "link", "https://x.test/l", "planName", "Pro",
        "amountCents", 999900L, "currency", "INR", "paymentId", "pay_1", "at", java.time.OffsetDateTime.now(), "days", 2));
    d.putAll(Map.of("trialEndsAt", java.time.OffsetDateTime.now(), "pauseAt", java.time.OffsetDateTime.now(), "billingLink", "https://x.test/b",
        "forgotLink", "https://x.test/f", "trialDays", 14));
    for (String t : List.of("welcome", "verify_email", "reset_password", "account_ready", "password_changed", "subscription_started",
        "payment_receipt", "payment_failed", "subscription_halted", "subscription_cancelled", "trial_ending", "trial_ended", "ordering_paused")) {
      var r = EmailTemplates.render(t, d);
      assertFalse(r.subject().isBlank(), t);
      assertFalse(r.text().contains("null"), t + " has a missing value");
    }
  }
}
