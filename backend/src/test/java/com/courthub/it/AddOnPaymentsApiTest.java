package com.courthub.it;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.courthub.billing.AddOns;
import com.courthub.billing.SubscriptionGateway;
import com.fasterxml.jackson.databind.JsonNode;
import java.time.OffsetDateTime;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;

/** Owners try add-ons free and pay for them; the platform sends payment links; reminders and grace days. */
class AddOnPaymentsApiTest extends ApiTestBase {
  @Autowired AddOns addOns;
  private static int counter;

  private static JsonNode feature(JsonNode view, String key) {
    for (JsonNode f : view.path("features")) if (f.path("key").asText().equals(key)) return f;
    throw new AssertionError("no feature " + key + " in " + view);
  }

  record Biz(Api owner, String tenantId, String email) {}

  /** A new business on the Basic plan, so nothing else in the test run touches it. */
  private Biz signup() {
    String slug = "addon-" + System.nanoTime() % 1_000_000_000 + (counter++);
    String email = slug + "@example.test";
    Res su = anon().post("/signup", Map.of("businessType", "restaurant", "name", "Add-on Cafe " + slug, "slug", slug, "planId", "basic",
        "ownerName", "Owner", "email", email, "password", "owner-pass-1", "website", ""));
    assertEquals(201, su.status(), su.body().toString());
    String id = jdbc.sql("SELECT id FROM tenants WHERE slug = ?").param(slug).query(UUID.class).single().toString();
    return new Biz(anon().as(su.body().path("token").asText()), id, email);
  }

  private int emails(String tenantId, String template) {
    return jdbc.sql("SELECT COUNT(*) FROM emails WHERE tenant_id = ?::uuid AND template = ?").params(tenantId, template).query(Integer.class).single();
  }

  private static OffsetDateTime at(JsonNode n) {
    return OffsetDateTime.parse(n.asText());
  }

  private static boolean near(OffsetDateTime a, OffsetDateTime b) {
    return Math.abs(a.toEpochSecond() - b.toEpochSecond()) < 2 * 86400;
  }

  @Test
  void ownerTriesAnAddOnThenPaysForAYear() {
    Biz b = signup();
    Api owner = b.owner();
    JsonNode mine = owner.get("/admin/features").body();
    assertTrue(mine.path("canPay").asBoolean());
    assertEquals(14, mine.path("trialDays").asInt());
    assertEquals("[{\"months\":1,\"payFor\":1},{\"months\":3,\"payFor\":3},{\"months\":6,\"payFor\":6},{\"months\":12,\"payFor\":10}]", mine.path("terms").toString());
    assertFalse(feature(mine, "kiosk").path("trialUsed").asBoolean());

    // Bookings needs table service first.
    Res needs = owner.post("/admin/features/bookings/trial", Map.of());
    assertEquals(409, needs.status());
    assertEquals("NEEDS_FEATURE", needs.body().path("code").asText());

    // A 14-day trial, once.
    JsonNode tried = owner.post("/admin/features/kiosk/trial", Map.of()).body();
    JsonNode k = feature(tried, "kiosk");
    assertEquals("trial", k.path("source").asText(), tried.toString());
    assertTrue(k.path("trialUsed").asBoolean());
    OffsetDateTime trialEnd = at(k.path("until"));
    assertTrue(near(trialEnd, OffsetDateTime.now().plusDays(14)), trialEnd.toString());
    assertTrue(owner.get("/auth/me").body().path("tenant").path("features").toString().contains("kiosk"));
    assertEquals(1, emails(b.tenantId(), "addon_trial_started"));
    assertEquals(409, owner.post("/admin/features/kiosk/trial", Map.of()).status());

    // Paying during the trial: a year costs ten months and starts when the trial ends.
    assertEquals(400, owner.post("/admin/features/kiosk/checkout", Map.of("months", 2)).status());
    assertEquals(404, owner.post("/admin/features/nope/checkout", Map.of("months", 1)).status());
    JsonNode co = owner.post("/admin/features/kiosk/checkout", Map.of("months", 12)).body();
    String pid = co.path("paymentId").asText();
    assertEquals(999000, co.path("checkout").path("amountCents").asLong());
    assertEquals("mock", co.path("checkout").path("provider").asText());
    assertTrue(near(at(co.path("checkout").path("startsAt")), trialEnd));

    Res failed = owner.post("/admin/addon-payments/" + pid + "/confirm", Map.of("mockResult", "failed"));
    assertEquals(402, failed.status());
    assertEquals("trial", feature(owner.get("/admin/features").body(), "kiosk").path("source").asText());

    JsonNode paid = owner.post("/admin/addon-payments/" + pid + "/confirm", Map.of("mockResult", "success")).body();
    assertEquals("paid", paid.path("payment").path("status").asText(), paid.toString());
    k = feature(paid.path("features"), "kiosk");
    assertEquals("paid", k.path("source").asText());
    assertTrue(near(at(k.path("until")), trialEnd.plusMonths(12)), k.toString());
    assertEquals(1, emails(b.tenantId(), "addon_receipt"));
    // Confirming twice changes nothing.
    assertEquals(200, owner.post("/admin/addon-payments/" + pid + "/confirm", Map.of("mockResult", "success")).status());
    assertEquals(1, jdbc.sql("SELECT COUNT(*) FROM feature_grants WHERE tenant_id = ?::uuid AND kind = 'paid'").param(b.tenantId()).query(Integer.class).single());

    // It is in the payment history.
    JsonNode inv = owner.get("/admin/billing").body().path("invoices").get(0);
    assertEquals("kiosk", inv.path("feature").asText());
    assertFalse(inv.path("featureName").asText().isEmpty());
    assertEquals(12, inv.path("months").asInt());
    assertEquals(999000, inv.path("amountCents").asLong());

    // Once stopped, the trial cannot be taken again.
    Api platform = platform();
    platform.post("/platform/tenants/" + b.tenantId() + "/features/kiosk/stop", Map.of("reason", "test"));
    Res again = owner.post("/admin/features/kiosk/trial", Map.of());
    assertEquals("TRIAL_USED", again.body().path("code").asText(), again.body().toString());
    // Staff who are not owners cannot pay.
    assertEquals(403, login("burgerbarn@metromall.test", "demo1234").post("/admin/features/kiosk/checkout", Map.of("months", 1)).status());
  }

