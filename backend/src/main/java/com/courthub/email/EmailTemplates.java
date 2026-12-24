package com.courthub.email;

import java.text.NumberFormat;
import java.time.OffsetDateTime;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.Currency;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/** Email templates. Each returns subject, plain text and HTML; all user-supplied values are escaped in HTML. */
public final class EmailTemplates {
  private EmailTemplates() {}

  public record Rendered(String subject, String text, String html) {}

  private record Button(String label, String url) {}

  private static String esc(Object o) {
    return String.valueOf(o == null ? "" : o).replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace("\"", "&quot;").replace("'", "&#39;");
  }

  private static String plural(Object n, String word) {
    return n + " " + word + ("1".equals(String.valueOf(n)) ? "" : "s");
  }

  static String money(Object cents, Object currency) {
    NumberFormat f = NumberFormat.getCurrencyInstance(Locale.forLanguageTag("en-IN"));
    f.setCurrency(Currency.getInstance(currency == null ? "INR" : currency.toString()));
    return f.format(((Number) cents).longValue() / 100.0);
  }

  static String day(Object iso) {
    if (iso == null) return "";
    OffsetDateTime d = iso instanceof OffsetDateTime o ? o : OffsetDateTime.parse(iso.toString());
    return d.format(DateTimeFormatter.ofPattern("d MMMM yyyy", Locale.ENGLISH));
  }

  private static Rendered build(String subject, String hello, List<String> lines, Button button) {
    StringBuilder text = new StringBuilder(hello).append("\n\n");
    lines.forEach(l -> text.append(l).append("\n\n"));
    if (button != null) text.append(button.label()).append(": ").append(button.url()).append("\n\n");
    text.append("— CourtHub");
    StringBuilder html = new StringBuilder("<!doctype html><html><body style=\"margin:0;background:#f6f6f7;font-family:Segoe UI,Arial,sans-serif;color:#17171c\">")
        .append("<div style=\"max-width:560px;margin:0 auto;padding:24px\"><div style=\"font-weight:800;font-size:18px;margin-bottom:16px\">")
        .append("🍽️ Court<span style=\"color:#ea580c\">Hub</span></div><div style=\"background:#fff;border:1px solid #e4e4e8;border-radius:12px;padding:24px\">")
        .append("<p style=\"margin-top:0\">").append(esc(hello)).append("</p>");
    lines.forEach(l -> html.append("<p>").append(esc(l)).append("</p>"));
    if (button != null) {
      html.append("<p style=\"margin:24px 0\"><a href=\"").append(esc(button.url()))
          .append("\" style=\"background:#ea580c;color:#fff;text-decoration:none;padding:12px 20px;border-radius:8px;font-weight:600;display:inline-block\">")
          .append(esc(button.label())).append("</a></p><p style=\"font-size:12px;color:#6e6e78\">If the button does not work, copy this link into your browser:<br>")
          .append(esc(button.url())).append("</p>");
    }
    html.append("</div><p style=\"font-size:12px;color:#6e6e78;margin-top:16px\">You are receiving this because of your CourtHub account.</p></div></body></html>");
    return new Rendered(subject, text.toString(), html.toString());
  }

