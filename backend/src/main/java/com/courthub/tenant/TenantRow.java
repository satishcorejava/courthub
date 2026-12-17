package com.courthub.tenant;

import java.time.OffsetDateTime;
import java.util.UUID;

/** A business (tenant): a food court or a standalone restaurant. Read with SELECT * (extra columns are ignored). */
public record TenantRow(
    UUID id, String slug, String name, String location, String planId, String status, String businessType,
    Integer taxRateBp, String currency, String phoneCountryCode, Boolean smsEnabled, Boolean whatsappEnabled, Boolean notifyOnPlaced,
    String brandColor, String logoData, String tagline, String customDomain,
    String razorpayKeyId, String razorpayKeySecretEnc, String razorpayWebhookSecretEnc, OffsetDateTime razorpayConnectedAt,
    OffsetDateTime trialEndsAt, String signupSource, String billingStatus, String razorpaySubscriptionId, String subscriptionPlanId,
    OffsetDateTime currentPeriodEnd, OffsetDateTime billingUpdatedAt, OffsetDateTime createdAt, String menuLanguages, String upiId) {

  public boolean active() {
    return "active".equals(status);
  }

  public boolean restaurant() {
    return "restaurant".equals(businessType);
  }

  public boolean razorpayConnected() {
    return razorpayKeyId != null && !razorpayKeyId.isBlank();
  }
}
