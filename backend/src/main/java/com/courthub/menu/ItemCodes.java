package com.courthub.menu;

import com.courthub.common.ApiException;
import java.util.List;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.ApplicationArguments;
import org.springframework.boot.ApplicationRunner;
import org.springframework.core.annotation.Order;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

/**
 * Item numbers for the counter keypad. Each stall numbers its items from its own series: a custom range the owner sets on
 * the Stalls tab (e.g. 1001–1099), or by default its own hundred (first stall 101, 102…, second 201…), so staff can tell
 * the stall from the number. Owners can change any single number on the Menu tab.
 */
@Component
@Order(1000)
public class ItemCodes implements ApplicationRunner {
  private static final Logger log = LoggerFactory.getLogger(ItemCodes.class);
  public static final int MAX = 99_999;

  private final JdbcClient jdbc;

  public ItemCodes(JdbcClient jdbc) {
    this.jdbc = jdbc;
  }

  record Missing(UUID id, UUID tenantId, UUID stallId) {}

  @Override
  public void run(ApplicationArguments args) {
    int n = fillMissing();
    if (n > 0) log.info("Item numbers given to {} menu items", n);
  }

  /** Numbers every menu item that has none yet. */
  @Transactional
  public int fillMissing() {
    List<Missing> rows = jdbc.sql("""
        SELECT mi.id, mi.tenant_id, mi.stall_id FROM menu_items mi JOIN stalls s ON s.id = mi.stall_id
        WHERE mi.code IS NULL AND NOT mi.archived ORDER BY mi.tenant_id, s.created_at, s.id, mi.created_at, mi.id""")
        .query(Missing.class).list();
    for (Missing m : rows) {
      jdbc.sql("UPDATE menu_items SET code = ? WHERE id = ?").params(next(m.tenantId(), m.stallId()), m.id()).update();
    }
    return rows.size();
  }

  /** A stall's number range. {@code custom} = set by the owner; otherwise the stall's default hundred. */
  public record Series(int from, int to, boolean custom) {
    public String label() { return from + "–" + to; }
  }

  record SeriesRow(Integer codeFrom, Integer codeTo, String name) {}

  /** The stall's custom series, or its default hundred (first stall 101–199, second 201–299…). */
  public Series series(UUID tenantId, UUID stallId) {
    SeriesRow r = jdbc.sql("SELECT code_from, code_to, name FROM stalls WHERE id = ?").param(stallId).query(SeriesRow.class).single();
    if (r.codeFrom() != null) return new Series(r.codeFrom(), r.codeTo(), true);
    int stallNo = jdbc.sql("""
        SELECT COUNT(*) FROM stalls WHERE tenant_id = ? AND (created_at, id) <= (SELECT created_at, id FROM stalls WHERE id = ?)""")
        .params(tenantId, stallId).query(Integer.class).single();
    int from = Math.min(stallNo * 100 + 1, MAX);
    return new Series(from, Math.min(from + 98, MAX), false);
  }

  /** The next free number for a new item in this stall. */
  public int next(UUID tenantId, UUID stallId) {
    Series s = series(tenantId, stallId);
    if (s.custom()) {
      // After the stall's highest number in its series; when that reaches the end, the first gap from the start.
      Integer last = jdbc.sql("SELECT MAX(code) FROM menu_items WHERE stall_id = ? AND NOT archived AND code BETWEEN ? AND ?")
          .params(stallId, s.from(), s.to()).query(Integer.class).optional().orElse(null);
      Integer free = firstFree(tenantId, last == null ? s.from() : last + 1, s.to());
      if (free == null) free = firstFree(tenantId, s.from(), s.to());
      if (free == null) throw full(stallId, s);
      return free;
    }
    Integer last = jdbc.sql("SELECT MAX(code) FROM menu_items WHERE stall_id = ? AND NOT archived AND code IS NOT NULL")
        .param(stallId).query(Integer.class).optional().orElse(null);
    int candidate = last != null ? last + 1 : s.from();
    while (candidate <= MAX && taken(tenantId, candidate, null)) candidate++;
    if (candidate > MAX) {
      candidate = jdbc.sql("SELECT COALESCE(MAX(code), 0) + 1 FROM menu_items WHERE tenant_id = ? AND NOT archived").param(tenantId).query(Integer.class).single();
    }
    return candidate;
  }