  public static Rendered render(String template, Map<String, Object> d) {
    String hello = "Hi " + d.get("name") + ",";
    Object billing = d.get("billingLink");
    return switch (template) {
      case "welcome" -> build("Welcome to CourtHub, confirm your email", hello, List.of(
          d.get("tenantName") + " is set up and your " + d.get("trialDays") + "-day free trial has started.",
          "Please confirm your email address so we can reach you about your account and billing.",
          "Next steps: add your menu, upload your logo, and place a test order from your ordering page."),
          new Button("Confirm my email", (String) d.get("link")));
      case "verify_email" -> build("Confirm your email for CourtHub", hello,
          List.of("Please confirm this is your email address. The link works for 48 hours."), new Button("Confirm my email", (String) d.get("link")));
      case "reset_password" -> build("Reset your CourtHub password", hello, List.of(
          "Someone (hopefully you) asked to reset the password for your CourtHub account.",
          "The link works for " + (d.get("minutes") == null ? "1 hour" : d.get("minutes") + " minutes") + " and can be used once. If you did not ask for this, you can ignore this email; your password stays the same."),
          new Button("Choose a new password", (String) d.get("link")));
      case "account_locked" -> build("Your CourtHub sign-in is locked for " + d.get("minutes") + " minutes", hello, List.of(
          "Someone typed the wrong password for your account " + d.get("attempts") + " times, so signing in is locked until "
              + d.get("until") + " (India time).",
          "If that was you, wait or reset your password to get in now. If it was not you, reset your password straight away: someone may be trying to guess it."),
          new Button("Reset password", (String) d.get("forgotLink")));
      case "two_factor_changed" -> build("Security change on your CourtHub account", hello, List.of(
          d.get("what") + " (" + day(d.get("at")) + ").",
          "If this was not you, reset your password and contact CourtHub support straight away."), new Button("Open CourtHub", (String) d.get("forgotLink")));
      case "platform_invite" -> build("You have been added as a CourtHub platform owner", hello, List.of(
          d.get("invitedBy") + " has added you as a platform owner. Platform owners can see and change every business on CourtHub.",
          "Choose your own password (at least 12 characters). The link works for " + d.get("hours") + " hours and can be used once.",
          "If you did not expect this, ignore this email and tell the person who sent it."), new Button("Set my password", (String) d.get("link")));
      case "platform_owner_changed" -> build("Platform owners changed: " + d.get("who"), hello, List.of(
          d.get("who") + " " + d.get("what") + " by " + d.get("by") + ".",
          "If you did not expect this, sign in and check the Platform owners list straight away."), new Button("Open CourtHub", (String) d.get("link")));
      case "account_ready" -> build("Your " + d.get("tenantName") + " account on CourtHub", hello, List.of(
          "An account has been created for you at " + d.get("tenantName") + (d.get("role") != null ? " (" + d.get("role") + ")" : "") + ".",
          "Choose your own password to sign in. The link works for 7 days."), new Button("Set my password", (String) d.get("link")));
      case "payment_details_changed" -> build("Payment details changed for " + d.get("tenantName"), hello, List.of(
          d.get("who") + " " + d.get("what") + " on " + day(d.get("at")) + ".",
          "Customers' money goes where these details point. If you did not expect this, sign in and check Payments straight away, then change your password."),
          new Button("Check payment details", (String) d.get("link")));
      case "password_changed" -> build("Your CourtHub password was changed", hello, List.of(
          "Your password was changed on " + day(d.get("at")) + ". You have been signed out on your other devices.",
          "If this was not you, reset your password straight away and contact support."), new Button("Reset password", (String) d.get("forgotLink")));
      case "subscription_started" -> build("Subscription confirmed: " + d.get("planName"), hello, List.of(
          "Thank you! " + d.get("tenantName") + " is subscribed to the " + d.get("planName") + " plan at " + money(d.get("amountCents"), d.get("currency")) + " per month.",
          d.get("firstChargeAt") != null ? "Your first payment will be taken on " + day(d.get("firstChargeAt")) + ", when your free trial ends." : "Your first payment is being processed now.",
          "You can change plan or cancel any time on the Billing tab."), new Button("View billing", (String) billing));
      case "payment_receipt" -> {
        List<String> lines = new ArrayList<>(List.of(
            "We received " + money(d.get("amountCents"), d.get("currency")) + " for " + d.get("tenantName") + "'s " + d.get("planName") + " plan.",
            "Payment ID: " + d.get("paymentId") + ". Date: " + day(d.get("at")) + "."));
        if (d.get("periodEnd") != null) lines.add("Your next payment is due around " + day(d.get("periodEnd")) + ".");
        yield build("Payment received: " + money(d.get("amountCents"), d.get("currency")), hello, lines, new Button("View payment history", (String) billing));
      }
      case "payment_failed" -> build("Your CourtHub payment did not go through", hello, List.of(
          "We could not take this month's payment for " + d.get("tenantName") + ". Razorpay will try again over the next few days.",
          "Please check that your UPI AutoPay mandate or card is active and has enough balance. Your ordering page keeps working meanwhile."),
          new Button("Open billing", (String) billing));
      case "subscription_halted" -> build("Action needed: your CourtHub subscription has stopped", hello, List.of(
          "Repeated payments for " + d.get("tenantName") + " have failed, so the subscription has stopped.",
          "Online ordering will pause on " + day(d.get("pauseAt")) + " unless you subscribe again."), new Button("Subscribe again", (String) billing));
      case "subscription_cancelled" -> build("Your CourtHub subscription is cancelled", hello, List.of(
          "The subscription for " + d.get("tenantName") + " is cancelled and you will not be charged again.",
          d.get("until") != null ? "Online ordering stays on until " + day(d.get("until")) + ". You can subscribe again any time." : "You can subscribe again any time."),
          new Button("Open billing", (String) billing));
      case "trial_ending" -> build("Your free trial ends in " + d.get("days") + " day" + ("1".equals(String.valueOf(d.get("days"))) ? "" : "s"), hello, List.of(
          "The free trial for " + d.get("tenantName") + " ends on " + day(d.get("trialEndsAt")) + ".",
          "Subscribe now to keep taking online orders without a break. You will only be charged from the day the trial ends."),
          new Button("Choose a plan", (String) billing));
      case "trial_ended" -> build("Your free trial has ended", hello, List.of(
          "The free trial for " + d.get("tenantName") + " ended on " + day(d.get("trialEndsAt")) + ".",
          "Subscribe by " + day(d.get("pauseAt")) + " to keep your online ordering running."), new Button("Subscribe now", (String) billing));
      case "ordering_paused" -> build("Online ordering is paused", hello, List.of(
          "Online ordering for " + d.get("tenantName") + " is paused because there is no active subscription. Customers can still see your menu.",
          "You can still sign in and manage everything. Subscribe and ordering turns back on straight away."), new Button("Subscribe now", (String) billing));
      case "feature_on" -> {
        List<String> lines = new ArrayList<>();
        if (Boolean.TRUE.equals(d.get("paid"))) {
          lines.add(d.get("featureName") + " is now on for " + d.get("tenantName") + ".");
          lines.add("We received " + money(d.get("amountCents"), d.get("currency")) + " for " + d.get("months") + " month" + ("1".equals(String.valueOf(d.get("months"))) ? "" : "s")
              + " (reference " + d.get("reference") + "). It runs until " + day(d.get("until")) + ".");
        } else {
          lines.add(d.get("featureName") + " is now on for " + d.get("tenantName") + ", free of charge"
              + (d.get("until") != null ? " until " + day(d.get("until")) + "." : "."));
        }
        lines.add("You will find it in your staff app straight away. Billing shows everything you have.");
        yield build(d.get("featureName") + " is on", hello, lines, new Button("View plan and add-ons", (String) billing));
      }
      case "message_limit" -> build("SMS and WhatsApp messages paused for this month", hello, List.of(
          d.get("tenantName") + " has sent its " + d.get("limit") + " SMS and WhatsApp messages for this month, the most its plan includes.",
          "Orders and bookings carry on as normal; guests just don't get text messages until the 1st of next month.",
          "To send more, move to a bigger plan under Billing or ask CourtHub to raise the limit."), new Button("View usage", (String) billing));
      case "addon_trial_started" -> build("Your " + d.get("featureName") + " trial has started", hello, List.of(
          d.get("featureName") + " is on for " + d.get("tenantName") + ", free until " + day(d.get("until")) + ".",
          "Try it with real customers. If you want to keep it, add it from Billing for " + money(d.get("priceCents"), d.get("currency"))
              + " a month; you keep the rest of your trial free.", "We will remind you before the trial ends. Nothing is charged by itself."),
          new Button("View plan and add-ons", (String) billing));
      case "addon_receipt" -> build("Payment received: " + d.get("featureName"), hello, List.of(
          "Thank you. We received " + money(d.get("amountCents"), d.get("currency")) + " for " + d.get("featureName") + ", "
              + plural(d.get("months"), "month") + ".",
          d.get("featureName") + " is on for " + d.get("tenantName") + " until " + day(d.get("until")) + ".",
          "Payment ID: " + d.get("paymentId") + ". It is also in your payment history on Billing. Nothing renews by itself; we will remind you before it ends."),
          new Button("View payment history", (String) billing));
      case "addon_payment_link" -> {
        List<String> lines = new ArrayList<>();
        lines.add("CourtHub has sent you a payment request for " + d.get("featureName") + " at " + d.get("tenantName") + ": "
            + money(d.get("amountCents"), d.get("currency")) + " for " + plural(d.get("months"), "month") + ".");
        if (d.get("note") != null) lines.add("Note: " + d.get("note"));
        lines.add("Pay by UPI, card or net banking. " + d.get("featureName") + " switches on as soon as it is paid. The link works until "
            + day(d.get("expiresAt")) + ".");
        yield build("Payment request: " + d.get("featureName"), hello, lines, new Button("Pay " + money(d.get("amountCents"), d.get("currency")), (String) d.get("url")));
      }
      case "addon_ending" -> {
        boolean trial = "trial".equals(d.get("kind"));
        String when = "in " + plural(d.get("days"), "day") + ", on " + day(d.get("until"));
        List<String> lines = new ArrayList<>();
        lines.add((trial ? "Your free trial of " + d.get("featureName") : (d.get("kind").equals("free") ? "Free use of " : "Paid time for ") + d.get("featureName"))
            + " at " + d.get("tenantName") + " ends " + when + ".");
        lines.add(Boolean.TRUE.equals(d.get("canPay"))
            ? "To keep it, add it on Billing from " + money(d.get("priceCents"), d.get("currency")) + " a month. Paying now adds the time on to the end, so nothing is lost."
            : "To keep it, ask CourtHub on Billing and we will get in touch.");
        yield build(d.get("featureName") + (trial ? " trial ends " : " ends ") + "in " + plural(d.get("days"), "day"), hello, lines,
            new Button(trial ? "Keep " + d.get("featureName") : "Renew " + d.get("featureName"), (String) billing));
      }
      case "addon_grace" -> build(d.get("featureName") + " has run out", hello, List.of(
          "The paid time for " + d.get("featureName") + " at " + d.get("tenantName") + " ended on " + day(d.get("until")) + ".",
          "So nothing stops in the middle of service, it keeps working until " + day(d.get("graceUntil")) + ". Renew before then to keep it."),
          new Button("Renew " + d.get("featureName"), (String) billing));
      case "addon_off" -> build(d.get("featureName") + " is now off", hello, List.of(
          d.get("featureName") + " has switched off for " + d.get("tenantName") + ". Nothing is deleted: your settings are kept.",
          "Add it again from Billing and it comes back exactly as it was."), new Button("Add it again", (String) billing));
      default -> throw new IllegalArgumentException("Unknown email template " + template);
    };
  }
}
