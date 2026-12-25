package com.courthub.notify;

import com.courthub.common.ApiException;
import com.courthub.common.Http;
import com.courthub.config.AppProperties;
import com.courthub.orders.OrderViews.Order;
import com.courthub.orders.OrderViews.Ticket;
import com.courthub.tenant.TenantRow;
import java.text.NumberFormat;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.Currency;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import java.util.stream.Collectors;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;

/**
 * SMS / WhatsApp order alerts. Every message is saved first, then sent in the background so a slow or failing
 * provider never holds up the kitchen. Failures retry with backoff (3 attempts). The unique key on
 * (order, event, channel) makes sure a customer never gets the same alert twice.
 */
@Service
public class Notifier {
  private static final Logger log = LoggerFactory.getLogger(Notifier.class);
  public static final List<String> CHANNELS = List.of("sms", "whatsapp");
  private static final int MAX_ATTEMPTS = 3;

  private final JdbcClient jdbc;
  private final AppProperties props;
  private final Sender sender;
  private final long retryBaseMs;

  /** Sends one message; throws on failure. */
  public interface Sender {
    String name();
    /** Whether this channel has a number to send from. */
    default boolean sends(String channel) { return true; }
    String send(String channel, String to, String body, String event, Map<String, String> templateVars);
  }

  private com.courthub.billing.Limits limits;

  @org.springframework.beans.factory.annotation.Autowired
  void setLimits(com.courthub.billing.Limits limits) {
    this.limits = limits;
  }

  public Notifier(JdbcClient jdbc, AppProperties props, Http http) {
    this.jdbc = jdbc;
    this.props = props;
    this.retryBaseMs = 30_000;
    String p = props.messaging() == null ? "none" : props.messaging().provider();
    this.sender = switch (p) {
      case "mock" -> new MockSender();
      case "twilio" -> new TwilioSender(props.messaging().twilio(), http);
      default -> null;
    };
    log.info("SMS/WhatsApp alerts: {}", sender == null ? "off" : sender.name());
  }

  public String provider() {
    return sender == null ? "none" : sender.name();
  }

  /** Channels a customer may choose: what can really be sent, then the plan and the business's settings. */
  public List<String> channelsFor(TenantRow t) {
    if (sender == null) return List.of();
    Boolean planIncludes = jdbc.sql("SELECT has_feature(?, 'notifications')").param(t.id()).query(Boolean.class).single();
    if (!Boolean.TRUE.equals(planIncludes)) return List.of();
    List<String> out = new ArrayList<>();
    if (Boolean.TRUE.equals(t.smsEnabled()) && sender.sends("sms")) out.add("sms");
    if (Boolean.TRUE.equals(t.whatsappEnabled()) && sender.sends("whatsapp")) out.add("whatsapp");
    return out;
  }

  /** Normalises to E.164 (+<country><number>). Local numbers get the business's country code. */
  public static String normalizePhone(String raw, String countryCode) {
    String p = raw == null ? "" : raw.trim().replaceAll("[\\s\\-().]", "");
    if (p.isEmpty()) return "";
    if (p.startsWith("00")) p = "+" + p.substring(2);
    if (!p.startsWith("+")) p = countryCode + p.replaceFirst("^0+", "");
    if (!p.matches("^\\+[1-9]\\d{7,14}$")) throw new ApiException(400, "Enter a valid mobile number", "INVALID_PHONE");
    return p;
  }

  /** Messages one number may get in a day, across every business: the number is typed by whoever orders, not checked. */
  static final int MAX_PER_PHONE_A_DAY = 12;

  private boolean tooMany(String phone) {
    boolean over = jdbc.sql("SELECT COUNT(*) FROM notifications WHERE to_phone = ? AND created_at > now() - interval '1 day'").param(phone)
        .query(Integer.class).single() >= MAX_PER_PHONE_A_DAY;
    if (over) log.warn("A phone number reached {} messages in a day; no more are sent to it today", MAX_PER_PHONE_A_DAY);
    return over;
  }

  /** Queues an alert for an order if the customer asked for one. */
  public boolean enqueue(String event, TenantRow t, Order o) {
    if (o.notifyChannel() == null || o.notifyChannel().equals("none") || o.customerPhone().isBlank()) return false;
    if (!channelsFor(t).contains(o.notifyChannel())) return false;
    if (tooMany(o.customerPhone())) return false;
    if (limits != null && !limits.messageAllowed(t)) return false; // the month's allowance is used up
    int changed = jdbc.sql("""
        INSERT INTO notifications (id, tenant_id, order_id, event, channel, to_phone, body, status)
        VALUES (?, ?, ?, ?, ?, ?, ?, 'queued') ON CONFLICT (order_id, event, channel) DO NOTHING""")
        .params(UUID.randomUUID(), t.id(), o.id(), event, o.notifyChannel(), o.customerPhone(), compose(event, t, o)).update();
    if (changed > 0) Thread.startVirtualThread(this::process);
    return changed > 0;
  }

