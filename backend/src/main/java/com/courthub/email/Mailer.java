package com.courthub.email;

import com.courthub.common.Http;
import com.courthub.config.AppProperties;
import com.courthub.tenant.TenantRow;
import java.time.OffsetDateTime;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;

/**
 * Email: saved first, sent in the background with 3 retries. A dedupe key makes sure the same email (e.g. a
 * receipt for one payment) is never sent twice. Providers: mock (writes to the log; the platform admin can read
 * the text), resend (https://resend.com), or none (recorded as not sent).
 */
@Service
public class Mailer {
  private static final Logger log = LoggerFactory.getLogger(Mailer.class);
  private static final int MAX_ATTEMPTS = 3;

  private final JdbcClient jdbc;
  private final AppProperties props;
  private final Http http;
  private final String provider;

  public Mailer(JdbcClient jdbc, AppProperties props, Http http) {
    this.jdbc = jdbc;
    this.props = props;
    this.http = http;
    this.provider = props.email() == null ? "none" : props.email().provider();
    if ("resend".equals(provider) && (props.email().resendApiKey() == null || props.email().resendApiKey().isBlank())) {
      throw new IllegalStateException("EMAIL_PROVIDER=resend needs RESEND_API_KEY");
    }
    log.info("Email: {} (links point to {})", provider, props.publicUrl());
  }

  public String provider() {
    return provider;
  }

  /** A link into the React app, e.g. link("reset/abc") → https://app.example.com/reset/abc */
  public String link(String path) {
    return props.publicUrl().replaceAll("/$", "") + "/" + path;
  }

  public boolean send(String template, String to, Map<String, Object> data, UUID tenantId, String dedupeKey) {
    Map<String, Object> d = new HashMap<>(data);
    d.putIfAbsent("billingLink", link("staff/billing"));
    d.putIfAbsent("forgotLink", link("forgot"));
    EmailTemplates.Rendered r = EmailTemplates.render(template, d);
    int changed = jdbc.sql("""
        INSERT INTO emails (id, tenant_id, to_email, template, subject, body_text, body_html, status, dedupe_key)
        VALUES (?, ?, ?, ?, ?, ?, ?, 'queued', ?) ON CONFLICT (dedupe_key) DO NOTHING""")
        .params(UUID.randomUUID(), tenantId, to, template, r.subject(), r.text(), r.html(), dedupeKey).update();
    if (changed > 0) Thread.startVirtualThread(this::process);
    return changed > 0;
  }

  /** Sends to every active owner/manager of a business. */
  public void toOwners(TenantRow t, String template, Map<String, Object> data, String dedupeKey) {
    record Owner(String email, String name) {}
    List<Owner> owners = jdbc.sql("SELECT email, name FROM users WHERE tenant_id = ? AND role = 'court_admin' AND is_active").param(t.id()).query(Owner.class).list();
    for (Owner o : owners) {
      Map<String, Object> d = new HashMap<>(data);
      d.put("name", o.name());
      d.putIfAbsent("tenantName", t.name());
      send(template, o.email(), d, t.id(), dedupeKey == null ? null : dedupeKey + ":" + o.email());
    }
  }

  record Due(UUID id, String toEmail, String template, String subject, String bodyText, String bodyHtml, Integer attempts) {}

  @Scheduled(fixedDelay = 15_000, initialDelay = 5_000)
  public synchronized void process() {
    List<Due> due = jdbc.sql("SELECT id, to_email, template, subject, body_text, body_html, attempts FROM emails WHERE status = 'queued' AND next_attempt_at <= now() ORDER BY created_at LIMIT 50")
        .query(Due.class).list();
    for (Due e : due) {
      int attempts = e.attempts() + 1;
      try {
        String ref = switch (provider) {
          case "mock" -> {
            log.info("[email:mock] To: {} | {}\n{}", e.toEmail(), e.subject(), e.bodyText());
            yield "mock_" + UUID.randomUUID().toString().substring(0, 12);
          }
          case "resend" -> resend(e);
          default -> throw new IllegalStateException("No email provider is set up (EMAIL_PROVIDER)");
        };
        jdbc.sql("UPDATE emails SET status = 'sent', attempts = ?, provider_ref = ?, error = '', sent_at = now()"
            // Links in emails sign people in, so the text is not kept once it has really been sent.
            + ("mock".equals(provider) ? "" : ", body_text = '', body_html = ''") + " WHERE id = ?").params(attempts, ref, e.id()).update();
      } catch (RuntimeException ex) {
        boolean failed = attempts >= MAX_ATTEMPTS || "none".equals(provider);
        String msg = String.valueOf(ex.getMessage());
        jdbc.sql("UPDATE emails SET status = ?, attempts = ?, error = ?, next_attempt_at = ? WHERE id = ?")
            .params(failed ? "failed" : "queued", attempts, msg.substring(0, Math.min(300, msg.length())),
                OffsetDateTime.now().plusSeconds(30L * (1L << (attempts - 1))), e.id()).update();
        if (!"none".equals(provider)) log.warn("Email {} to {} {}: {}", e.template(), e.toEmail(), failed ? "failed" : "will retry", msg);
      }
    }
  }

  private String resend(Due e) {
    Http.Response r = http.json("POST", "https://api.resend.com/emails", "Bearer " + props.email().resendApiKey(),
        Map.of("from", props.email().from(), "to", List.of(e.toEmail()), "subject", e.subject(), "text", e.bodyText(), "html", e.bodyHtml()));
    if (!r.ok()) throw new IllegalStateException("Resend " + r.status() + ": " + r.body().path("message").asText("request failed"));
    return r.body().path("id").asText("");
  }
}
