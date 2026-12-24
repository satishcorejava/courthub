package com.courthub.payments;

import com.courthub.common.ApiException;
import com.courthub.common.Http;
import com.courthub.common.SecretBox;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.UUID;

/** The two payment gateways: a development simulator and Razorpay. */
public final class Gateways {
  private Gateways() {}

  private static final SecureRandom RANDOM = new SecureRandom();
  private static final ObjectMapper JSON = new ObjectMapper();

  static String rand() {
    byte[] b = new byte[6];
    RANDOM.nextBytes(b);
    return HexFormat.of().formatHex(b);
  }

  /** Development only: the browser shows a "Pay (test)" window and no money moves. */
  public static final class Mock implements PaymentGateway {
    public String name() { return "mock"; }

    public String createOrder(UUID orderId, long amountCents, String currency, Map<String, String> notes) {
      return "mock_order_" + rand();
    }

    public Map<String, Object> clientParams(String providerOrderId, long amountCents, String currency, String description) {
      return Map.of("provider", "mock", "providerOrderId", providerOrderId, "amountCents", amountCents, "currency", currency, "description", description);
    }

    public String verify(String providerOrderId, Map<String, Object> payload) {
      return "success".equals(payload.get("mockResult")) ? "mock_pay_" + rand() : null;
    }

    public String refund(String paymentId, long amountCents) {
      return "mock_rfnd_" + rand();
    }

    /** Test QRs "paid" with the counter's test button (development only). */
    static final java.util.Set<String> PAID_QRS = java.util.concurrent.ConcurrentHashMap.newKeySet();

    public static void payTestQr(String qrId) {
      PAID_QRS.add(qrId);
    }

    public UpiQr createUpiQr(UUID orderId, long amountCents, String description, long closeByEpochSeconds) {
      return new UpiQr("mock_qr_" + rand(), "upi://pay?pa=test.only@mock&pn=TEST&am=" + java.math.BigDecimal.valueOf(amountCents, 2).toPlainString()
          + "&cu=INR&tn=TEST%20ONLY", null);
    }

    public String upiQrPayment(String qrId, long amountCents) {
      return PAID_QRS.contains(qrId) ? "mock_pay_" + qrId.substring(qrId.length() - 6) : null;
    }
  }

  /**
   * Razorpay Standard Checkout: the server creates an order for the exact amount, the browser opens Checkout,
   * and the server checks HMAC(order_id|payment_id, key_secret). A webhook (payment.captured / order.paid)
   * confirms payments even if the customer closes the page. Turn on automatic capture in the Razorpay dashboard.
   */
  public static final class Razorpay implements PaymentGateway {
    static final String API = "https://api.razorpay.com/v1";
    private final String keyId, keySecret, webhookSecret;
    private final Http http;

    public Razorpay(String keyId, String keySecret, String webhookSecret, Http http) {
      this.keyId = keyId;
      this.keySecret = keySecret;
      this.webhookSecret = webhookSecret;
      this.http = http;
    }

    public String name() { return "razorpay"; }

    private JsonNode call(String method, String path, Object body) {
      Http.Response r = http.json(method, API + path, Http.basic(keyId, keySecret), body);
      if (!r.ok()) {
        String msg = r.body().path("error").path("description").asText("");
        throw new IllegalStateException(msg.isEmpty() ? "Razorpay error " + r.status() : msg);
      }
      return r.body();
    }

    public String createOrder(UUID orderId, long amountCents, String currency, Map<String, String> notes) {
      Map<String, Object> body = new LinkedHashMap<>();
      body.put("amount", amountCents);
      body.put("currency", currency);
      body.put("receipt", orderId.toString());
      body.put("notes", notes);
      return call("POST", "/orders", body).path("id").asText();
    }

    public Map<String, Object> clientParams(String providerOrderId, long amountCents, String currency, String description) {
      return Map.of("provider", "razorpay", "keyId", keyId, "providerOrderId", providerOrderId, "amountCents", amountCents,
          "currency", currency, "description", description);
    }

