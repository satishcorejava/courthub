package com.courthub.menu;

import com.courthub.common.ApiException;
import com.fasterxml.jackson.databind.JsonNode;
import java.time.DayOfWeek;
import java.time.LocalTime;
import java.time.ZonedDateTime;
import java.time.format.DateTimeParseException;
import java.util.ArrayList;
import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.TreeSet;

/**
 * When and where a menu category is offered.
 * <ul>
 *   <li>Channels: online (the ordering page), kiosk, table (QR at the table and the Floor) and counter.</li>
 *   <li>Hours: days of the week plus up to three time windows, in the business's time zone. A window may cross
 *       midnight (22:00–02:00 belongs to the day it starts). No hours: all day, every day.</li>
 * </ul>
 */
public final class CategoryRules {
  private CategoryRules() {}

  public static final List<String> CHANNELS = List.of("online", "kiosk", "table", "counter");

  public record Window(LocalTime from, LocalTime to) {}

  public record Hours(List<Integer> days, List<Window> times) {}

  /** The channels sent by the owner: a non-empty subset of CHANNELS, in the usual order. */
  public static List<String> checkChannels(Object raw) {
    if (!(raw instanceof Collection<?> list)) throw ApiException.bad("Choose where this category is shown");
    List<String> out = new ArrayList<>();
    for (String c : CHANNELS) if (list.contains(c)) out.add(c);
    if (out.size() != list.size()) throw ApiException.bad("Unknown place to show a category");
    if (out.isEmpty()) throw ApiException.bad("Show the category in at least one place (or delete it)");
    return out;
  }

  /** Hours sent by the owner: null or empty = all day; else {days: [1..7], times: [{from: "HH:mm", to: "HH:mm"}]}. Returns the clean JSON value, or null. */
  public static Map<String, Object> checkHours(Object raw) {
    if (raw == null || "".equals(raw)) return null;
    if (!(raw instanceof Map<?, ?> m)) throw ApiException.bad("Invalid hours");
    TreeSet<Integer> days = new TreeSet<>();
    if (m.get("days") instanceof Collection<?> ds) {
      for (Object d : ds) {
        int n = d instanceof Number num ? num.intValue() : -1;
        if (n < 1 || n > 7) throw ApiException.bad("Invalid day of the week");
        days.add(n);
      }
    }
    if (days.isEmpty()) throw ApiException.bad("Choose at least one day");
    List<Map<String, String>> times = new ArrayList<>();
    if (m.get("times") instanceof Collection<?> ts) {
      for (Object o : ts) {
        if (!(o instanceof Map<?, ?> w)) throw ApiException.bad("Invalid time");
        LocalTime from = time(w.get("from"));
        LocalTime to = time(w.get("to"));
        if (from.equals(to)) throw ApiException.bad("A time window must start and end at different times");
        times.add(Map.of("from", from.toString(), "to", to.toString()));
      }
    }
    if (times.isEmpty()) throw ApiException.bad("Add at least one time window");
    if (times.size() > 3) throw ApiException.bad("At most 3 time windows");
    Map<String, Object> out = new LinkedHashMap<>();
    out.put("days", new ArrayList<>(days));
    out.put("times", times);
    return out;
  }

  private static LocalTime time(Object raw) {
    try {
      LocalTime t = LocalTime.parse(String.valueOf(raw));
      return t.withSecond(0).withNano(0);
    } catch (DateTimeParseException e) {
      throw ApiException.bad("Times look like 07:00 or 22:30");
    }
  }

  /** Hours as stored (null: all day). */
  public static Hours parse(JsonNode json) {
    if (json == null || json.isNull() || !json.has("days")) return null;
    List<Integer> days = new ArrayList<>();
    json.get("days").forEach(d -> days.add(d.asInt()));
    List<Window> times = new ArrayList<>();
    json.path("times").forEach(w -> times.add(new Window(LocalTime.parse(w.get("from").asText()), LocalTime.parse(w.get("to").asText()))));
    return new Hours(days, times);
  }

  /** Whether the category is being served at this moment (already in the business's time zone). */
  public static boolean openAt(Hours h, ZonedDateTime now) {
    if (h == null) return true;
    int today = now.getDayOfWeek().getValue();
    int yesterday = now.getDayOfWeek().minus(1).getValue();
    LocalTime t = now.toLocalTime();
    for (Window w : h.times()) {
      if (w.from().isBefore(w.to())) {
        if (h.days().contains(today) && !t.isBefore(w.from()) && t.isBefore(w.to())) return true;
      } else { // crosses midnight: the evening part today, or the small hours after a day it is served
        if (h.days().contains(today) && !t.isBefore(w.from())) return true;
        if (h.days().contains(yesterday) && t.isBefore(w.to())) return true;
      }
    }
    return false;
  }

  /** "Mon–Fri 07:00–11:00" style text for error messages. */
  public static String describe(Hours h) {
    if (h == null) return "all day";
    List<String> names = new ArrayList<>();
    for (int d : h.days()) names.add(DayOfWeek.of(d).getDisplayName(java.time.format.TextStyle.SHORT, java.util.Locale.ENGLISH));
    String days = h.days().size() == 7 ? "every day" : h.days().equals(List.of(1, 2, 3, 4, 5)) ? "Mon–Fri"
        : h.days().equals(List.of(6, 7)) ? "Sat–Sun" : String.join(", ", names);
    List<String> ws = new ArrayList<>();
    for (Window w : h.times()) ws.add(w.from() + "–" + w.to());
    return days + " " + String.join(", ", ws);
  }
}