  /** What a booking message needs to know. */
  public record Booking(UUID id, int number, String guestName, String phone, int party, OffsetDateTime startsAt, String notifyChannel,
                        String token, String timeZone) {}

  /** Queues a booking message (requested, confirmed, reminder, cancelled) if the guest chose SMS or WhatsApp. */
  public boolean enqueueBooking(String event, TenantRow t, Booking b) {
    if (b.notifyChannel() == null || b.notifyChannel().equals("none") || b.phone().isBlank()) return false;
    if (!channelsFor(t).contains(b.notifyChannel())) return false;
    if (tooMany(b.phone())) return false;
    if (limits != null && !limits.messageAllowed(t)) return false;
    int changed = jdbc.sql("""
        INSERT INTO notifications (id, tenant_id, reservation_id, event, channel, to_phone, body, status)
        VALUES (?, ?, ?, ?, ?, ?, ?, 'queued') ON CONFLICT (reservation_id, event, channel) WHERE reservation_id IS NOT NULL DO NOTHING""")
        .params(UUID.randomUUID(), t.id(), b.id(), event, b.notifyChannel(), b.phone(), composeBooking(event, t, b)).update();
    if (changed > 0) Thread.startVirtualThread(this::process);
    return changed > 0;
  }

  String composeBooking(String event, TenantRow t, Booking b) {
    java.time.ZonedDateTime at = b.startsAt().atZoneSameInstant(java.time.ZoneId.of(b.timeZone()));
    String when = at.format(java.time.format.DateTimeFormatter.ofPattern("EEE d MMM, h:mm a", Locale.ENGLISH));
    String time = at.format(java.time.format.DateTimeFormatter.ofPattern("h:mm a", Locale.ENGLISH));
    String who = "table for " + b.party();
    String link = props.publicUrl().replaceAll("/$", "") + "/r/" + b.token();
    return switch (event) {
      case "booking_requested" -> t.name() + ": we got your request for a " + who + " on " + when + " (booking R" + b.number()
          + "). We'll confirm it shortly. " + link;
      case "booking_confirmed" -> t.name() + ": your " + who + " is booked for " + when + " (booking R" + b.number()
          + "). To change or cancel: " + link;
      case "booking_reminder" -> t.name() + ": see you at " + time + ", " + who + " (booking R" + b.number() + "). Can't make it? " + link;
      default -> t.name() + ": your booking R" + b.number() + " for " + when + " is cancelled.";
    };
  }

  static String compose(String event, TenantRow t, Order o) {
    String stalls = o.tickets().stream().map(Ticket::stallName).collect(Collectors.joining(", "));
    if (event.equals("placed")) {
      NumberFormat f = NumberFormat.getCurrencyInstance(Locale.forLanguageTag("en-IN"));
      f.setCurrency(Currency.getInstance(t.currency()));
      return t.name() + ": we got your order #" + o.number() + " (" + f.format(o.totalCents() / 100.0) + "). We'll message you when it's ready.";
    }
    return t.name() + ": your order #" + o.number() + " is ready! Please collect it from " + (o.tickets().size() > 1 ? "these stalls: " : "") + stalls + ".";
  }

  record Due(UUID id, UUID orderId, String channel, String toPhone, String body, String event, Integer attempts, String tenantName, Integer number) {}