  /** The lowest number in from..to that no item on the menu uses, or null. */
  private Integer firstFree(UUID tenantId, int from, int to) {
    if (from > to) return null;
    return jdbc.sql("""
        SELECT n FROM generate_series(?, ?) n
        WHERE NOT EXISTS (SELECT 1 FROM menu_items WHERE tenant_id = ? AND code = n AND NOT archived) ORDER BY n LIMIT 1""")
        .params(from, to, tenantId).query(Integer.class).optional().orElse(null);
  }

  private ApiException full(UUID stallId, Series s) {
    String name = jdbc.sql("SELECT name FROM stalls WHERE id = ?").param(stallId).query(String.class).single();
    return ApiException.conflict("All numbers " + s.label() + " of " + name + " are used. Widen its number series on the Stalls tab.", "SERIES_FULL");
  }

  /** Checks a custom series an owner typed: in range and not overlapping another stall's custom series. */
  public void checkSeries(UUID tenantId, UUID stallId, Object rawFrom, Object rawTo) {
    int from = whole(rawFrom, "First number");
    int to = whole(rawTo, "Last number");
    if (to < from) throw ApiException.bad("The last number must not be below the first");
    String other = jdbc.sql("""
        SELECT name || ' (' || code_from || '–' || code_to || ')' FROM stalls
        WHERE tenant_id = ? AND id <> ? AND NOT archived AND code_from IS NOT NULL AND code_from <= ? AND code_to >= ? LIMIT 1""")
        .params(tenantId, stallId, to, from).query(String.class).optional().orElse(null);
    if (other != null) throw ApiException.conflict("Numbers " + from + "–" + to + " overlap " + other, "SERIES_OVERLAP");
  }

  private static int whole(Object raw, String what) {
    if (!(raw instanceof Number n) || n.doubleValue() != Math.rint(n.doubleValue()) || n.intValue() < 1 || n.intValue() > MAX) {
      throw ApiException.bad(what + " must be a whole number from 1 to " + MAX);
    }
    return n.intValue();
  }

  /**
   * Gives the stall's items consecutive numbers from the start of its series, keeping their current order. Numbers used by
   * other stalls are skipped. Throws (and changes nothing, inside the caller's transaction) when the series is too small.
   */
  @Transactional
  public int renumber(UUID tenantId, UUID stallId) {
    Series s = series(tenantId, stallId);
    List<UUID> items = jdbc.sql("SELECT id FROM menu_items WHERE stall_id = ? AND NOT archived ORDER BY code NULLS LAST, created_at, id")
        .param(stallId).query(UUID.class).list();
    jdbc.sql("UPDATE menu_items SET code = NULL WHERE stall_id = ? AND NOT archived").param(stallId).update();
    int at = s.from();
    for (UUID id : items) {
      Integer free = firstFree(tenantId, at, s.to());
      if (free == null) {
        if (!s.custom()) free = jdbc.sql("SELECT COALESCE(MAX(code), 0) + 1 FROM menu_items WHERE tenant_id = ? AND NOT archived")
            .param(tenantId).query(Integer.class).single();
        else throw ApiException.conflict(jdbc.sql("SELECT name FROM stalls WHERE id = ?").param(stallId).query(String.class).single()
            + " has " + items.size() + " items but numbers " + s.label() + " do not have room for them all. Widen the series.", "SERIES_FULL");
      }
      jdbc.sql("UPDATE menu_items SET code = ? WHERE id = ?").params(free, id).update();
      at = free + 1;
    }
    return items.size();
  }

  public boolean taken(UUID tenantId, int code, UUID exceptItem) {
    return !jdbc.sql("SELECT 1 FROM menu_items WHERE tenant_id = ? AND code = ? AND NOT archived AND id IS DISTINCT FROM ?")
        .params(tenantId, code, exceptItem).query().listOfRows().isEmpty();
  }

  /** Checks a number an owner typed: in range and not used by another item on the menu. */
  public int check(UUID tenantId, Object raw, UUID item) {
    if (!(raw instanceof Number n) || n.doubleValue() != Math.rint(n.doubleValue()) || n.intValue() < 1 || n.intValue() > MAX) {
      throw ApiException.bad("Item number must be a whole number from 1 to " + MAX);
    }
    int code = n.intValue();
    if (taken(tenantId, code, item)) {
      String other = jdbc.sql("SELECT name FROM menu_items WHERE tenant_id = ? AND code = ? AND NOT archived").params(tenantId, code)
          .query(String.class).optional().orElse("another item");
      throw ApiException.conflict("Number " + code + " is already used by " + other, "CODE_TAKEN");
    }
    return code;
  }
}
