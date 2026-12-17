package com.courthub.payments;

import java.util.Map;
import java.util.UUID;

/**
 * A way for customers to pay online. Each business connects its own Razorpay account, so money settles straight
 * to the business; the platform never holds it.
 */
public interface PaymentGateway {
  String name();

  /** Creates the provider-side order for the exact amount; returns its id. */
  String createOrder(UUID orderId, long amountCents, String currency, Map<String, String> notes);

  /** What the browser needs to open checkout. */
  Map<String, Object> clientParams(String providerOrderId, long amountCents, String currency, String description);

  /** Checks the proof of payment the browser received; returns the payment id, or null if it is not genuine. */
  String verify(String providerOrderId, Map<String, Object> payload);

  /** Reads a signed webhook; null if this gateway has no webhooks. */
  default WebhookEvent parseWebhook(byte[] rawBody, String signature) {
    return null;
  }

  /** Full or partial refund; returns the refund id. */
  String refund(String paymentId, long amountCents);

  /** A one-time UPI QR for an exact amount, paid by scanning with any UPI app (counter sales). */
  record UpiQr(String id, String upiLink, String imageUrl) {}

  /** Creates a single-use UPI QR for the exact amount that stops working at closeByEpochSeconds; null if not supported. */
  default UpiQr createUpiQr(UUID orderId, long amountCents, String description, long closeByEpochSeconds) {
    return null;
  }

  /** The payment id if the QR has been paid the exact amount, else null. */
  default String upiQrPayment(String qrId, long amountCents) {
    return null;
  }

  /** Stops a QR from taking payments (the sale was cancelled). Best effort. */
  default void closeUpiQr(String qrId) {}

  record WebhookEvent(String type, String providerOrderId, String paymentId, Long amountCents) {}
}