  /** Sends everything that is due. Runs every 15 seconds, and straight after a message is queued. */
  @Scheduled(fixedDelay = 15_000, initialDelay = 5_000)
  public synchronized void process() {
    List<Due> due = jdbc.sql("""
        SELECT n.id, n.order_id, n.channel, n.to_phone, n.body, n.event, n.attempts, t.name AS tenant_name, COALESCE(o.number, r.number) AS number
        FROM notifications n JOIN tenants t ON t.id = n.tenant_id LEFT JOIN orders o ON o.id = n.order_id
        LEFT JOIN reservations r ON r.id = n.reservation_id
        WHERE n.status = 'queued' AND n.next_attempt_at <= now() ORDER BY n.created_at LIMIT 50""").query(Due.class).list();
    for (Due n : due) {
      int attempts = n.attempts() + 1;
      if (sender == null) {
        jdbc.sql("UPDATE notifications SET status = 'failed', attempts = ?, error = 'SMS/WhatsApp provider is not set up (NOTIFY_PROVIDER)' WHERE id = ?")
            .params(attempts, n.id()).update();
        continue;
      }
      try {
        String stalls = n.orderId() == null ? "" : String.join(", ", jdbc.sql("SELECT s.name FROM order_tickets tk JOIN stalls s ON s.id = tk.stall_id WHERE tk.order_id = ? ORDER BY s.name")
            .param(n.orderId()).query(String.class).list());
        String ref = sender.send(n.channel(), n.toPhone(), n.body(), n.event(), Map.of("1", n.tenantName(), "2", String.valueOf(n.number()), "3", stalls));
        jdbc.sql("UPDATE notifications SET status = 'sent', attempts = ?, provider_ref = ?, error = '', sent_at = now() WHERE id = ?")
            .params(attempts, ref == null ? "" : ref, n.id()).update();
      } catch (RuntimeException e) {
        boolean failed = attempts >= MAX_ATTEMPTS;
        String msg = String.valueOf(e.getMessage());
        jdbc.sql("UPDATE notifications SET status = ?, attempts = ?, error = ?, next_attempt_at = ? WHERE id = ?")
            .params(failed ? "failed" : "queued", attempts, msg.substring(0, Math.min(300, msg.length())),
                OffsetDateTime.now().plusNanos(retryBaseMs * 1_000_000L * (1L << (attempts - 1))), n.id()).update();
        log.warn("{} alert #{} {}: {}", n.channel(), n.number(), failed ? "failed" : "will retry", msg);
      }
    }
  }

  /** Re-queues a failed message and tries it straight away (admin "Retry" button). */
  public void retry(UUID id) {
    jdbc.sql("UPDATE notifications SET status = 'queued', attempts = 0, error = '', next_attempt_at = now() WHERE id = ?").param(id).update();
    process();
  }

  // ---------------------------------------------------------------- providers

  /** Development: writes messages to the server log; nothing leaves the machine. */
  static final class MockSender implements Sender {
    public String name() { return "mock"; }

    public String send(String channel, String to, String body, String event, Map<String, String> vars) {
      log.info("[messaging:mock] {} to {}: {}", channel.toUpperCase(Locale.ROOT), to, body);
      return "mock_" + UUID.randomUUID().toString().substring(0, 12);
    }
  }

  /**
   * Twilio SMS and WhatsApp. For WhatsApp outside a 24-hour conversation, Meta requires an approved template:
   * set TWILIO_WHATSAPP_READY_CONTENT_SID (variables 1 = business, 2 = order number, 3 = stalls).
   */
  static final class TwilioSender implements Sender {
    private final AppProperties.Twilio cfg;
    private final Http http;

    TwilioSender(AppProperties.Twilio cfg, Http http) {
      if (cfg == null || cfg.accountSid().isBlank() || cfg.authToken().isBlank()) throw new IllegalStateException("Twilio needs TWILIO_ACCOUNT_SID and TWILIO_AUTH_TOKEN");
      this.cfg = cfg;
      this.http = http;
    }

    public String name() { return "twilio"; }

    public boolean sends(String channel) {
      String from = channel.equals("whatsapp") ? cfg.whatsappFrom() : cfg.smsFrom();
      return from != null && !from.isBlank();
    }

    public String send(String channel, String to, String body, String event, Map<String, String> vars) {
      Map<String, String> f = new java.util.LinkedHashMap<>();
      if (channel.equals("whatsapp")) {
        if (cfg.whatsappFrom().isBlank()) throw new IllegalStateException("WhatsApp is not configured (TWILIO_WHATSAPP_FROM)");
        f.put("From", "whatsapp:" + cfg.whatsappFrom());
        f.put("To", "whatsapp:" + to);
        if (event.equals("ready") && !cfg.whatsappReadyContentSid().isBlank()) {
          f.put("ContentSid", cfg.whatsappReadyContentSid());
          f.put("ContentVariables", "{\"1\":" + quote(vars.get("1")) + ",\"2\":" + quote(vars.get("2")) + ",\"3\":" + quote(vars.get("3")) + "}");
        } else {
          f.put("Body", body);
        }
      } else {
        if (cfg.smsFrom().isBlank()) throw new IllegalStateException("SMS is not configured (TWILIO_SMS_FROM)");
        f.put("From", cfg.smsFrom());
        f.put("To", to);
        f.put("Body", body);
      }
      Http.Response r = http.form("https://api.twilio.com/2010-04-01/Accounts/" + cfg.accountSid() + "/Messages.json",
          Http.basic(cfg.accountSid(), cfg.authToken()), f);
      if (!r.ok()) throw new IllegalStateException("Twilio " + r.status() + ": " + r.body().path("message").asText("request failed"));
      return r.body().path("sid").asText("");
    }

    private static String quote(String s) {
      return "\"" + String.valueOf(s).replace("\\", "\\\\").replace("\"", "\\\"") + "\"";
    }
  }
}
