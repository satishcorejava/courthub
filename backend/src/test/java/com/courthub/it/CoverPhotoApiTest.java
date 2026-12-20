package com.courthub.it;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.net.URI;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.util.Base64;
import java.util.Map;
import org.junit.jupiter.api.Test;

/** A business's cover photo: the owner uploads it on Branding; the ordering page gets a cacheable link. */
class CoverPhotoApiTest extends ApiTestBase {
  static final String PNG = "data:image/png;base64," + ItemImagesApiTest.PNG_B64;

  HttpResponse<byte[]> fetch(String path) throws Exception {
    return CLIENT.send(HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + port + path)).header("X-Internal-Key", "test-internal-key").build(),
        HttpResponse.BodyHandlers.ofByteArray());
  }

  @Test
  void coverIsUploadedShownAndRemoved() throws Exception {
    Api owner = login("owner@sindus.test", "demo1234");
    assertTrue(anon().get("/public/courts/sindus").body().path("court").path("coverUrl").isMissingNode(), "no cover yet");

    Res up = owner.put("/admin/branding/cover", Map.of("image", PNG));
    assertEquals(200, up.status(), up.body().toString());
    String url = up.body().path("coverUrl").asText();
    assertTrue(url.startsWith("/api/public/courts/sindus/cover?v="), url);

    HttpResponse<byte[]> img = fetch(url);
    assertEquals(200, img.statusCode());
    assertEquals("image/png", img.headers().firstValue("Content-Type").orElse(""));
    assertTrue(img.headers().firstValue("Cache-Control").orElse("").contains("immutable"));
    assertArrayEquals(Base64.getDecoder().decode(ItemImagesApiTest.PNG_B64), img.body());

    // The same link reaches the ordering page, the business's own site and the owner's settings.
    assertEquals(url, anon().get("/public/courts/sindus").body().path("court").path("coverUrl").asText());
    assertEquals(url, anon().onHost("sindus.localhost").get("/site").body().path("brand").path("coverUrl").asText());
    assertEquals(url, owner.get("/admin/settings").body().path("tenant").path("coverUrl").asText());

    // A new photo gets a new link, so caches never show the old one.
    String url2 = owner.put("/admin/branding/cover", Map.of("image", PNG)).body().path("coverUrl").asText();
    assertNotEquals(url, url2);

    assertEquals(200, owner.delete("/admin/branding/cover").status());
    assertTrue(anon().get("/public/courts/sindus").body().path("court").path("coverUrl").isMissingNode());
    assertEquals(404, fetch(url2).statusCode());
  }

  @Test
  void onlyRealImagesFromTheBusinessItself() {
    Api owner = login("owner@sindus.test", "demo1234");
    String fake = Base64.getEncoder().encodeToString("not an image".getBytes());
    assertEquals(400, owner.put("/admin/branding/cover", Map.of("image", "data:image/png;base64," + fake)).status());
    assertEquals(400, owner.put("/admin/branding/cover", Map.of("image", "data:image/svg+xml;base64," + fake)).status());
    assertEquals(401, anon().put("/admin/branding/cover", Map.of("image", PNG)).status());

    // Another business's owner changes only their own cover.
    assertEquals(200, metroAdmin().put("/admin/branding/cover", Map.of("image", PNG)).status());
    assertTrue(anon().get("/public/courts/sindus").body().path("court").path("coverUrl").isMissingNode());
    assertTrue(anon().get("/public/courts/metro-mall").body().path("court").path("coverUrl").asText().contains("/courts/metro-mall/"));
    metroAdmin().delete("/admin/branding/cover");
  }
}
