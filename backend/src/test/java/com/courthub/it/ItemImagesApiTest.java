package com.courthub.it;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.fasterxml.jackson.databind.JsonNode;
import java.net.URI;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.util.Base64;
import java.util.Map;
import org.junit.jupiter.api.Test;

/** Menu item photos: owners upload them; the counter, customer page and menu editor get a cacheable link. */
class ItemImagesApiTest extends ApiTestBase {
  static final String PNG_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

  HttpResponse<byte[]> fetch(String path) throws Exception {
    return CLIENT.send(HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + port + path)).header("X-Internal-Key", "test-internal-key").build(),
        HttpResponse.BodyHandlers.ofByteArray());
  }

  JsonNode firstItem(Api owner) {
    String stall = owner.get("/admin/stalls").body().path("stalls").get(0).path("id").asText();
    return owner.get("/admin/items?stallId=" + stall).body().path("items").get(0);
  }

  @Test
  void photoIsUploadedServedAndRemoved() throws Exception {
    Api owner = login("owner@sindus.test", "demo1234");
    JsonNode item = firstItem(owner);
    String id = item.path("id").asText();

    Res up = owner.put("/admin/items/" + id + "/image", Map.of("image", "data:image/png;base64," + PNG_B64));
    assertEquals(200, up.status(), up.body().toString());
    String url = up.body().path("item").path("imageUrl").asText();
    assertTrue(url.startsWith("/api/public/items/" + id + "/image?v="), url);

    HttpResponse<byte[]> img = fetch(url);
    assertEquals(200, img.statusCode());
    assertEquals("image/png", img.headers().firstValue("Content-Type").orElse(""));
    assertTrue(img.headers().firstValue("Cache-Control").orElse("").contains("immutable"));
    assertArrayEquals(Base64.getDecoder().decode(PNG_B64), img.body());

    // The same link reaches the menu editor, the customer page and the counter.
    assertEquals(url, firstItem(owner).path("imageUrl").asText());
    assertTrue(anon().onHost("sindus.localhost").get("/public/courts/sindus").body().path("items").findValues("imageUrl").stream()
        .anyMatch(u -> u.asText().equals(url)));
    assertTrue(owner.get("/counter").body().path("items").findValues("imageUrl").stream().anyMatch(u -> u.asText().equals(url)));

    // A new photo gets a new link, so caches never show the old one.
    String url2 = owner.put("/admin/items/" + id + "/image", Map.of("image", "data:image/png;base64," + PNG_B64)).body().path("item").path("imageUrl").asText();
    assertTrue(!url2.equals(url));

    Res removed = owner.delete("/admin/items/" + id + "/image");
    assertEquals(200, removed.status());
    assertTrue(removed.body().path("item").path("imageUrl").isMissingNode() || removed.body().path("item").path("imageUrl").isNull());
    assertEquals(404, fetch(url2).statusCode());
  }

  @Test
  void onlyRealSmallImagesFromTheOwner() {
    Api owner = login("owner@sindus.test", "demo1234");
    String id = firstItem(owner).path("id").asText();
    String fake = Base64.getEncoder().encodeToString("<svg onload=alert(1)>".getBytes());
    assertEquals(400, owner.put("/admin/items/" + id + "/image", Map.of("image", "data:image/png;base64," + fake)).status(), "not really a PNG");
    assertEquals(400, owner.put("/admin/items/" + id + "/image", Map.of("image", "data:image/svg+xml;base64," + fake)).status(), "no SVG");
    assertEquals(400, owner.put("/admin/items/" + id + "/image", Map.of("image", "https://example.com/burger.jpg")).status());
    byte[] big = new byte[410_000];
    big[0] = (byte) 0xff; big[1] = (byte) 0xd8; big[2] = (byte) 0xff;
    assertEquals(400, owner.put("/admin/items/" + id + "/image", Map.of("image", "data:image/jpeg;base64," + Base64.getEncoder().encodeToString(big))).status(), "too large");
    // Another business cannot change it.
    assertEquals(404, metroAdmin().put("/admin/items/" + id + "/image", Map.of("image", "data:image/png;base64," + PNG_B64)).status());
  }
}
