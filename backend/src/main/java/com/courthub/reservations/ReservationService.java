package com.courthub.reservations;

import com.courthub.common.ApiException;
import com.courthub.common.Check;
import com.courthub.notify.Notifier;
import com.courthub.orders.OrderService;
import com.courthub.tables.TableService;
import com.courthub.tenant.TenantRow;
import com.courthub.tenant.TenantService;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.time.DateTimeException;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.LocalTime;
import java.time.OffsetDateTime;
import java.time.ZoneId;
import java.time.format.DateTimeParseException;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Table reservations. A booking holds a table from its start for its length (the business's usual seating time);
 * two active bookings never overlap on one table. Online bookings get the smallest free table that fits the party.
 * Guests who chose SMS or WhatsApp get a message when they book, when the business confirms or cancels, and a
 * reminder before the time.
 */
@Service
public class ReservationService {
  static final List<String> ACTIVE = List.of("requested", "booked");
  private static final TypeReference<Map<String, List<String>>> HOURS = new TypeReference<>() {};

  private final JdbcClient jdbc;
  private final TableService tables;
  private final Notifier notifier;
  private final TenantService tenants;
  private final ObjectMapper json;

  public ReservationService(JdbcClient jdbc, TableService tables, Notifier notifier, TenantService tenants, ObjectMapper json) {
    this.jdbc = jdbc;
    this.tables = tables;
    this.notifier = notifier;
    this.tenants = tenants;
    this.json = json;
  }

  public record Row(UUID id, UUID tenantId, Integer number, String guestName, String phone, Integer party, OffsetDateTime startsAt,
                    Integer minutes, UUID tableId, String notes, String status, String source, String notifyChannel, String token,
                    UUID orderId, UUID createdBy, OffsetDateTime remindedAt, OffsetDateTime createdAt) {
    OffsetDateTime endsAt() { return startsAt.plusMinutes(minutes); }
  }

  public record Settings(boolean bookingOnline, boolean bookingConfirm, String bookingHours, int bookingSlotMinutes, int bookingMinutes,
                         int bookingMaxParty, int bookingDaysAhead, int bookingNoticeMinutes, int bookingReminderMinutes, String timeZone) {
    ZoneId zone() { return ZoneId.of(timeZone); }
  }

  public Settings settings(UUID tenantId) {
    return jdbc.sql("""
        SELECT booking_online, booking_confirm, booking_hours::text AS booking_hours, booking_slot_minutes, booking_minutes, booking_max_party,
               booking_days_ahead, booking_notice_minutes, booking_reminder_minutes, time_zone FROM tenants WHERE id = ?""")
        .param(tenantId).query(Settings.class).single();
  }

  public Map<String, List<String>> hours(Settings s) {
    try {
      return json.readValue(s.bookingHours(), HOURS);
    } catch (Exception e) {
      return Map.of();
    }
  }

  // ---------------------------------------------------------------- reading

  public Row row(UUID tenantId, String id) {
    UUID rid = OrderService.parseUuid(id);
    Row r = rid == null ? null : jdbc.sql("SELECT * FROM reservations WHERE id = ? AND tenant_id = ?").params(rid, tenantId)
        .query(Row.class).optional().orElse(null);
    if (r == null) throw ApiException.notFound("Booking");
    return r;
  }

  public Row byToken(String token) {
    if (token == null || !token.matches("^[0-9a-f]{24}$")) throw ApiException.notFound("Booking");
    return jdbc.sql("SELECT * FROM reservations WHERE token = ?").param(token).query(Row.class).optional()
        .orElseThrow(() -> ApiException.notFound("Booking"));
  }

  /** A booking as staff see it. */
  public Map<String, Object> out(Row r) {
    Map<String, Object> m = new LinkedHashMap<>();
    m.put("id", r.id());
    m.put("number", r.number());
    m.put("guestName", r.guestName());
    m.put("phone", r.phone());
    m.put("party", r.party());
    m.put("startsAt", r.startsAt());
    m.put("endsAt", r.endsAt());
    m.put("minutes", r.minutes());
    m.put("tableId", r.tableId());
    m.put("tableLabel", r.tableId() == null ? null
        : jdbc.sql("SELECT label FROM dining_tables WHERE id = ?").param(r.tableId()).query(String.class).optional().orElse(null));
    m.put("notes", r.notes());
    m.put("status", r.status());
    m.put("source", r.source());
    m.put("notifyChannel", r.notifyChannel());
    m.put("orderId", r.orderId());
    m.put("late", ACTIVE.contains(r.status()) && OffsetDateTime.now().isAfter(r.startsAt().plusMinutes(15)));
    m.put("createdAt", r.createdAt());
    return m;
  }

  /** Every booking starting on a local day of the business. */
  public List<Row> day(UUID tenantId, LocalDate day, ZoneId zone) {
    return jdbc.sql("SELECT * FROM reservations WHERE tenant_id = ? AND starts_at >= ? AND starts_at < ? ORDER BY starts_at, number")
        .params(tenantId, day.atStartOfDay(zone).toOffsetDateTime(), day.plusDays(1).atStartOfDay(zone).toOffsetDateTime())
        .query(Row.class).list();
  }

  // ---------------------------------------------------------------- checks

  /** "2026-12-16T19:30" in the business's time zone. */
  static OffsetDateTime localTime(Object raw, ZoneId zone) {
    String s = Check.str(raw, "Date and time", 25);
    try {
      return LocalDateTime.parse(s).atZone(zone).toOffsetDateTime();
    } catch (DateTimeParseException e) {
      throw ApiException.bad("Date and time must look like 2026-12-16T19:30");
    }
  }

  /** Throws if another active booking holds this table at any moment of [start, start + minutes). */
  void checkFree(UUID tableId, OffsetDateTime start, int minutes, UUID except) {
    jdbc.sql("SELECT id FROM dining_tables WHERE id = ? FOR UPDATE").param(tableId).query().listOfRows();
    record Clash(Integer number, String guestName, OffsetDateTime startsAt, String label) {}
    Clash c = jdbc.sql("""
        SELECT r.number, r.guest_name, r.starts_at, dt.label FROM reservations r JOIN dining_tables dt ON dt.id = r.table_id
        WHERE r.table_id = ? AND r.status IN ('requested','booked') AND r.id IS DISTINCT FROM ?
          AND r.starts_at < ? AND r.starts_at + make_interval(mins => r.minutes) > ? LIMIT 1""")
        .params(tableId, except, start.plusMinutes(minutes), start).query(Clash.class).optional().orElse(null);
    if (c != null) {
      throw ApiException.conflict(c.label() + " is booked then for " + c.guestName() + " (booking R" + c.number() + ")", "TABLE_BOOKED");
    }
  }

  private UUID tableId(UUID tenantId, Object raw) {
    if (raw == null || "".equals(raw)) return null;
    return tables.table(tenantId, String.valueOf(raw)).id();
  }

  private String phone(TenantRow t, Object raw, boolean required) {
    String p = Check.str(raw == null ? "" : raw, "Phone", 24, true);
    if (p.isBlank()) {
      if (required) throw ApiException.bad("Enter a mobile number");
      return "";
    }
    return Notifier.normalizePhone(p, t.phoneCountryCode());
  }

  private String channel(TenantRow t, Object raw, String phone) {
    String c = raw == null ? "none" : String.valueOf(raw);
    if ("none".equals(c)) return c;
    if (!notifier.channelsFor(t).contains(c)) throw ApiException.bad("That kind of message is not available here");
    if (phone.isBlank()) throw ApiException.bad("Enter a mobile number to get messages");
    return c;
  }

  private int nextNumber(UUID tenantId) {
    jdbc.sql("SELECT id FROM tenants WHERE id = ? FOR UPDATE").param(tenantId).query().singleRow();
    return jdbc.sql("SELECT COALESCE(MAX(number), 0) + 1 FROM reservations WHERE tenant_id = ?").param(tenantId).query(Integer.class).single();
  }

  // ---------------------------------------------------------------- staff

  @Transactional
  public Row create(TenantRow t, Map<String, Object> b, UUID staffId) {
    Settings s = settings(t.id());
    String name = Check.str(b.get("guestName"), "Guest name", 60).trim();
    if (name.isBlank()) throw ApiException.bad("Enter the guest's name");
    int party = Check.integer(b.get("party"), "Party size", 1, 50);
    OffsetDateTime start = localTime(b.get("startsAt"), s.zone());
    if (start.isBefore(OffsetDateTime.now().minusHours(12))) throw ApiException.bad("That time is in the past");
    int minutes = b.get("minutes") == null ? s.bookingMinutes() : Check.integer(b.get("minutes"), "Length", 15, 720);
    String phone = phone(t, b.get("phone"), false);
    String channel = channel(t, b.get("notifyChannel"), phone);
    UUID table = tableId(t.id(), b.get("tableId"));
    if (table != null) checkFree(table, start, minutes, null);
    UUID id = UUID.randomUUID();
    jdbc.sql("""
        INSERT INTO reservations (id, tenant_id, number, guest_name, phone, party, starts_at, minutes, table_id, notes, status, source,
                                  notify_channel, token, created_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'booked', 'staff', ?, ?, ?)""")
        .params(id, t.id(), nextNumber(t.id()), name, phone, party, start, minutes, table,
            Check.str(b.getOrDefault("notes", ""), "Notes", 200, true).trim(), channel, TableService.newQrToken(), staffId).update();
    Row r = row(t.id(), id.toString());
    message("booking_confirmed", t, r);
    return r;
  }

  /** Change the details of an active booking, or move it on: confirm, cancel, no-show (or undo those). */
  @Transactional
  public Row change(TenantRow t, Row r, Map<String, Object> b) {
    String status = b.containsKey("status") ? Check.oneOf(b.get("status"), "Status", List.of("booked", "cancelled", "no_show")) : null;
    boolean details = b.keySet().stream().anyMatch(k -> List.of("guestName", "phone", "party", "startsAt", "minutes", "tableId", "notes", "notifyChannel").contains(k));
    if (details && !ACTIVE.contains(r.status()) && !"booked".equals(status)) {
      throw ApiException.conflict("Only upcoming bookings can be changed", "NOT_ACTIVE");
    }
    if ("seated".equals(r.status())) throw ApiException.conflict("These guests are already seated", "NOT_ACTIVE");
    Settings s = settings(t.id());
    String name = b.containsKey("guestName") ? Check.str(b.get("guestName"), "Guest name", 60).trim() : r.guestName();
    if (name.isBlank()) throw ApiException.bad("Enter the guest's name");
    String phone = b.containsKey("phone") ? phone(t, b.get("phone"), false) : r.phone();
    String channel = b.containsKey("notifyChannel") || b.containsKey("phone") ? channel(t, b.getOrDefault("notifyChannel", r.notifyChannel()), phone) : r.notifyChannel();
    int party = b.containsKey("party") ? Check.integer(b.get("party"), "Party size", 1, 50) : r.party();
    OffsetDateTime start = b.containsKey("startsAt") ? localTime(b.get("startsAt"), s.zone()) : r.startsAt();
    int minutes = b.containsKey("minutes") ? Check.integer(b.get("minutes"), "Length", 15, 720) : r.minutes();
    UUID table = b.containsKey("tableId") ? tableId(t.id(), b.get("tableId")) : r.tableId();
    String notes = b.containsKey("notes") ? Check.str(b.get("notes"), "Notes", 200, true).trim() : r.notes();
    String next = status == null ? r.status() : status;
    if (status != null && !status.equals(r.status())) {
      boolean ok = switch (status) {
        case "booked" -> List.of("requested", "cancelled", "no_show").contains(r.status());
        case "cancelled", "no_show" -> ACTIVE.contains(r.status());
        default -> false;
      };
      if (!ok) throw ApiException.conflict("A " + r.status().replace('_', '-') + " booking cannot be marked " + status.replace('_', '-'), "BAD_TRANSITION");
    }
    if (table != null && ACTIVE.contains(next)) checkFree(table, start, minutes, r.id());
    jdbc.sql("""
        UPDATE reservations SET guest_name = ?, phone = ?, notify_channel = ?, party = ?, starts_at = ?, minutes = ?, table_id = ?, notes = ?,
                                status = ?, updated_at = now(), reminded_at = CASE WHEN starts_at = ? THEN reminded_at END
        WHERE id = ?""")
        .params(name, phone, channel, party, start, minutes, table, notes, next, start, r.id()).update();
    Row after = row(t.id(), r.id().toString());
    if (status != null && !status.equals(r.status())) {
      if ("booked".equals(status)) message("booking_confirmed", t, after);
      if ("cancelled".equals(status)) message("booking_cancelled", t, after);
    }
    return after;
  }

  /** The guests have arrived: open their table (the booked one, or one chosen now) with the party size. */
  @Transactional
  public Map<String, Object> seat(TenantRow t, Row r, Object rawTable, UUID staffId) {
    if (!ACTIVE.contains(r.status())) throw ApiException.conflict("This booking is " + r.status().replace('_', '-'), "NOT_ACTIVE");
    UUID tableId = rawTable == null || "".equals(rawTable) ? r.tableId() : tableId(t.id(), rawTable);
    if (tableId == null) throw ApiException.bad("Choose a table for these guests");
    TableService.TableRow table = tables.table(t.id(), tableId.toString());
    UUID orderId = tables.seat(t, table, r.party(), staffId);
    jdbc.sql("UPDATE orders SET customer_name = ? WHERE id = ?").params("Table " + table.label() + " · " + r.guestName(), orderId).update();
    jdbc.sql("UPDATE reservations SET status = 'seated', table_id = ?, order_id = ?, updated_at = now() WHERE id = ?")
        .params(tableId, orderId, r.id()).update();
    return Map.of("reservation", out(row(t.id(), r.id().toString())), "orderId", orderId, "tableId", tableId);
  }

  // ---------------------------------------------------------------- online booking

  /** Times a party can book on a day: inside opening hours, after the notice period, with a table free for the whole seating. */
  public List<Map<String, Object>> slots(TenantRow t, Settings s, LocalDate day, int party) {
    ZoneId zone = s.zone();
    LocalDate today = LocalDate.now(zone);
    List<Map<String, Object>> out = new ArrayList<>();
    if (day.isBefore(today) || day.isAfter(today.plusDays(s.bookingDaysAhead()))) return out;
    List<String> ranges = hours(s).getOrDefault(String.valueOf(day.getDayOfWeek().getValue()), List.of());
    record T(UUID id, Integer seats, Integer sort, String label) {}
    List<T> fit = jdbc.sql("SELECT id, seats, sort, label FROM dining_tables WHERE tenant_id = ? AND NOT archived AND seats >= ? ORDER BY seats, sort, label")
        .params(t.id(), party).query(T.class).list();
    record Busy(UUID tableId, OffsetDateTime startsAt, Integer minutes) {}
    List<Busy> busy = jdbc.sql("""
        SELECT table_id, starts_at, minutes FROM reservations WHERE tenant_id = ? AND table_id IS NOT NULL AND status IN ('requested','booked')
          AND starts_at < ? AND starts_at + make_interval(mins => minutes) > ?""")
        .params(t.id(), day.plusDays(1).atStartOfDay(zone).plusMinutes(s.bookingMinutes()).toOffsetDateTime(),
            day.atStartOfDay(zone).minusMinutes(720).toOffsetDateTime()).query(Busy.class).list();
    List<UUID> occupiedNow = jdbc.sql("SELECT table_id FROM orders WHERE tenant_id = ? AND source = 'table' AND payment_status = 'pending'")
        .param(t.id()).query(UUID.class).list();
    OffsetDateTime earliest = OffsetDateTime.now().plusMinutes(s.bookingNoticeMinutes());
    for (String range : ranges) {
      LocalTime[] r = parseRange(range);
      int open = r[0].toSecondOfDay() / 60, close = r[1].toSecondOfDay() / 60;
      // A seating must finish by closing time.
      for (int m = open; m + s.bookingMinutes() <= close; m += s.bookingSlotMinutes()) {
        LocalTime at = LocalTime.ofSecondOfDay(m * 60L);
        OffsetDateTime start = day.atTime(at).atZone(zone).toOffsetDateTime();
        if (start.isBefore(earliest)) continue;
        OffsetDateTime end = start.plusMinutes(s.bookingMinutes());
        boolean soon = start.isBefore(OffsetDateTime.now().plusMinutes(s.bookingMinutes()));
        boolean free = fit.stream().anyMatch(tb -> (!soon || !occupiedNow.contains(tb.id())) && busy.stream().noneMatch(x -> x.tableId().equals(tb.id())
            && x.startsAt().isBefore(end) && x.startsAt().plusMinutes(x.minutes()).isAfter(start)));
        out.add(Map.of("time", at.toString(), "available", free));
      }
    }
    return out;
  }

  static LocalTime[] parseRange(String range) {
    String[] p = String.valueOf(range).split("-");
    if (p.length != 2) throw ApiException.bad("Opening hours must look like 12:00-15:00");
    try {
      LocalTime a = LocalTime.parse(p[0].trim()), b = LocalTime.parse(p[1].trim());
      if (!b.isAfter(a)) throw ApiException.bad("Opening hours must end after they start (" + range + ")");
      return new LocalTime[] {a, b};
    } catch (DateTimeParseException e) {
      throw ApiException.bad("Opening hours must look like 12:00-15:00");
    }
  }

  /** A guest books on the website: the smallest free table that fits is held for them. */
  @Transactional
  public Row book(TenantRow t, Map<String, Object> b) {
    Settings s = settings(t.id());
    int party = Check.integer(b.get("party"), "Party size", 1, s.bookingMaxParty());
    LocalDate day;
    LocalTime at;
    try {
      day = LocalDate.parse(Check.str(b.get("date"), "Date", 10));
      at = LocalTime.parse(Check.str(b.get("time"), "Time", 5));
    } catch (DateTimeParseException e) {
      throw ApiException.bad("Choose a date and a time");
    }
    String name = Check.str(b.get("guestName"), "Name", 60).trim();
    if (name.isBlank()) throw ApiException.bad("Enter your name");
    String phone = phone(t, b.get("phone"), true);
    String channel = channel(t, b.get("notifyChannel"), phone);
    String notes = Check.str(b.getOrDefault("notes", ""), "Notes", 200, true).trim();
    nextNumber(t.id()); // locks the business: bookings are handed out one at a time
    int active = jdbc.sql("SELECT COUNT(*) FROM reservations WHERE tenant_id = ? AND phone = ? AND status IN ('requested','booked') AND starts_at > now()")
        .params(t.id(), phone).query(Integer.class).single();
    if (active >= 3) throw ApiException.conflict("This number already has 3 upcoming bookings. Please call us to book more.", "TOO_MANY_BOOKINGS");
    boolean offered = slots(t, s, day, party).stream().anyMatch(x -> x.get("time").equals(at.toString()) && Boolean.TRUE.equals(x.get("available")));
    if (!offered) throw ApiException.conflict("That time was just taken. Please choose another.", "SLOT_TAKEN");
    OffsetDateTime start = day.atTime(at).atZone(s.zone()).toOffsetDateTime();
    UUID table = pickTable(t.id(), party, start, s.bookingMinutes());
    if (table == null) throw ApiException.conflict("That time was just taken. Please choose another.", "SLOT_TAKEN");
    UUID id = UUID.randomUUID();
    String status = s.bookingConfirm() ? "requested" : "booked";
    jdbc.sql("""
        INSERT INTO reservations (id, tenant_id, number, guest_name, phone, party, starts_at, minutes, table_id, notes, status, source,
                                  notify_channel, token)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'online', ?, ?)""")
        .params(id, t.id(), nextNumber(t.id()), name, phone, party, start, s.bookingMinutes(), table, notes, status, channel,
            TableService.newQrToken()).update();
    Row r = row(t.id(), id.toString());
    message(s.bookingConfirm() ? "booking_requested" : "booking_confirmed", t, r);
    return r;
  }

  private UUID pickTable(UUID tenantId, int party, OffsetDateTime start, int minutes) {
    boolean soon = start.isBefore(OffsetDateTime.now().plusMinutes(minutes));
    for (UUID id : jdbc.sql("SELECT id FROM dining_tables WHERE tenant_id = ? AND NOT archived AND seats >= ? ORDER BY seats, sort, label")
        .params(tenantId, party).query(UUID.class).list()) {
      if (soon && tables.openSeating(id) != null) continue;
      try {
        checkFree(id, start, minutes, null);
        return id;
      } catch (ApiException busy) {
        // try the next table
      }
    }
    return null;
  }

  /** The guest cancels from the link in their message. */
  @Transactional
  public Row cancelByGuest(Row r) {
    if (!ACTIVE.contains(r.status())) throw ApiException.conflict("This booking is already " + r.status().replace('_', '-'), "NOT_ACTIVE");
    if (r.startsAt().isBefore(OffsetDateTime.now())) throw ApiException.conflict("This booking has started. Please call us.", "STARTED");
    jdbc.sql("UPDATE reservations SET status = 'cancelled', updated_at = now() WHERE id = ?").param(r.id()).update();
    Row after = row(r.tenantId(), r.id().toString());
    message("booking_cancelled", tenants.byId(r.tenantId()).orElseThrow(), after);
    return after;
  }

  // ---------------------------------------------------------------- messages

  private void message(String event, TenantRow t, Row r) {
    notifier.enqueueBooking(event, t, new Notifier.Booking(r.id(), r.number(), r.guestName(), r.phone(), r.party(), r.startsAt(),
        r.notifyChannel(), r.token(), settings(t.id()).timeZone()));
  }

  /** Reminders before the time, for bookings made before the reminder window opened. Runs every minute. */
  @Scheduled(fixedDelay = 60_000, initialDelay = 40_000)
  public void remind() {
    List<Row> due = jdbc.sql("""
        SELECT r.* FROM reservations r JOIN tenants t ON t.id = r.tenant_id
        WHERE r.status = 'booked' AND r.reminded_at IS NULL AND r.notify_channel <> 'none' AND t.booking_reminder_minutes > 0
          AND r.starts_at > now() AND r.starts_at <= now() + make_interval(mins => t.booking_reminder_minutes)
          AND r.created_at < r.starts_at - make_interval(mins => t.booking_reminder_minutes)""").query(Row.class).list();
    for (Row r : due) {
      int claimed = jdbc.sql("UPDATE reservations SET reminded_at = now() WHERE id = ? AND reminded_at IS NULL").param(r.id()).update();
      if (claimed > 0) tenants.byId(r.tenantId()).ifPresent(t -> message("booking_reminder", t, r));
    }
  }

  // ---------------------------------------------------------------- settings

  public void saveSettings(UUID tenantId, Map<String, Object> b) {
    if (b.containsKey("bookingOnline")) set(tenantId, "booking_online", Check.bool(b.get("bookingOnline"), "Online booking"));
    if (b.containsKey("bookingConfirm")) set(tenantId, "booking_confirm", Check.bool(b.get("bookingConfirm"), "Confirm bookings"));
    if (b.containsKey("bookingSlotMinutes")) {
      int v = Check.integer(b.get("bookingSlotMinutes"), "Time steps", 15, 60);
      if (!List.of(15, 30, 60).contains(v)) throw ApiException.bad("Time steps must be 15, 30 or 60 minutes");
      set(tenantId, "booking_slot_minutes", v);
    }
    if (b.containsKey("bookingMinutes")) set(tenantId, "booking_minutes", Check.integer(b.get("bookingMinutes"), "Table time", 30, 360));
    if (b.containsKey("bookingMaxParty")) set(tenantId, "booking_max_party", Check.integer(b.get("bookingMaxParty"), "Largest party", 1, 50));
    if (b.containsKey("bookingDaysAhead")) set(tenantId, "booking_days_ahead", Check.integer(b.get("bookingDaysAhead"), "Days ahead", 1, 180));
    if (b.containsKey("bookingNoticeMinutes")) set(tenantId, "booking_notice_minutes", Check.integer(b.get("bookingNoticeMinutes"), "Notice", 0, 2880));
    if (b.containsKey("bookingReminderMinutes")) set(tenantId, "booking_reminder_minutes", Check.integer(b.get("bookingReminderMinutes"), "Reminder", 0, 2880));
    if (b.containsKey("timeZone")) {
      String z = Check.str(b.get("timeZone"), "Time zone", 60);
      try {
        ZoneId.of(z);
      } catch (DateTimeException e) {
        throw ApiException.bad("Unknown time zone");
      }
      set(tenantId, "time_zone", z);
    }
    if (b.containsKey("bookingHours")) {
      if (!(b.get("bookingHours") instanceof Map<?, ?> raw)) throw ApiException.bad("Opening hours are missing");
      Map<String, List<String>> clean = new LinkedHashMap<>();
      for (int d = 1; d <= 7; d++) {
        Object v = raw.get(String.valueOf(d));
        List<String> list = new ArrayList<>();
        if (v instanceof List<?> l) {
          if (l.size() > 4) throw ApiException.bad("At most 4 opening periods a day");
          for (Object o : l) {
            String range = String.valueOf(o).trim();
            parseRange(range);
            list.add(range);
          }
        }
        clean.put(String.valueOf(d), list);
      }
      try {
        jdbc.sql("UPDATE tenants SET booking_hours = ?::jsonb WHERE id = ?").params(json.writeValueAsString(clean), tenantId).update();
      } catch (com.fasterxml.jackson.core.JsonProcessingException e) {
        throw new IllegalStateException(e);
      }
    }
  }

  private void set(UUID tenantId, String column, Object value) {
    jdbc.sql("UPDATE tenants SET " + column + " = ? WHERE id = ?").params(value, tenantId).update(); // column names are fixed above
  }
}
