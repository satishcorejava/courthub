package com.courthub.it;

import com.courthub.common.Http;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.util.ArrayList;
import java.util.List;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Primary;
import org.springframework.jdbc.core.simple.JdbcClient;

/**
 * Starts the real backend on a random port with a throwaway embedded PostgreSQL (fresh schema + demo data) and
 * calls it the way the Express gateway does: with the internal key and the site host header.
 * All providers are development stand-ins; Razorpay HTTP calls go to {@link FakeHttp}.
 */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT, properties = {
    "courthub.embedded-db.data-dir=", "courthub.embedded-db.port=0", "courthub.internal-key=test-internal-key",
    "courthub.seed-demo=true", "courthub.payment-provider=mock", "courthub.messaging.provider=mock",
    "courthub.email.provider=mock", "courthub.billing.provider=mock", "courthub.public-url=http://app.test",
    "server.address=127.0.0.1"})
@org.springframework.context.annotation.Import(ApiTestBase.FakeHttpConfig.class)
abstract class ApiTestBase {
  static final ObjectMapper JSON = new ObjectMapper();
  static final HttpClient CLIENT = HttpClient.newHttpClient();

  @LocalServerPort int port;
  @Autowired JdbcClient jdbc;
  @Autowired com.courthub.auth.JwtService jwtService;
  @Autowired FakeHttp fakeHttp;

  /** Stands in for Razorpay, Twilio and Resend: records requests, returns a canned answer. */
  static class FakeHttp extends Http {
    final List<HttpRequest> requests = new ArrayList<>();
    volatile String body = "{\"id\":\"order_FAKE\"}";

    @Override
    protected synchronized Response send(HttpRequest req) {
      requests.add(req);
      try {
        return new Response(200, JSON.readTree(body));
      } catch (IOException e) {
        throw new IllegalStateException(e);
      }
    }
  }

  @TestConfiguration
  static class FakeHttpConfig {
    @Bean
    @Primary
    FakeHttp fakeHttp() {
      return new FakeHttp();
    }
  }

  record Res(int status, JsonNode body, java.net.http.HttpHeaders headers) {
    String error() { return body.path("error").asText(); }
    String code() { return body.path("code").asText(); }
  }

  /** One caller: optional bearer token (as the gateway sends it) and site host. */
  class Api {
    String token;
    String host = "localhost";
    boolean internalKey = true;

    Api as(String token) { this.token = token; return this; }
    Api onHost(String host) { this.host = host; return this; }

    Res call(String method, String path, Object body) {
      try {
        HttpRequest.Builder b = HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + port + "/api" + path)).header("X-Site-Host", host);
        if (internalKey) b.header("X-Internal-Key", "test-internal-key");
        if (token != null) b.header("Authorization", "Bearer " + token);
        if (body instanceof byte[] raw) {
          b.header("Content-Type", "application/json").method(method, HttpRequest.BodyPublishers.ofByteArray(raw));
        } else if (body != null) {
          b.header("Content-Type", "application/json").method(method, HttpRequest.BodyPublishers.ofString(JSON.writeValueAsString(body)));
        } else {
          b.method(method, method.equals("GET") ? HttpRequest.BodyPublishers.noBody() : HttpRequest.BodyPublishers.ofString("{}"));
          if (!method.equals("GET")) b.header("Content-Type", "application/json");
        }
        HttpResponse<String> r = CLIENT.send(b.build(), HttpResponse.BodyHandlers.ofString());
        return new Res(r.statusCode(), r.body() == null || r.body().isBlank() ? JSON.createObjectNode() : JSON.readTree(r.body()), r.headers());
      } catch (IOException | InterruptedException e) {
        throw new IllegalStateException(e);
      }
    }

    Res get(String path) { return call("GET", path, null); }
    Res post(String path, Object body) { return call("POST", path, body); }
    Res patch(String path, Object body) { return call("PATCH", path, body); }
    Res put(String path, Object body) { return call("PUT", path, body); }
    Res delete(String path) { return call("DELETE", path, null); }
  }

  Api anon() {
    return new Api();
  }

  /** Signs in with a demo account and returns a caller using its session token. */
  Api login(String email, String password) {
    Res r = anon().post("/auth/login", java.util.Map.of("email", email, "password", password));
    if (r.status() != 200) throw new AssertionError("login failed for " + email + ": " + r.body());
    return anon().as(r.body().path("token").asText());
  }

  /**
   * The demo platform owner, signed in as if two-factor had just been confirmed (platform owners need it; the
   * two-factor steps themselves are tested in TwoFactorApiTest).
   */
  Api platform() {
    return platformAs("platform@courthub.test", 0);
  }

  /** A platform owner's session whose two-factor was confirmed this many seconds ago. */
  Api platformAs(String email, long mfaSecondsAgo) {
    jdbc.sql("UPDATE users SET mfa_enabled_at = COALESCE(mfa_enabled_at, now()), last_seen_at = now() WHERE lower(email) = ?").param(email).update();
    var u = jdbc.sql("SELECT * FROM users WHERE lower(email) = ?").param(email).query(com.courthub.auth.UserRow.class).single();
    return anon().as(jwtService.issue(u, java.time.Instant.now().getEpochSecond() - mfaSecondsAgo));
  }

  Api metroAdmin() {
    return login("admin@metromall.test", "demo1234");
  }

  /** The first item that can be ordered at a court. */
  JsonNode firstItem(String slug) {
    for (JsonNode i : anon().get("/public/courts/" + slug).body().path("items")) {
      if (i.path("isAvailable").asBoolean()) return i;
    }
    throw new AssertionError("no available item at " + slug);
  }

  /** Waits for background work (alerts, emails) to finish. */
  static <T> T eventually(java.util.function.Supplier<T> f) throws InterruptedException {
    for (int i = 0; i < 40; i++) {
      T v = f.get();
      if (v != null && !Boolean.FALSE.equals(v)) return v;
      Thread.sleep(250);
    }
    return f.get();
  }
}