    public String verify(String providerOrderId, Map<String, Object> payload) {
      if (!(payload.get("razorpay_payment_id") instanceof String pid) || !(payload.get("razorpay_signature") instanceof String sig)) return null;
      if (!providerOrderId.equals(payload.get("razorpay_order_id"))) return null;
      String expected = SecretBox.hmacHex(keySecret, (providerOrderId + "|" + pid).getBytes(StandardCharsets.UTF_8));
      return SecretBox.safeEquals(expected, sig) ? pid : null;
    }

    public WebhookEvent parseWebhook(byte[] rawBody, String signature) {
      if (webhookSecret == null || webhookSecret.isBlank()) {
        throw new ApiException(400, "Webhook secret is not set for this business", "WEBHOOK_NOT_CONFIGURED");
      }
      if (signature == null || !SecretBox.safeEquals(SecretBox.hmacHex(webhookSecret, rawBody), signature)) {
        throw new ApiException(400, "Invalid webhook signature", "BAD_SIGNATURE");
      }
      try {
        JsonNode body = JSON.readTree(rawBody);
        String event = body.path("event").asText();
        JsonNode pay = body.path("payload").path("payment").path("entity");
        if (pay.isMissingNode()) return new WebhookEvent("ignored", null, null, null);
        if (event.equals("qr_code.credited")) { // a counter UPI QR was paid: the QR id stands in for the order id
          return new WebhookEvent("paid", body.path("payload").path("qr_code").path("entity").path("id").asText(), pay.path("id").asText(),
              pay.path("amount").asLong());
        }
        if (event.equals("payment.captured") || event.equals("order.paid")) {
          String orderId = event.equals("order.paid") ? body.path("payload").path("order").path("entity").path("id").asText(pay.path("order_id").asText())
              : pay.path("order_id").asText();
          return new WebhookEvent("paid", orderId, pay.path("id").asText(), pay.path("amount").asLong());
        }
        return new WebhookEvent("ignored", null, null, null);
      } catch (java.io.IOException e) {
        throw ApiException.bad("Invalid webhook body");
      }
    }

    public String refund(String paymentId, long amountCents) {
      if (paymentId == null || !paymentId.matches("^pay_[A-Za-z0-9]+$")) throw new IllegalStateException("this order has no Razorpay payment to refund");
      return call("POST", "/payments/" + paymentId + "/refund", Map.of("amount", amountCents)).path("id").asText();
    }

    /** Razorpay QR Codes: a single-use UPI QR with a fixed amount; payments arrive auto-captured (webhook qr_code.credited). */
    public UpiQr createUpiQr(UUID orderId, long amountCents, String description, long closeByEpochSeconds) {
      Map<String, Object> body = new LinkedHashMap<>();
      body.put("type", "upi_qr");
      body.put("name", description.length() > 40 ? description.substring(0, 40) : description);
      body.put("usage", "single_use");
      body.put("fixed_amount", true);
      body.put("payment_amount", amountCents);
      body.put("description", description);
      body.put("close_by", closeByEpochSeconds);
      body.put("notes", Map.of("order", orderId.toString()));
      JsonNode r = call("POST", "/payments/qr_codes", body);
      String content = r.path("image_content").asText("");
      return new UpiQr(r.path("id").asText(), content.startsWith("upi:") ? content : null, r.path("image_url").asText(null));
    }

    public String upiQrPayment(String qrId, long amountCents) {
      JsonNode items = call("GET", "/payments/qr_codes/" + qrId + "/payments", null).path("items");
      for (JsonNode p : items) {
        if ("captured".equals(p.path("status").asText()) && p.path("amount").asLong() == amountCents) return p.path("id").asText();
      }
      return null;
    }

    public void closeUpiQr(String qrId) {
      try {
        call("POST", "/payments/qr_codes/" + qrId + "/close", null);
      } catch (IllegalStateException e) {
        // already closed or paid: nothing to do
      }
    }

    /** Checks keys with a harmless read call. False if Razorpay rejects them. */
    public static boolean validKeys(String keyId, String keySecret, Http http) {
      Http.Response r = http.json("GET", API + "/orders?count=1", Http.basic(keyId, keySecret), null);
      if (r.status() == 401) return false;
      if (!r.ok()) throw new IllegalStateException("Razorpay error " + r.status());
      return true;
    }
  }
}
