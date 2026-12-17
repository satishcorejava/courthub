package com.courthub.billing;

import com.courthub.common.ApiException;
import com.courthub.common.Http;
import com.courthub.common.SecretBox;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * Plan fees paid by businesses to the PLATFORM's Razorpay account (separate from each business's account for
 * customer orders). The owner authorises a UPI AutoPay or card mandate in Razorpay Checkout; Razorpay then charges
 * monthly and reports through webhooks.
 */
public interface SubscriptionGateway {
  String name();
  String keyId();
  String createPlan(String name, long amountCents, String currency);
  String createSubscription(String planId, Instant startAt, Map<String, String> notes);
  void changePlan(String subscriptionId, String planId);
  void cancel(String subscriptionId, boolean atCycleEnd);
  boolean verifyCheckout(String subscriptionId, Map<String, Object> payload);
  Event parseWebhook(byte[] raw, String signature);

  // One-time payments for add-ons: an order paid in Checkout, or a payment link the owner can pay from anywhere.
  String createOrder(long amountCents, String currency, String receipt, Map<String, String> notes);
  boolean verifyOrder(String orderId, Map<String, Object> payload);
  Link createLink(long amountCents, String currency, String description, String name, String email, Map<String, String> notes,
                  Instant expireBy, String callbackUrl);
  void cancelLink(String linkId);

  record Payment(String id, long amountCents, String currency) {}
  record Link(String id, String url) {}
  /** A webhook: a subscription event, or an add-on order or payment link that was paid. */
  record Event(String event, String subscriptionId, OffsetDateTime currentEnd, Payment payment, String orderId, String linkId) {}

  /** Development stand-in: "Authorise (test)" instead of Razorpay Checkout; nothing is charged. */
  final class Mock implements SubscriptionGateway {
    public String name() { return "mock"; }
    public String keyId() { return ""; }
    public String createPlan(String name, long amountCents, String currency) { return "mock_plan_" + name.toLowerCase().replaceAll("\\W+", "_"); }
    public String createSubscription(String planId, Instant startAt, Map<String, String> notes) { return "mock_sub_" + UUID.randomUUID().toString().substring(0, 12); }
    public void changePlan(String subscriptionId, String planId) {}
    public void cancel(String subscriptionId, boolean atCycleEnd) {}
    public boolean verifyCheckout(String subscriptionId, Map<String, Object> payload) { return "success".equals(payload.get("mockResult")); }
    public Event parseWebhook(byte[] raw, String signature) { throw new ApiException(400, "Billing webhooks are not set up", "WEBHOOK_NOT_CONFIGURED"); }
    public String createOrder(long amountCents, String currency, String receipt, Map<String, String> notes) { return "mock_order_" + UUID.randomUUID().toString().substring(0, 12); }
    public boolean verifyOrder(String orderId, Map<String, Object> payload) { return "success".equals(payload.get("mockResult")); }
    /** The test link opens Billing, where the owner pays in the test window. */
    public Link createLink(long amountCents, String currency, String description, String name, String email, Map<String, String> notes,
                           Instant expireBy, String callbackUrl) {
      return new Link("mock_plink_" + UUID.randomUUID().toString().substring(0, 12), callbackUrl);
    }
    public void cancelLink(String linkId) {}
  }

  final class Razorpay implements SubscriptionGateway {
    private static final String API = "https://api.razorpay.com/v1";
    private static final ObjectMapper JSON = new ObjectMapper();
    private final String keyId, keySecret, webhookSecret;
    private final Http http;

    public Razorpay(String keyId, String keySecret, String webhookSecret, Http http) {
      if (keyId == null || keyId.isBlank() || keySecret == null || keySecret.isBlank()) {
        throw new IllegalStateException("BILLING_PROVIDER=razorpay needs BILLING_RAZORPAY_KEY_ID and BILLING_RAZORPAY_KEY_SECRET");
      }
      this.keyId = keyId;
      this.keySecret = keySecret;
      this.webhookSecret = webhookSecret;
      this.http = http;
    }

    public String name() { return "razorpay"; }
    public String keyId() { return keyId; }

    private JsonNode call(String method, String path, Object body) {
      Http.Response r = http.json(method, API + path, Http.basic(keyId, keySecret), body);
      if (!r.ok()) {
        String msg = r.body().path("error").path("description").asText("");
        throw new IllegalStateException(msg.isEmpty() ? "Razorpay error " + r.status() : msg);
      }
      return r.body();
    }

    public String createPlan(String name, long amountCents, String currency) {
      return call("POST", "/plans", Map.of("period", "monthly", "interval", 1,
          "item", Map.of("name", name, "amount", amountCents, "currency", currency))).path("id").asText();
    }