  @Test
  void platformSendsAPaymentLinkAndRemindersFollowThePaidTime() {
    Biz b = signup();
    Api owner = b.owner();
    Api platform = platform();
    String base = "/platform/tenants/" + b.tenantId();

    JsonNode sent = platform.post(base + "/features/cash_shifts/link", Map.of("months", 3, "note", "Quarterly")).body();
    assertTrue(sent.path("canSendLinks").asBoolean());
    JsonNode link = sent.path("payments").get(0);
    assertEquals("pending", link.path("status").asText(), sent.toString());
    assertEquals(89700, link.path("amountCents").asLong());
    assertTrue(link.path("linkUrl").asText().startsWith("http://app.test/staff/billing?pay="), link.toString());
    assertEquals(1, emails(b.tenantId(), "addon_payment_link"));
    Res dup = platform.post(base + "/features/cash_shifts/link", Map.of("months", 1));
    assertEquals("LINK_PENDING", dup.body().path("code").asText());

    // The owner pays it from Billing.
    JsonNode waiting = owner.get("/admin/features").body().path("waiting");
    assertEquals(1, waiting.size());
    String pid = waiting.get(0).path("id").asText();
    assertEquals(200, owner.post("/admin/addon-payments/" + pid + "/pay", Map.of()).status());
    JsonNode paid = owner.post("/admin/addon-payments/" + pid + "/confirm", Map.of("mockResult", "success")).body();
    JsonNode cs = feature(paid.path("features"), "cash_shifts");
    assertEquals("paid", cs.path("source").asText());
    assertTrue(near(at(cs.path("until")), OffsetDateTime.now().plusMonths(3)));
    assertEquals(0, paid.path("features").path("waiting").size());
    assertEquals(200, owner.post("/counter/shift/open", Map.of("floatCents", 0)).status());
    owner.post("/counter/shift/close", Map.of("countedCents", 0));

    // A cancelled link cannot be paid.
    platform.post(base + "/features/item_options/link", Map.of("months", 1));
    String io = jdbc.sql("SELECT id FROM addon_payments WHERE tenant_id = ?::uuid AND feature = 'item_options'").param(b.tenantId()).query(UUID.class).single().toString();
    assertEquals("cancelled", platform.post(base + "/addon-payments/" + io + "/cancel", Map.of()).body().path("payments").get(0).path("status").asText());
    assertEquals(409, owner.post("/admin/addon-payments/" + io + "/pay", Map.of()).status());

    // Paid through the link itself: the webhook switches it on, once.
    platform.post(base + "/features/smart_menu/link", Map.of("months", 1));
    String linkId = jdbc.sql("SELECT link_id FROM addon_payments WHERE tenant_id = ?::uuid AND feature = 'smart_menu'").param(b.tenantId()).query(String.class).single();
    var ev = new SubscriptionGateway.Event("payment_link.paid", null, null, new SubscriptionGateway.Payment("pay_link_1" + b.tenantId().substring(0, 6), 39900, "INR"), null, linkId);
    assertEquals("addon_paid", addOns.applyEvent(ev));
    assertEquals("duplicate", addOns.applyEvent(ev));
    assertEquals("paid", feature(owner.get("/admin/features").body(), "smart_menu").path("source").asText());

    // Reminders: ending soon, then grace days (still on), then off. Each is sent once.
    String grant = "UPDATE feature_grants SET ends_at = now() + ?::interval, grace_ends_at = now() + ?::interval WHERE tenant_id = ?::uuid AND feature = 'cash_shifts'";
    jdbc.sql(grant).params("2 days", "5 days", b.tenantId()).update();
    addOns.remind();
    addOns.remind();
    assertEquals(1, emails(b.tenantId(), "addon_ending"));
    jdbc.sql(grant).params("-1 day", "2 days", b.tenantId()).update();
    addOns.remind();
    assertEquals(1, emails(b.tenantId(), "addon_grace"));
    JsonNode grace = feature(owner.get("/admin/features").body(), "cash_shifts");
    assertTrue(grace.path("on").asBoolean());
    assertTrue(grace.path("grace").asBoolean(), grace.toString());
    jdbc.sql(grant).params("-4 days", "-1 hour", b.tenantId()).update();
    addOns.remind();
    addOns.remind();
    assertEquals(1, emails(b.tenantId(), "addon_off"));
    assertFalse(feature(owner.get("/admin/features").body(), "cash_shifts").path("on").asBoolean());
    assertEquals(402, owner.post("/counter/shift/open", Map.of("floatCents", 0)).status());
  }
}
