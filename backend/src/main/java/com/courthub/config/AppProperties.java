package com.courthub.config;

import org.springframework.boot.context.properties.ConfigurationProperties;

@ConfigurationProperties(prefix = "courthub")
public record AppProperties(
    String internalKey,
    String jwtSecret,
    int sessionHours,
    boolean seedDemo,
    String paymentProvider,
    int awaitingPaymentMinutes,
    EmbeddedDb embeddedDb,
    String publicUrl,
    String encryptionKey,
    int trialDays,
    boolean signupEnabled,
    Messaging messaging,
    Email email,
    Billing billing) {

  public record EmbeddedDb(String dataDir, int port) {}

  /** SMS / WhatsApp alerts: provider is mock (writes to the log), twilio, or none. */
  public record Messaging(String provider, Twilio twilio) {}

  public record Twilio(String accountSid, String authToken, String smsFrom, String whatsappFrom, String whatsappReadyContentSid) {}

  /** Email: provider is mock (writes to the log; the platform admin can read it), resend, or none. */
  public record Email(String provider, String from, String resendApiKey) {}

  /** Plan fees paid by businesses to the platform: razorpay (platform's own account), mock, or none (off). */
  public record Billing(String provider, String keyId, String keySecret, String webhookSecret, int graceDays) {}

  public boolean mockPayments() {
    return "mock".equals(paymentProvider);
  }
}
