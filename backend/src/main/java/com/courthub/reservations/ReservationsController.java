package com.courthub.reservations;

import static com.courthub.common.Rows.obj;

import com.courthub.auth.Auth;
import com.courthub.auth.Auth.CurrentUser;
import com.courthub.common.ApiException;
import com.courthub.common.Check;
import com.courthub.common.Rows;
import com.courthub.reservations.ReservationService.Row;
import com.courthub.reservations.ReservationService.Settings;
import com.courthub.tables.TableService;
import com.courthub.tenant.TenantRow;
import com.courthub.tenant.TenantService;
import jakarta.servlet.http.HttpServletRequest;
import java.time.LocalDate;
import java.time.format.DateTimeParseException;
import java.util.List;
import java.util.Map;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

/** Reservations for staff: the day's bookings, taking and changing bookings, seating guests who arrive. */
@RestController
@RequestMapping("/api/reservations")
public class ReservationsController {
  private final JdbcClient jdbc;
  private final ReservationService reservations;
  private final TableService tables;
  private final TenantService tenants;
  private final com.courthub.notify.Notifier notifier;

  public ReservationsController(JdbcClient jdbc, ReservationService reservations, TableService tables, TenantService tenants,
                                com.courthub.notify.Notifier notifier) {
    this.jdbc = jdbc;
    this.reservations = reservations;
    this.tables = tables;
    this.tenants = tenants;
    this.notifier = notifier;
  }

  /** Owners, cashiers and waiters, while table service is on. */
  private CurrentUser staff(HttpServletRequest req) {
    CurrentUser cu = Auth.require(req, "court_admin", "cashier", "waiter");
    if (!tables.settings(cu.tenant().id()).tableService()) {
      throw new ApiException(403, "Table service is switched off. The owner can switch it on under Tables.", "TABLES_OFF");
    }
    if (!tenants.has(cu.tenant().id(), "bookings")) {
      throw new ApiException(402, "Table bookings are not part of your plan. The owner can add them under Billing.", "FEATURE_LOCKED");
    }
    return cu;
  }

  private TenantRow tenant(CurrentUser cu) {
    return tenants.byId(cu.tenant().id()).orElseThrow();
  }

  @GetMapping
  public Map<String, Object> day(@RequestParam(required = false) String date, HttpServletRequest req) {
    TenantRow t = tenant(staff(req));
    Settings s = reservations.settings(t.id());
    LocalDate day;
    try {
      day = date == null || date.isBlank() ? LocalDate.now(s.zone()) : LocalDate.parse(date);
    } catch (DateTimeParseException e) {
      throw ApiException.bad("Date must look like 2026-12-16");
    }
    List<Map<String, Object>> list = reservations.day(t.id(), day, s.zone()).stream().map(reservations::out).toList();
    // Online requests still waiting for an answer, on any day.
    List<Map<String, Object>> requests = jdbc.sql("""
        SELECT * FROM reservations WHERE tenant_id = ? AND status = 'requested' AND starts_at > now() - interval '1 hour' ORDER BY starts_at""")
        .param(t.id()).query(Row.class).list().stream().map(reservations::out).toList();
    List<Map<String, Object>> tableList = Rows.camel(jdbc.sql("""
        SELECT id, label, area, seats FROM dining_tables WHERE tenant_id = ? AND NOT archived ORDER BY area, sort, label""").param(t.id()).query().listOfRows());
    return obj("date", day.toString(), "today", LocalDate.now(s.zone()).toString(), "timeZone", s.timeZone(),
        "reservations", list, "requests", requests, "tables", tableList,
        "defaults", obj("minutes", s.bookingMinutes()), "notifyChannels", notifier.channelsFor(t),
        "phoneCountryCode", t.phoneCountryCode());
  }

  @PostMapping
  @ResponseStatus(HttpStatus.CREATED)
  public Map<String, Object> create(@RequestBody(required = false) Map<String, Object> body, HttpServletRequest req) {
    CurrentUser cu = staff(req);
    TenantRow t = tenant(cu);
    return obj("reservation", reservations.out(reservations.create(t, Check.body(body), cu.user().id())));
  }

  @PatchMapping("/{id}")
  public Map<String, Object> change(@PathVariable String id, @RequestBody(required = false) Map<String, Object> body, HttpServletRequest req) {
    TenantRow t = tenant(staff(req));
    Row r = reservations.row(t.id(), id);
    return obj("reservation", reservations.out(reservations.change(t, r, Check.body(body))));
  }

  /** The guests are here: seats them at their table (or {tableId}) and opens the bill. */
  @PostMapping("/{id}/seat")
  public Map<String, Object> seat(@PathVariable String id, @RequestBody(required = false) Map<String, Object> body, HttpServletRequest req) {
    CurrentUser cu = staff(req);
    TenantRow t = tenant(cu);
    Row r = reservations.row(t.id(), id);
    return reservations.seat(t, r, Check.body(body).get("tableId"), cu.user().id());
  }

  // ---------------------------------------------------------------- settings (owner)

  @GetMapping("/settings")
  public Map<String, Object> settings(HttpServletRequest req) {
    CurrentUser cu = Auth.require(req, "court_admin");
    Settings s = reservations.settings(cu.tenant().id());
    return obj("settings", obj("bookingOnline", s.bookingOnline(), "bookingConfirm", s.bookingConfirm(), "bookingHours", reservations.hours(s),
        "bookingSlotMinutes", s.bookingSlotMinutes(), "bookingMinutes", s.bookingMinutes(), "bookingMaxParty", s.bookingMaxParty(),
        "bookingDaysAhead", s.bookingDaysAhead(), "bookingNoticeMinutes", s.bookingNoticeMinutes(),
        "bookingReminderMinutes", s.bookingReminderMinutes(), "timeZone", s.timeZone()),
        "slug", cu.tenant().slug(), "notifyChannels", notifier.channelsFor(tenant(cu)));
  }

  @PatchMapping("/settings")
  public Map<String, Object> saveSettings(@RequestBody(required = false) Map<String, Object> body, HttpServletRequest req) {
    TenantRow t = Auth.require(req, "court_admin").tenant();
    if (!tenants.has(t.id(), "bookings")) {
      throw new ApiException(402, "Table bookings are not part of your plan. Add them under Billing.", "FEATURE_LOCKED");
    }
    reservations.saveSettings(t.id(), Check.body(body));
    return settings(req);
  }
}
