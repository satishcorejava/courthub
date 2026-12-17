package com.courthub.it;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.fasterxml.jackson.databind.JsonNode;
import java.time.LocalDate;
import java.time.LocalTime;
import java.time.ZoneId;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

/** Table reservations: staff bookings with clash checks, seating arrivals, online booking, guest links and messages. */
class ReservationsApiTest extends ApiTestBase {
  private static final ZoneId IST = ZoneId.of("Asia/Kolkata");

  private static String tableId(Api owner, String label) {
    for (JsonNode t : owner.get("/tables/setup").body().path("tables")) if (t.path("label").asText().equals(label)) return t.path("id").asText();
    throw new AssertionError("no table " + label);
  }

  private int messages(String reservationId, String event) {
    return jdbc.sql("SELECT COUNT(*) FROM notifications WHERE reservation_id = ?::uuid AND event = ?").params(reservationId, event)
        .query(Integer.class).single();
  }

  @Test
  void staffBookTablesWithoutClashesAndSeatArrivals() {
    Api owner = login("owner@sindus.test", "demo1234");
    assertEquals(201, owner.post("/tables/setup", Map.of("area", "Booking Hall", "prefix", "BK", "from", 1, "to", 2, "seats", 4)).status());
    String bk1 = tableId(owner, "BK1"), bk2 = tableId(owner, "BK2");
    String tomorrow = LocalDate.now(IST).plusDays(1).toString();

    var made = owner.post("/reservations", Map.of("guestName", "Ravi", "phone", "98765 43210", "party", 4, "startsAt", tomorrow + "T19:00",
        "tableId", bk1, "notes", "Birthday", "notifyChannel", "sms"));
    assertEquals(201, made.status(), made.body().toString());
    JsonNode r = made.body().path("reservation");
    assertEquals("booked", r.path("status").asText());
    assertEquals("BK1", r.path("tableLabel").asText());
    assertEquals(90, r.path("minutes").asInt(), "the business's usual table time");
    String id = r.path("id").asText();
    assertEquals(1, messages(id, "booking_confirmed"), "the guest gets a confirmation");

    // BK1 is held 19:00–20:30: an overlapping booking is refused, one right after is fine.
    var clash = owner.post("/reservations", Map.of("guestName", "Asha", "party", 2, "startsAt", tomorrow + "T20:00", "tableId", bk1));
    assertEquals(409, clash.status());
    assertEquals("TABLE_BOOKED", clash.body().path("code").asText());
    assertEquals(201, owner.post("/reservations", Map.of("guestName", "Asha", "party", 2, "startsAt", tomorrow + "T20:30", "tableId", bk1)).status());
    assertEquals(201, owner.post("/reservations", Map.of("guestName", "Kiran", "party", 2, "startsAt", tomorrow + "T20:00")).status(), "no table yet is fine");

    JsonNode day = owner.get("/reservations?date=" + tomorrow).body();
    assertEquals(3, day.path("reservations").size());
    assertEquals("Ravi", day.path("reservations").get(0).path("guestName").asText(), "sorted by time");

    // Changing: moving Ravi onto the taken slot is refused; no-show and back again; cancel tells the guest.
    assertEquals(409, owner.patch("/reservations/" + id, Map.of("startsAt", tomorrow + "T20:15")).status());
    assertEquals("no_show", owner.patch("/reservations/" + id, Map.of("status", "no_show")).body().path("reservation").path("status").asText());
    assertEquals("booked", owner.patch("/reservations/" + id, Map.of("status", "booked")).body().path("reservation").path("status").asText());
    assertEquals("cancelled", owner.patch("/reservations/" + id, Map.of("status", "cancelled")).body().path("reservation").path("status").asText());
    assertEquals(1, messages(id, "booking_cancelled"));
    assertEquals(201, owner.post("/reservations", Map.of("guestName", "Meena", "party", 3, "startsAt", tomorrow + "T19:00", "tableId", bk1)).status(),
        "a cancelled booking frees its table");

    // Guests due soon show on the floor at their table; arriving seats them and opens the bill.
    String soon = java.time.LocalDateTime.now(IST).plusMinutes(30).withSecond(0).withNano(0).toString();
    String due = owner.post("/reservations", Map.of("guestName", "Farah", "party", 3, "startsAt", soon, "tableId", bk2))
        .body().path("reservation").path("id").asText();
    JsonNode floor = owner.get("/tables/floor").body();
    boolean onFloor = false;
    for (JsonNode t : floor.path("tables")) {
      if (t.path("label").asText().equals("BK2")) onFloor = t.path("booking").path("guestName").asText().equals("Farah");
    }
    assertTrue(onFloor, "the table shows its next booking");
    assertTrue(floor.path("arrivals").size() >= 1);
    var seated = owner.post("/reservations/" + due + "/seat", Map.of());
    assertEquals(200, seated.status(), seated.body().toString());
    assertEquals("seated", seated.body().path("reservation").path("status").asText());
    for (JsonNode t : owner.get("/tables/floor").body().path("tables")) {
      if (t.path("label").asText().equals("BK2")) {
        assertEquals("seated", t.path("status").asText());
        assertEquals(3, t.path("guests").asInt());
      }
    }
    assertEquals(409, owner.post("/reservations/" + due + "/seat", Map.of()).status(), "already seated");

    // Another booking for the now-occupied table cannot be seated there; seating it elsewhere works.
    String later = owner.post("/reservations", Map.of("guestName", "Leela", "party", 2, "startsAt", soon, "tableId", bk1))
        .body().path("reservation").path("id").asText();
    assertEquals(409, owner.post("/reservations/" + later + "/seat", Map.of("tableId", bk2)).status(), "BK2 has an open bill");
    assertEquals(400, owner.post("/reservations", Map.of("guestName", "X", "party", 0, "startsAt", tomorrow + "T19:00")).status());
    assertEquals(400, owner.post("/reservations", Map.of("guestName", "X", "party", 2, "startsAt", "tomorrow")).status());

    // Freeing the empty table (seated by mistake) puts the booking back to waiting.
    assertEquals(200, owner.delete("/tables/seatings/" + seated.body().path("orderId").asText()).status());
    JsonNode back = null;
    for (JsonNode x : owner.get("/reservations").body().path("reservations")) if (x.path("id").asText().equals(due)) back = x;
    assertEquals("booked", back.path("status").asText());
  }

