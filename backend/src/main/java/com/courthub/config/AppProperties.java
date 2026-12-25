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
  public record Messaging(String provider, Twilio twilio) {
    /** Twilio without its keys counts as none: messages are off, everything else works. */
    public String provider() { return missing() == null ? provider : "none"; }

    /** What is left to set, or null. */
    String missing() {
      return "twilio".equals(provider) && (twilio == null || blank(twilio.accountSid()) || blank(twilio.authToken()))
          ? "NOTIFY_PROVIDER=twilio needs TWILIO_ACCOUNT_SID and TWILIO_AUTH_TOKEN. SMS and WhatsApp alerts are off until they are set." : null;
    }
  }

  public record Twilio(String accountSid, String authToken, String smsFrom, String whatsappFrom, String whatsappReadyContentSid) {}

  /** Email: provider is mock (writes to the log; the platform admin can read it), resend, or none. */
  public record Email(String provider, String from, String resendApiKey) {
    public String provider() { return missing() == null ? provider : "none"; }

    String missing() {
      return "resend".equals(provider) && blank(resendApiKey)
          ? "EMAIL_PROVIDER=resend needs RESEND_API_KEY. No email is sent until it is set, including password resets and invitations." : null;
    }
  }

  /** Plan fees paid by businesses to the platform: razorpay (platform's own account), mock, or none (off). */
  public record Billing(String provider, String keyId, String keySecret, String webhookSecret, int graceDays) {
    public String provider() { return missing() == null ? provider : "none"; }

    String missing() {
      return "razorpay".equals(provider) && (blank(keyId) || blank(keySecret))
          ? "BILLING_PROVIDER=razorpay needs BILLING_RAZORPAY_KEY_ID and BILLING_RAZORPAY_KEY_SECRET. Businesses cannot pay for plans online until they are set." : null;
    }
  }

  /** Outside services that are chosen but have no keys yet. They stay off; they never stop the server from starting. */
  java.util.List<String> unfinished() {
    return java.util.stream.Stream.of(messaging == null ? null : messaging.missing(), email == null ? null : email.missing(), billing == null ? null : billing.missing())
        .filter(java.util.Objects::nonNull).toList();
  }

  private static boolean blank(String s) {
    return s == null || s.isBlank();
  }

  public boolean mockPayments() {
    return "mock".equals(paymentProvider);
  }
}
