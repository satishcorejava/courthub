package com.courthub.it;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.fasterxml.jackson.databind.JsonNode;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

/** Custom item number series per stall: new items count up inside it, renumbering moves a stall's items into it. */
class ItemSeriesApiTest extends ApiTestBase {

  private static JsonNode stall(Api owner, String id) {
    for (JsonNode s : owner.get("/admin/stalls").body().path("stalls")) if (s.path("id").asText().equals(id)) return s;
    throw new AssertionError("stall " + id + " not listed");
  }

  private static List<Integer> codes(Api owner, String stallId) {
    List<Integer> out = new ArrayList<>();
    for (JsonNode i : owner.get("/admin/items?stallId=" + stallId).body().path("items")) out.add(i.path("code").asInt());
    return out;
  }

  private static Map<String, Object> series(Object from, Object to) {
    Map<String, Object> m = new HashMap<>();
    m.put("codeFrom", from);
    m.put("codeTo", to);
    return m;
  }

  @Test
  void stallsNumberTheirItemsFromTheirOwnSeries() {
    Api owner = metroAdmin();
    var ra = owner.post("/admin/stalls", Map.of("name", "Series Stall A"));
    var rb = owner.post("/admin/stalls", Map.of("name", "Series Stall B"));
    assertEquals(201, ra.status(), ra.body().toString());
    assertEquals(201, rb.status(), rb.body().toString());
    String a = ra.body().path("stall").path("id").asText();
    String b = rb.body().path("stall").path("id").asText();

    JsonNode def = stall(owner, a).path("series");
    assertFalse(def.path("custom").asBoolean(), "no custom series yet");
    assertEquals(def.path("from").asInt() + 98, def.path("to").asInt(), "default series is the stall's hundred");

    // Set A to 5001–5003 and add items: they count up inside it.
    var set = owner.patch("/admin/stalls/" + a, series(5001, 5003));
    assertEquals(200, set.status(), set.body().toString());
    JsonNode listed = stall(owner, a).path("series");
    assertTrue(listed.path("custom").asBoolean());
    assertEquals(5001, listed.path("from").asInt());
    assertEquals(5003, listed.path("to").asInt());
    for (int n = 0; n < 3; n++) {
      var r = owner.post("/admin/items", Map.of("stallId", a, "name", "Series item " + n, "priceCents", 100));
      assertEquals(201, r.status(), r.body().toString());
    }
    assertEquals(List.of(5001, 5002, 5003), codes(owner, a));
    // A full series says so instead of numbering outside it.
    var full = owner.post("/admin/items", Map.of("stallId", a, "name", "One too many", "priceCents", 100));
    assertEquals(409, full.status());
    assertEquals("SERIES_FULL", full.body().path("code").asText());

    // Series of two stalls may not overlap; bad ranges are refused.
    var overlap = owner.patch("/admin/stalls/" + b, series(4990, 5001));
    assertEquals(409, overlap.status());
    assertEquals("SERIES_OVERLAP", overlap.body().path("code").asText());
    assertEquals(400, owner.patch("/admin/stalls/" + b, series(700, 600)).status());
    assertEquals(400, owner.patch("/admin/stalls/" + b, series(0, 10)).status());
    assertEquals(400, owner.patch("/admin/stalls/" + b, series(10, 100000)).status());
    assertEquals(400, owner.patch("/admin/stalls/" + b, series(10, null)).status());

    // Widen A and renumber it into a new range in the same request; order is kept.
    var moved = owner.patch("/admin/stalls/" + a, Map.of("codeFrom", 7001, "codeTo", 7099, "renumber", true));
    assertEquals(200, moved.status(), moved.body().toString());
    assertEquals(3, moved.body().path("renumbered").asInt());
    assertEquals(List.of(7001, 7002, 7003), codes(owner, a));
    assertEquals(201, owner.post("/admin/items", Map.of("stallId", a, "name", "Fourth", "priceCents", 100)).status());
    assertEquals(7004, codes(owner, a).get(3));

    // B's series may now use the freed 5000s; renumbering skips numbers other stalls already use.
    assertEquals(409, owner.patch("/admin/stalls/" + b, series(7003, 7010)).status(), "overlaps A's 7001–7099");
    assertEquals(200, owner.patch("/admin/stalls/" + b, series(5001, 5002)).status());
    owner.post("/admin/items", Map.of("stallId", b, "name", "B1", "priceCents", 100));
    owner.post("/admin/items", Map.of("stallId", b, "name", "B2", "priceCents", 100));
    assertEquals(List.of(5001, 5002), codes(owner, b));
    // Shrinking the series below the item count and renumbering fails and changes nothing.
    var tooSmall = owner.patch("/admin/stalls/" + b, Map.of("codeFrom", 6001, "codeTo", 6001, "renumber", true));
    assertEquals(409, tooSmall.status());
    assertEquals("SERIES_FULL", tooSmall.body().path("code").asText());
    assertEquals(List.of(5001, 5002), codes(owner, b));
    assertEquals(5001, stall(owner, b).path("series").path("from").asInt(), "series unchanged after the failed renumber");

    // Clearing the series goes back to the default hundred.
    assertEquals(200, owner.patch("/admin/stalls/" + b, series(null, null)).status());
    assertFalse(stall(owner, b).path("series").path("custom").asBoolean());
  }
}