  @Test
  void guestsBookOnlineAndCancelFromTheirLink() throws Exception {
    Api owner = login("owner@sindus.test", "demo1234");
    assertEquals(403, anon().get("/public/book/sindus/slots?date=" + LocalDate.now(IST).plusDays(1) + "&party=2").status(), "online booking is off by default");
    assertFalse(anon().get("/public/book/sindus").body().path("open").asBoolean());

    assertEquals(201, owner.post("/tables/setup", Map.of("area", "Online Hall", "label", "OB1", "seats", 2)).status());
    Map<String, Object> hours = new HashMap<>();
    for (int d = 1; d <= 7; d++) hours.put(String.valueOf(d), List.of("10:00-14:00"));
    var saved = owner.patch("/reservations/settings", Map.of("bookingOnline", true, "bookingConfirm", true, "bookingHours", hours,
        "bookingMaxParty", 6));
    assertEquals(200, saved.status(), saved.body().toString());
    assertEquals(400, owner.patch("/reservations/settings", Map.of("bookingHours", Map.of("1", List.of("14:00-10:00")))).status());
    assertEquals(400, owner.patch("/reservations/settings", Map.of("timeZone", "Mars/Base")).status());

    try {
      // Fill every 2-seat table at 10:00 on a day far ahead, so nothing else in the demo data is in the way.
      String day = LocalDate.now(IST).plusDays(20).toString();
      JsonNode slots = anon().get("/public/book/sindus/slots?date=" + day + "&party=2").body().path("slots");
      assertEquals("10:00", slots.get(0).path("time").asText());
      assertEquals("12:30", slots.get(slots.size() - 1).path("time").asText(), "a 90-minute seating must end by closing");
      assertTrue(slots.get(0).path("available").asBoolean());

      Map<String, Object> form = new HashMap<>(Map.of("date", day, "time", "10:00", "party", 2, "guestName", "Nisha",
          "phone", "98765 11111", "notifyChannel", "whatsapp"));
      var booked = anon().post("/public/book/sindus", form);
      assertEquals(201, booked.status(), booked.body().toString());
      assertEquals("requested", booked.body().path("booking").path("status").asText(), "waits for the business to confirm");
      assertTrue(booked.body().path("booking").path("tableLabel").isMissingNode(), "guests do not see table details");
      String token = booked.body().path("token").asText();
      String id = jdbc.sql("SELECT id::text FROM reservations WHERE token = ?").param(token).query(String.class).single();
      assertEquals(1, messages(id, "booking_requested"));
      assertTrue(jdbc.sql("SELECT body FROM notifications WHERE reservation_id = ?::uuid").param(id).query(String.class).single()
          .contains("http://app.test/r/" + token), "the message links to the booking");

      // Keep booking 10:00 until every table that fits is held; then the slot is gone.
      int guard = 0;
      while (guard++ < 50) {
        JsonNode s = anon().get("/public/book/sindus/slots?date=" + day + "&party=2").body().path("slots").get(0);
        if (!s.path("available").asBoolean()) break;
        form.put("phone", "98765 2" + String.format("%04d", guard));
        form.put("notifyChannel", "none");
        assertEquals(201, anon().post("/public/book/sindus", form).status());
      }
      var full = anon().post("/public/book/sindus", form);
      assertEquals(409, full.status());
      assertEquals("SLOT_TAKEN", full.body().path("code").asText());
      assertEquals(400, anon().get("/public/book/sindus/slots?date=" + day + "&party=7").status(), "over the largest party");

      // Staff see the request and confirm it; the guest is told.
      JsonNode requests = owner.get("/reservations").body().path("requests");
      boolean listed = false;
      for (JsonNode q : requests) listed |= q.path("id").asText().equals(id);
      assertTrue(listed, "online requests wait on the staff screen");
      assertEquals("booked", owner.patch("/reservations/" + id, Map.of("status", "booked")).body().path("reservation").path("status").asText());
      assertEquals(1, messages(id, "booking_confirmed"));

      // The guest's link shows the booking and lets them cancel it; a wrong link finds nothing.
      JsonNode mine = anon().get("/public/reservations/" + token).body();
      assertEquals("booked", mine.path("booking").path("status").asText());
      assertTrue(mine.path("booking").path("canCancel").asBoolean());
      assertEquals(404, anon().get("/public/reservations/" + "0".repeat(24)).status());
      assertEquals(404, anon().get("/public/reservations/not-a-token").status());
      assertEquals("cancelled", anon().post("/public/reservations/" + token + "/cancel", Map.of()).body().path("booking").path("status").asText());
      assertEquals(409, anon().post("/public/reservations/" + token + "/cancel", Map.of()).status());
      assertEquals(1, messages(id, "booking_cancelled"));
      assertTrue(anon().get("/public/book/sindus/slots?date=" + day + "&party=2").body().path("slots").get(0).path("available").asBoolean(),
          "the cancelled table is free again");

      // Times outside opening hours, or in the past, are not bookable.
      form.put("time", "15:00");
      assertEquals(409, anon().post("/public/book/sindus", form).status());
      form.put("date", LocalDate.now(IST).minusDays(1).toString());
      form.put("time", "10:00");
      assertEquals(409, anon().post("/public/book/sindus", form).status());
      assertEquals(LocalTime.parse("10:00"), LocalTime.parse(slots.get(0).path("time").asText()));
    } finally {
      owner.patch("/reservations/settings", Map.of("bookingOnline", false));
    }
  }
}