    public String createSubscription(String planId, Instant startAt, Map<String, String> notes) {
      Map<String, Object> body = new LinkedHashMap<>();
      body.put("plan_id", planId);
      body.put("total_count", 120);
      body.put("customer_notify", 1);
      body.put("notes", notes);
      if (startAt != null) body.put("start_at", startAt.getEpochSecond());
      return call("POST", "/subscriptions", body).path("id").asText();
    }

    public void changePlan(String subscriptionId, String planId) {
      call("PATCH", "/subscriptions/" + subscriptionId, Map.of("plan_id", planId, "schedule_change_at", "now", "customer_notify", 1));
    }

    public void cancel(String subscriptionId, boolean atCycleEnd) {
      call("POST", "/subscriptions/" + subscriptionId + "/cancel", Map.of("cancel_at_cycle_end", atCycleEnd ? 1 : 0));
    }

    /** Checkout returns payment id + subscription id + signature = HMAC(payment_id|subscription_id, key_secret). */
    public boolean verifyCheckout(String subscriptionId, Map<String, Object> payload) {
      if (!(payload.get("razorpay_payment_id") instanceof String pid) || !(payload.get("razorpay_signature") instanceof String sig)) return false;
      if (!subscriptionId.equals(payload.get("razorpay_subscription_id"))) return false;
      return SecretBox.safeEquals(SecretBox.hmacHex(keySecret, (pid + "|" + subscriptionId).getBytes(StandardCharsets.UTF_8)), sig);
    }

    public String createOrder(long amountCents, String currency, String receipt, Map<String, String> notes) {
      return call("POST", "/orders", Map.of("amount", amountCents, "currency", currency, "receipt", receipt, "notes", notes)).path("id").asText();
    }

    /** Checkout returns order id + payment id + signature = HMAC(order_id|payment_id, key_secret). */
    public boolean verifyOrder(String orderId, Map<String, Object> payload) {
      if (!(payload.get("razorpay_payment_id") instanceof String pid) || !(payload.get("razorpay_signature") instanceof String sig)) return false;
      if (!orderId.equals(payload.get("razorpay_order_id"))) return false;
      return SecretBox.safeEquals(SecretBox.hmacHex(keySecret, (orderId + "|" + pid).getBytes(StandardCharsets.UTF_8)), sig);
    }

    public Link createLink(long amountCents, String currency, String description, String name, String email, Map<String, String> notes,
                           Instant expireBy, String callbackUrl) {
      Map<String, Object> body = new LinkedHashMap<>();
      body.put("amount", amountCents);
      body.put("currency", currency);
      body.put("description", description);
      body.put("customer", Map.of("name", name, "email", email));
      body.put("notify", Map.of("email", true, "sms", false));
      body.put("reminder_enable", true);
      body.put("notes", notes);
      body.put("expire_by", expireBy.getEpochSecond());
      body.put("callback_url", callbackUrl);
      body.put("callback_method", "get");
      JsonNode r = call("POST", "/payment_links", body);
      return new Link(r.path("id").asText(), r.path("short_url").asText());
    }

    public void cancelLink(String linkId) {
      call("POST", "/payment_links/" + linkId + "/cancel", Map.of());
    }

    public Event parseWebhook(byte[] raw, String signature) {
      if (webhookSecret == null || webhookSecret.isBlank()) throw new ApiException(400, "Billing webhook secret is not set", "WEBHOOK_NOT_CONFIGURED");
      if (signature == null || !SecretBox.safeEquals(SecretBox.hmacHex(webhookSecret, raw), signature)) {
        throw new ApiException(400, "Invalid webhook signature", "BAD_SIGNATURE");
      }
      try {
        JsonNode b = JSON.readTree(raw);
        JsonNode sub = b.path("payload").path("subscription").path("entity");
        JsonNode pay = b.path("payload").path("payment").path("entity");
        OffsetDateTime end = sub.hasNonNull("current_end") ? Instant.ofEpochSecond(sub.get("current_end").asLong()).atOffset(ZoneOffset.UTC) : null;
        Payment p = pay.isMissingNode() ? null : new Payment(pay.path("id").asText(), pay.path("amount").asLong(), pay.path("currency").asText("INR"));
        String event = b.path("event").asText();
        String orderId = "order.paid".equals(event) ? b.path("payload").path("order").path("entity").path("id").asText(null) : null;
        String linkId = "payment_link.paid".equals(event) ? b.path("payload").path("payment_link").path("entity").path("id").asText(null) : null;
        return new Event(event, sub.path("id").asText(null), end, p, orderId, linkId);
      } catch (IOException e) {
        throw ApiException.bad("Invalid webhook body");
      }
    }
  }

  static List<String> subscribedStates() {
    return List.of("authenticated", "active", "past_due");
  }
}
