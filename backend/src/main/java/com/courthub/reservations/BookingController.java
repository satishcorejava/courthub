package com.courthub.reservations;

import static com.courthub.common.Rows.obj;

import com.courthub.auth.Auth;
import com.courthub.billing.BillingService;
import com.courthub.common.ApiException;
import com.courthub.common.Check;
import com.courthub.notify.Notifier;
import com.courthub.reservations.ReservationService.Row;
import com.courthub.reservations.ReservationService.Settings;
import com.courthub.tables.TableService;
import com.courthub.tenant.TenantRow;
import com.courthub.tenant.TenantService;
import jakarta.servlet.http.HttpServletRequest;
import java.time.LocalDate;
import java.time.OffsetDateTime;
import java.time.format.DateTimeParseException;
import java.util.HashMap;
import java.util.Map;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

/** The public "Book a table" page, and the guest's own booking link (see or cancel it). No sign-in. */
@RestController
@RequestMapping("/api/public")
public class BookingController {
  private final ReservationService reservations;
  private final TableService tables;
  private final TenantService tenants;
  private final Notifier notifier;
  private final BillingService billing;

  public BookingController(ReservationService reservations, TableService tables, TenantService tenants, Notifier notifier, BillingService billing) {
    this.reservations = reservations;
    this.tables = tables;
    this.tenants = tenants;
    this.notifier = notifier;
    this.billing = billing;
  }

  private boolean open(TenantRow t, Settings s) {
    return s.bookingOnline() && tables.settings(t.id()).tableService() && tenants.has(t.id(), "bookings") && billing.canTakeOrders(t);
  }

  @GetMapping("/book/{slug}")
  public Map<String, Object> page(@PathVariable String slug, HttpServletRequest req) {
    TenantRow t = tenants.court(slug, Auth.site(req));
    Settings s = reservations.settings(t.id());
    Map<String, Object> court = new HashMap<>(tenants.publicOut(t));
    court.put("whiteLabel", tenants.whiteLabel(t));
    return obj("court", court, "open", open(t, s), "today", LocalDate.now(s.zone()).toString(),
        "maxParty", s.bookingMaxParty(), "daysAhead", s.bookingDaysAhead(), "confirm", s.bookingConfirm(),
        "minutes", s.bookingMinutes(), "notifyChannels", notifier.channelsFor(t), "phoneCountryCode", t.phoneCountryCode());
  }

  @GetMapping("/book/{slug}/slots")
  public Map<String, Object> slots(@PathVariable String slug, @RequestParam String date, @RequestParam int party, HttpServletRequest req) {
    TenantRow t = tenants.court(slug, Auth.site(req));
    Settings s = reservations.settings(t.id());
    if (!open(t, s)) throw new ApiException(403, "Online booking is not available here. Please call us.", "BOOKING_OFF");
    if (party < 1 || party > s.bookingMaxParty()) throw ApiException.bad("Party size must be 1 to " + s.bookingMaxParty());
    LocalDate day;
    try {
      day = LocalDate.parse(date);
    } catch (DateTimeParseException e) {
      throw ApiException.bad("Date must look like 2026-12-16");
    }
    return obj("date", day.toString(), "slots", reservations.slots(t, s, day, party));
  }

  @PostMapping("/book/{slug}")
  @ResponseStatus(HttpStatus.CREATED)
  public Map<String, Object> book(@PathVariable String slug, @RequestBody(required = false) Map<String, Object> body, HttpServletRequest req) {
    TenantRow t = tenants.court(slug, Auth.site(req));
    Settings s = reservations.settings(t.id());
    if (!open(t, s)) throw new ApiException(403, "Online booking is not available here. Please call us.", "BOOKING_OFF");
    Row r = reservations.book(t, Check.body(body));
    return obj("booking", guestView(r, t, s), "token", r.token());
  }

  /** What the guest sees of their booking: no table, staff or other guests. */
  private static Map<String, Object> guestView(Row r, TenantRow t, Settings s) {
    return obj("number", r.number(), "guestName", r.guestName(), "party", r.party(), "startsAt", r.startsAt(),
        "status", r.status(), "notifyChannel", r.notifyChannel(), "timeZone", s.timeZone(), "business", t.name(), "slug", t.slug(),
        "canCancel", ReservationService.ACTIVE.contains(r.status()) && r.startsAt().isAfter(OffsetDateTime.now()));
  }

  @GetMapping("/reservations/{token}")
  public Map<String, Object> mine(@PathVariable String token, HttpServletRequest req) {
    Row r = reservations.byToken(token);
    TenantRow t = tenants.byId(r.tenantId()).orElseThrow();
    TenantRow site = Auth.site(req);
    if (site != null && !site.id().equals(t.id())) throw ApiException.notFound("Booking");
    Map<String, Object> court = new HashMap<>(tenants.publicOut(t));
    court.put("whiteLabel", tenants.whiteLabel(t));
    return obj("booking", guestView(r, t, reservations.settings(t.id())), "court", court);
  }

  @PostMapping("/reservations/{token}/cancel")
  public Map<String, Object> cancel(@PathVariable String token, HttpServletRequest req) {
    Row r = reservations.byToken(token);
    TenantRow t = tenants.byId(r.tenantId()).orElseThrow();
    TenantRow site = Auth.site(req);
    if (site != null && !site.id().equals(t.id())) throw ApiException.notFound("Booking");
    return obj("booking", guestView(reservations.cancelByGuest(r), t, reservations.settings(t.id())));
  }
}
