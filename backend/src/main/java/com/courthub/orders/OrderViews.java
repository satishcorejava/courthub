package com.courthub.orders;

import java.time.OffsetDateTime;
import java.util.List;
import java.util.UUID;

/** API shapes for orders. */
public final class OrderViews {
  private OrderViews() {}

  /** id: the line in the database, so staff can void it (absent on old views). options: chosen size and add-ons, if any. */
  public record Line(String name, int qty, long unitPriceCents, Long id, String options) {}

  /** round: 1st, 2nd… batch of a table; held: a guest's QR order waiting for a staff OK. */
  public record Ticket(UUID id, UUID stallId, String stallName, String stallEmoji, String status, OffsetDateTime updatedAt, List<Line> lines,
                       int round, boolean held, OffsetDateTime createdAt) {}

  /** Full view, for staff. */
  public record Order(
      UUID id, UUID tenantId, int number, String customerName, String customerPhone, String notifyChannel,
      String paymentMethod, String paymentStatus, String paymentProvider, String paymentRef, String providerOrderId,
      long subtotalCents, long taxCents, long totalCents, OffsetDateTime createdAt, OffsetDateTime paidAt,
      String status, List<Ticket> tickets, String source, Long cashTenderedCents, String takenBy,
      UUID tableId, String tableLabel, Integer guests, long discountCents, String waiterName,
      boolean parcel, long serviceChargeCents, long packagingCents, long roundOffCents, com.fasterxml.jackson.databind.JsonNode taxes) {}

  /** What a customer may see: no phone number, no payment references. */
  public record PublicOrder(
      UUID id, int number, String customerName, String notifyChannel, String notifyTo, String paymentMethod,
      String paymentStatus, String paymentProvider, long subtotalCents, long taxCents, long totalCents,
      OffsetDateTime createdAt, OffsetDateTime paidAt, String status, List<Ticket> tickets,
      long discountCents, boolean parcel, long serviceChargeCents, long packagingCents, long roundOffCents,
      com.fasterxml.jackson.databind.JsonNode taxes) {

    public static PublicOrder of(Order o) {
      return new PublicOrder(o.id(), o.number(), o.customerName(), o.notifyChannel(), maskPhone(o.customerPhone()),
          o.paymentMethod(), o.paymentStatus(), o.paymentProvider(), o.subtotalCents(), o.taxCents(), o.totalCents(),
          o.createdAt(), o.paidAt(), o.status(), o.tickets(), o.discountCents(), o.parcel(), o.serviceChargeCents(), o.packagingCents(),
          o.roundOffCents(), o.taxes());
    }
  }

  /** Broadcast on live channels: numbers and statuses only, never names. */
  public record Event(UUID id, int number, String status, List<TicketStatus> tickets) {}

  public record TicketStatus(UUID stallId, String status) {}

  public static String maskPhone(String p) {
    if (p == null || p.isEmpty()) return "";
    int hidden = Math.max(p.length() - 7, 0);
    return p.substring(0, Math.min(3, p.length())) + "•".repeat(hidden) + p.substring(Math.max(p.length() - 4, 0));
  }
}
