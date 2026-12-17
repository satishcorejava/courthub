package com.courthub.payments;

import static com.courthub.common.Rows.obj;

import com.courthub.billing.BillingService;
import com.courthub.common.ApiException;
import com.courthub.orders.OrderService;
import java.util.Map;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * Razorpay webhooks. The signature is checked against the exact raw bytes received, so the body is read as bytes.
 * Answers 200 for events we ignore (Razorpay retries anything else).
 */
@RestController
@RequestMapping("/api/webhooks")
public class WebhookController {
  private static final Logger log = LoggerFactory.getLogger(WebhookController.class);
  private final OrderService orders;
  private final BillingService billing;

  private final com.courthub.billing.AddOns addOns;

  public WebhookController(OrderService orders, BillingService billing, com.courthub.billing.AddOns addOns) {
    this.addOns = addOns;
    this.orders = orders;
    this.billing = billing;
  }

  /** Customer payments, sent from each business's own Razorpay account. */
  @PostMapping("/razorpay/{tenantId}")
  public Map<String, Object> customerPayment(@PathVariable String tenantId, @RequestBody(required = false) byte[] raw,
                                             @RequestHeader(name = "X-Razorpay-Signature", required = false) String signature) {
    UUID id = OrderService.parseUuid(tenantId);
    if (id == null) throw ApiException.notFound("Business");
    String result = orders.webhook(id, raw == null ? new byte[0] : raw, signature);
    if (!"ignored".equals(result)) log.info("Razorpay webhook for {}: {}", id, result);
    return obj("ok", true, "result", result);
  }

  /** Plan fees, sent from the platform's own Razorpay account. */
  @PostMapping("/billing")
  public Map<String, Object> subscription(@RequestBody(required = false) byte[] raw,
                                          @RequestHeader(name = "X-Razorpay-Signature", required = false) String signature) {
    if (billing.gateway() == null) throw new ApiException(400, "Subscription billing is off", "WEBHOOK_NOT_CONFIGURED");
    var ev = billing.gateway().parseWebhook(raw == null ? new byte[0] : raw, signature);
    String result = billing.applyEvent(ev);
    if ("ignored".equals(result)) result = addOns.applyEvent(ev); // a one-time add-on payment
    if (!"ignored".equals(result)) log.info("Billing webhook: {}", result);
    return obj("ok", true, "result", result);
  }
}
