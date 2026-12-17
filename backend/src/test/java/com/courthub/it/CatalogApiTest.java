package com.courthub.it;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.courthub.billing.Limits;
import com.courthub.tenant.TenantRow;
import com.fasterxml.jackson.databind.JsonNode;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;

/** The platform's plans and add-ons editor, and usage limits. Uses its own plan and businesses so other tests are unaffected. */
class CatalogApiTest extends ApiTestBase {
  @Autowired Limits limits;
  private static int counter;

  private static JsonNode find(JsonNode list, String field, String value) {
    for (JsonNode n : list) if (n.path(field).asText().equals(value)) return n;
    throw new AssertionError("no " + value + " in " + list);
  }

  record Biz(Api owner, String tenantId) {}

  private Biz signup(String planId) {
    String slug = "cat-" + System.nanoTime() % 1_000_000_000 + (counter++);
    Res su = anon().post("/signup", Map.of("businessType", "restaurant", "name", "Catalog Cafe " + slug, "slug", slug, "planId", "basic",
        "ownerName", "Owner", "email", slug + "@example.test", "password", "owner-pass-1", "website", ""));
    assertEquals(201, su.status(), su.body().toString());
    String id = jdbc.sql("SELECT id FROM tenants WHERE slug = ?").param(slug).query(UUID.class).single().toString();
    jdbc.sql("UPDATE tenants SET plan_id = ? WHERE id = ?::uuid").params(planId, id).update();
    return new Biz(anon().as(su.body().path("token").asText()), id);
  }

  private Res addUser(Api owner) {
    String email = "staff-" + System.nanoTime() + "@example.test";
    return owner.post("/admin/users", Map.of("name", "Cashier", "email", email, "role", "cashier", "password", "cashier-pass-1"));
  }

  private static Map<String, Object> plan(String name, long price, Integer staff, List<String> includes, boolean keep) {
    var m = new java.util.HashMap<String, Object>();
    m.put("name", name);
    m.put("priceCents", price);
    m.put("maxStalls", null);
    m.put("maxStaff", staff);
    m.put("maxTables", 10);
    m.put("maxItems", 100);
    m.put("maxMessages", 200);
    m.put("bullets", List.of("For testing", ""));
    m.put("includes", includes);
    m.put("keepForExisting", keep);
    return m;
  }

  @Test
  void platformEditsAPlanAndBusinessesKeepWhatItDrops() {
    jdbc.sql("""
        INSERT INTO plans (id, name, price_cents, max_stalls, features, sort) VALUES ('testplan', 'Test Plan', 100000, 5, '[]', 99)
        ON CONFLICT (id) DO NOTHING""").update();
    jdbc.sql("INSERT INTO plan_features (plan_id, feature) VALUES ('testplan', 'kiosk'), ('testplan', 'cash_shifts') ON CONFLICT DO NOTHING").update();
    Biz b = signup("testplan");
    assertEquals(201, addUser(b.owner()).status()); // two staff accounts with the owner
    Api platform = platform();
    assertEquals(403, b.owner().get("/platform/catalog").status());

    JsonNode cat = platform.get("/platform/catalog").body();
    JsonNode tp = find(cat.path("plans"), "id", "testplan");
    assertEquals("[\"kiosk\",\"cash_shifts\"]", tp.path("includes").toString());
    assertEquals(1, tp.path("businesses").asInt());
    assertEquals(5, cat.path("limitKinds").size());
    assertFalse(find(cat.path("plans"), "id", "enterprise").has("maxStalls"), "999 stalls shows as no limit");

    // Preview: drops the cash drawer, adds sizes and add-ons, allows one staff account (the business has two).
    var edit = plan("Test Plan", 150000, 1, List.of("kiosk", "item_options"), true);
    JsonNode pv = platform.post("/platform/plans/testplan/preview", edit).body();
    assertEquals("[\"Cash drawer shifts\"]", pv.path("losing").toString(), pv.toString());
    assertEquals("[\"Sizes and add-ons\"]", pv.path("gaining").toString());
    assertEquals("staff", pv.path("over").get(0).path("key").asText());
    assertEquals(2, pv.path("over").get(0).path("used").asInt());
    assertEquals(150000, pv.path("price").path("to").asLong());

    assertEquals(400, platform.put("/platform/plans/testplan", plan("Test Plan", -1, 1, List.of(), true)).status());
    assertEquals(400, platform.put("/platform/plans/testplan", plan("Test Plan", 1, 1, List.of("nope"), true)).status());

    JsonNode saved = platform.put("/platform/plans/testplan", edit).body();
    tp = find(saved.path("plans"), "id", "testplan");
    assertEquals(150000, tp.path("priceCents").asLong());
    assertEquals(1, tp.path("maxStaff").asInt());
    assertFalse(tp.has("maxStalls"));
    assertEquals("[\"For testing\"]", tp.path("bullets").toString());
    assertEquals(999, jdbc.sql("SELECT max_stalls FROM plans WHERE id = 'testplan'").query(Integer.class).single());
    String log = saved.path("history").get(0).path("summary").asText();
    assertTrue(log.contains("no longer includes Cash drawer shifts (kept free for 1 business"), log);
    assertTrue(log.contains("staff accounts no limit → 1"), log);

    JsonNode mine = b.owner().get("/admin/features").body();
    assertEquals("legacy", find(mine.path("features"), "key", "cash_shifts").path("source").asText());
    assertEquals("plan", find(mine.path("features"), "key", "item_options").path("source").asText());
    // Over the new staff limit: nothing is removed, but no one can be added.
    Res more = addUser(b.owner());
    assertEquals(402, more.status());
    assertEquals("PLAN_LIMIT", more.body().path("code").asText());

    // Dropping the kiosk without keeping it: the business loses it.
    platform.put("/platform/plans/testplan", plan("Test Plan", 150000, 1, List.of("item_options"), false));
    assertFalse(find(b.owner().get("/admin/features").body().path("features"), "key", "kiosk").path("on").asBoolean());
  }

