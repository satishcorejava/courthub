package com.courthub.unit;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.courthub.common.ApiException;
import com.courthub.menu.CategoryRules;
import com.courthub.menu.CategoryRules.Hours;
import com.courthub.menu.CategoryRules.Window;
import java.time.LocalTime;
import java.time.ZoneId;
import java.time.ZonedDateTime;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

/** When a menu category is served: days, time windows, windows past midnight, time zones. */
class CategoryRulesTest {
  private static final ZoneId IST = ZoneId.of("Asia/Kolkata");

  /** 2026-12-14 is a Monday. */
  private static ZonedDateTime at(int day, String time) {
    return ZonedDateTime.of(2026, 12, 13 + day, 0, 0, 0, 0, IST).with(LocalTime.parse(time));
  }

  private static Hours h(List<Integer> days, String... fromTo) {
    List<Window> ws = new java.util.ArrayList<>();
    for (int i = 0; i < fromTo.length; i += 2) ws.add(new Window(LocalTime.parse(fromTo[i]), LocalTime.parse(fromTo[i + 1])));
    return new Hours(days, ws);
  }

  @Test
  void breakfastOnWeekdaysMorningsOnly() {
    Hours b = h(List.of(1, 2, 3, 4, 5), "07:00", "11:00");
    assertTrue(CategoryRules.openAt(b, at(1, "07:00")), "from the minute it starts");
    assertTrue(CategoryRules.openAt(b, at(5, "10:59")));
    assertFalse(CategoryRules.openAt(b, at(1, "11:00")), "until it ends");
    assertFalse(CategoryRules.openAt(b, at(1, "06:59")));
    assertFalse(CategoryRules.openAt(b, at(6, "08:00")), "not on Saturday");
    assertTrue(CategoryRules.openAt(null, at(7, "03:00")), "no hours: always");
  }

  @Test
  void lateNightWindowBelongsToTheDayItStarts() {
    Hours late = h(List.of(5, 6), "22:00", "02:00"); // Friday and Saturday nights
    assertTrue(CategoryRules.openAt(late, at(5, "23:30")));
    assertTrue(CategoryRules.openAt(late, at(6, "01:30")), "Saturday 1:30 am is still Friday night");
    assertTrue(CategoryRules.openAt(late, at(7, "01:59")), "Sunday 1:59 am is Saturday night");
    assertFalse(CategoryRules.openAt(late, at(5, "01:30")), "Friday 1:30 am is Thursday night");
    assertFalse(CategoryRules.openAt(late, at(7, "22:30")), "not on Sunday night");
  }

  @Test
  void severalWindowsAndTheBusinessTimeZone() {
    Hours meals = h(List.of(1, 2, 3, 4, 5, 6, 7), "12:00", "15:00", "19:00", "23:00");
    assertTrue(CategoryRules.openAt(meals, at(3, "13:00")));
    assertFalse(CategoryRules.openAt(meals, at(3, "16:00")));
    assertTrue(CategoryRules.openAt(meals, at(3, "20:00")));
    // 08:00 in London is 13:30 in India: the check uses the time where the business is.
    ZonedDateTime london = ZonedDateTime.of(2026, 12, 16, 8, 0, 0, 0, ZoneId.of("Europe/London"));
    assertTrue(CategoryRules.openAt(meals, london.withZoneSameInstant(IST)));
    assertFalse(CategoryRules.openAt(meals, london));
  }

  @Test
  void ownersInputIsChecked() {
    Map<String, Object> ok = CategoryRules.checkHours(Map.of("days", List.of(5, 1, 1), "times", List.of(Map.of("from", "07:00", "to", "11:30"))));
    assertEquals(List.of(1, 5), ok.get("days"), "sorted, no repeats");
    assertNull(CategoryRules.checkHours(null), "empty: all day");
    assertThrows(ApiException.class, () -> CategoryRules.checkHours(Map.of("days", List.of(), "times", List.of(Map.of("from", "07:00", "to", "11:00")))));
    assertThrows(ApiException.class, () -> CategoryRules.checkHours(Map.of("days", List.of(8), "times", List.of(Map.of("from", "07:00", "to", "11:00")))));
    assertThrows(ApiException.class, () -> CategoryRules.checkHours(Map.of("days", List.of(1), "times", List.of(Map.of("from", "07:00", "to", "07:00")))));
    assertThrows(ApiException.class, () -> CategoryRules.checkHours(Map.of("days", List.of(1), "times", List.of(Map.of("from", "7am", "to", "11:00")))));
    assertEquals(List.of("kiosk", "counter"), CategoryRules.checkChannels(List.of("counter", "kiosk")));
    assertThrows(ApiException.class, () -> CategoryRules.checkChannels(List.of()));
    assertThrows(ApiException.class, () -> CategoryRules.checkChannels(List.of("tv")));
    assertEquals("Mon–Fri 07:00–11:00", CategoryRules.describe(h(List.of(1, 2, 3, 4, 5), "07:00", "11:00")));
  }
}
