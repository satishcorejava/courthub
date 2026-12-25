package com.courthub.it;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.springframework.test.context.TestPropertySource;

/** Twilio, Resend and Razorpay billing are chosen, but their keys are empty: the server starts, with those parts off. */
@TestPropertySource(properties = {"courthub.messaging.provider=twilio", "courthub.messaging.twilio.account-sid=", "courthub.messaging.twilio.auth-token=",
    "courthub.email.provider=resend", "courthub.email.resend-api-key=", "courthub.billing.provider=razorpay", "courthub.billing.key-id=", "courthub.billing.key-secret="})
class MissingKeysApiTest extends ApiTestBase {
  @Test
  void startsAndOffersOnlyWhatWorks() {
    jdbc.sql("UPDATE tenants SET sms_enabled = TRUE, whatsapp_enabled = TRUE WHERE slug = 'metro-mall'").update();
    Res court = anon().get("/public/courts/metro-mall");
    assertEquals(200, court.status());
    assertEquals(0, court.body().path("court").path("notifyChannels").size(), "an alert that can't be sent is not offered");

    Map<String, Object> order = new java.util.HashMap<>(Map.of("customerName", "Asha", "paymentMethod", "cash",
        "items", List.of(Map.of("itemId", firstItem("metro-mall").path("id").asText(), "qty", 1))));
    Res placed = anon().post("/public/courts/metro-mall/orders", order);
    assertTrue(placed.status() < 300, () -> "ordering still works: " + placed.body());
    order.put("notifyChannel", "sms");
    order.put("customerPhone", "9876543210");
    assertEquals(400, anon().post("/public/courts/metro-mall/orders", order).status());

    Api owner = metroAdmin();
    assertEquals("none", owner.get("/admin/notifications").body().path("provider").asText());
    assertEquals("none", owner.get("/admin/billing").body().path("provider").asText());
    assertEquals("none", platform().get("/platform/emails").body().path("provider").asText());
  }
}