  @Test
  void addOnsCanBeRepricedAndTakenOffSale() {
    Biz b = signup("basic");
    Api platform = platform();
    JsonNode wl = find(platform.get("/platform/catalog").body().path("features"), "key", "white_label");
    Map<String, Object> body = new java.util.HashMap<>(Map.of("name", wl.path("name").asText(), "blurb", wl.path("blurb").asText(),
        "icon", wl.path("icon").asText(), "priceCents", 199900, "onSale", false));
    try {
      JsonNode saved = platform.put("/platform/features/white_label", body).body();
      assertEquals(199900, find(saved.path("features"), "key", "white_label").path("priceCents").asLong());
      assertTrue(saved.path("history").get(0).path("summary").asText().contains("taken off sale"));
      assertEquals(400, platform.put("/platform/features/white_label", Map.of("name", "", "blurb", "x", "priceCents", 100)).status());

      // Off sale: not shown to a business without it, and it cannot be tried or bought.
      JsonNode mine = b.owner().get("/admin/features").body();
      for (JsonNode f : mine.path("features")) assertFalse(f.path("key").asText().equals("white_label"));
      assertEquals("NOT_ON_SALE", b.owner().post("/admin/features/white_label/trial", Map.of()).body().path("code").asText());
      assertEquals("NOT_ON_SALE", b.owner().post("/admin/features/white_label/checkout", Map.of("months", 1)).body().path("code").asText());
    } finally {
      body.put("priceCents", wl.path("priceCents").asLong());
      body.put("onSale", true);
      assertEquals(200, platform.put("/platform/features/white_label", body).status());
    }
    assertEquals(200, b.owner().post("/admin/features/white_label/trial", Map.of()).status());
  }

  @Test
  void limitsPerBusinessAndTheMonthlyMessageAllowance() {
    Biz b = signup("basic");
    Api platform = platform();
    String base = "/platform/tenants/" + b.tenantId() + "/limits/";

    // The owner sees usage against the plan's limits.
    JsonNode usage = b.owner().get("/admin/billing").body().path("usage");
    JsonNode staff = find(usage, "key", "staff");
    assertEquals(1, staff.path("used").asInt());
    assertEquals(15, staff.path("limit").asInt());
    assertFalse(staff.path("custom").asBoolean());

    // The platform gives this business room for two staff accounts only.
    JsonNode set = platform.put(base + "staff", Map.of("value", 2, "note", "Small trial")).body();
    assertTrue(find(set, "key", "staff").path("custom").asBoolean());
    assertEquals(201, addUser(b.owner()).status());
    assertEquals(402, addUser(b.owner()).status());
    platform.put(base + "staff", Map.of("unlimited", true));
    assertEquals(201, addUser(b.owner()).status());
    JsonNode reset = platform.put(base + "staff", Map.of("reset", true)).body();
    assertEquals(15, find(reset, "key", "staff").path("limit").asInt());
    assertEquals(400, platform.put(base + "staff", Map.of("value", 0)).status());
    assertEquals(404, platform.put(base + "nope", Map.of("value", 3)).status());

    // Menu items: one more fits, then it is full.
    int items = find(b.owner().get("/admin/billing").body().path("usage"), "key", "items").path("used").asInt();
    platform.put(base + "items", Map.of("value", items + 1));
    String stall = b.owner().get("/admin/stalls").body().path("stalls").get(0).path("id").asText();
    assertEquals(201, b.owner().post("/admin/items", Map.of("stallId", stall, "name", "Tea", "priceCents", 2000, "isVeg", true)).status());
    Res full = b.owner().post("/admin/items", Map.of("stallId", stall, "name", "Coffee", "priceCents", 3000, "isVeg", true));
    assertEquals(402, full.status(), full.body().toString());
    assertTrue(full.body().path("error").asText().contains("menu items"), full.body().toString());

    // Messages: at the month's allowance nothing more is queued, and the owner is told once.
    platform.put(base + "messages", Map.of("value", 0));
    TenantRow t = jdbc.sql("SELECT * FROM tenants WHERE id = ?::uuid").param(b.tenantId()).query(TenantRow.class).single();
    assertFalse(limits.messageAllowed(t));
    assertFalse(limits.messageAllowed(t));
    assertEquals(1, jdbc.sql("SELECT COUNT(*) FROM emails WHERE tenant_id = ?::uuid AND template = 'message_limit'").param(b.tenantId()).query(Integer.class).single());

    // Every change is in the log, and the platform's business panel shows usage.
    String history = platform.get("/platform/catalog").body().path("history").toString();
    assertTrue(history.contains("staff accounts set to 2 (Small trial)"), history);
    assertEquals(5, platform.get("/platform/tenants/" + b.tenantId() + "/features").body().path("usage").size());
  }
}
