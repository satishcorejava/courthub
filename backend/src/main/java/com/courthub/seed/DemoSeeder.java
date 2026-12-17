package com.courthub.seed;

import com.courthub.config.AppProperties;
import com.courthub.orders.OrderService;
import com.courthub.tenant.TenantRow;
import com.courthub.tenant.TenantService;
import java.nio.charset.StandardCharsets;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.Base64;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.ApplicationArguments;
import org.springframework.boot.ApplicationRunner;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Component;

/**
 * Adds any missing demo business (by web address) so a fresh database is ready to try.
 * Demo sign-ins all use the password "demo1234". Switch off with SEED_DEMO=false (the default in production).
 */
@Component
public class DemoSeeder implements ApplicationRunner {
  private static final Logger log = LoggerFactory.getLogger(DemoSeeder.class);
  public static final String DEMO_PASSWORD = "demo1234";

  private final JdbcClient jdbc;
  private final PasswordEncoder passwords;
  private final OrderService orders;
  private final TenantService tenants;
  private final AppProperties props;
  @org.springframework.beans.factory.annotation.Autowired private com.courthub.menu.ItemCodes itemCodes;

  private final com.courthub.menu.MenuCategories categories;

  public DemoSeeder(JdbcClient jdbc, PasswordEncoder passwords, OrderService orders, TenantService tenants, AppProperties props, com.courthub.menu.MenuCategories categories) {
    this.categories = categories;
    this.jdbc = jdbc;
    this.passwords = passwords;
    this.orders = orders;
    this.tenants = tenants;
    this.props = props;
  }

  record Item(String name, int price, boolean veg, String desc) {}
  record Stall(String name, String emoji, String cuisine, List<Item> items) {}
  record Court(String slug, String name, String location, String plan, String admin, String type, String color, String tagline,
               String domain, String logo, int history, List<Stall> stalls) {}

  private static final String SINDUS_LOGO = "data:image/svg+xml;base64," + Base64.getEncoder().encodeToString((
      "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 64 64\"><circle cx=\"32\" cy=\"32\" r=\"31\" fill=\"#1864ab\"/>"
          + "<text x=\"32\" y=\"43\" font-family=\"Arial,Helvetica,sans-serif\" font-size=\"32\" font-weight=\"800\" fill=\"#ffd43b\" "
          + "text-anchor=\"middle\">S</text></svg>").getBytes(StandardCharsets.UTF_8));

  private static final List<Court> COURTS = List.of(
      new Court("metro-mall", "Metro Mall Food Court", "Downtown", "pro", "admin@metromall.test", "food_court", "", "", null, "", 40, List.of(
          new Stall("Burger Barn", "🍔", "American", List.of(new Item("Classic Burger", 149, false, "Grilled patty, cheese, pickles"),
              new Item("Veg Crunch Burger", 119, true, "Crispy veg patty, mayo"), new Item("Peri Peri Fries", 89, true, "Spicy seasoned fries"))),
          new Stall("Spice Route", "🍛", "North Indian", List.of(new Item("Paneer Butter Masala Thali", 229, true, "With 2 rotis, rice & dal"),
              new Item("Chicken Biryani", 249, false, "Hyderabadi dum style"), new Item("Chole Bhature", 159, true, "Two bhature, pickle"))),
          new Stall("Wok Express", "🍜", "Chinese", List.of(new Item("Veg Hakka Noodles", 169, true, "Wok-tossed noodles"),
              new Item("Chilli Chicken", 219, false, "Dry, Indo-Chinese"), new Item("Veg Momos (8)", 129, true, "Steamed, red chutney"))),
          new Stall("Pizza Piazza", "🍕", "Italian", List.of(new Item("Margherita", 199, true, "Tomato, mozzarella, basil"),
              new Item("Farmhouse", 269, true, "Onion, capsicum, mushroom"), new Item("Pepperoni", 299, false, "Classic pepperoni"))),
          new Stall("Cool Sips", "🥤", "Beverages", List.of(new Item("Cold Coffee", 109, true, "Blended, with ice cream"),
              new Item("Fresh Lime Soda", 69, true, "Sweet or salted"), new Item("Mango Shake", 119, true, "Seasonal Alphonso"))))),
      new Court("tech-park", "Tech Park Eats", "IT Corridor", "basic", "admin@techpark.test", "food_court", "", "", null, "", 15, List.of(
          new Stall("Dosa Corner", "🥞", "South Indian", List.of(new Item("Masala Dosa", 99, true, "With sambar & chutney"),
              new Item("Idli Vada Combo", 79, true, "2 idli + 1 vada"), new Item("Filter Coffee", 39, true, "Strong and frothy"))),
          new Stall("Wrap & Roll", "🌯", "Fast food", List.of(new Item("Paneer Tikka Roll", 129, true, "Tandoori paneer wrap"),
              new Item("Chicken Kathi Roll", 149, false, "Kolkata style"))))),
      // A standalone restaurant on the white-label plan. Open it at http://sindus.localhost:3000
      new Court("sindus", "Sindu's", "MG Road", "solo", "owner@sindus.test", "restaurant", "#1864ab", "Smash burgers, made fresh to order",
          "sindus.localhost", SINDUS_LOGO, 30, List.of(
          new Stall("Grill", "🍔", "Burgers", List.of(new Item("Double Smash Burger", 219, false, "Two smashed patties, cheese, house sauce"),
              new Item("Crispy Paneer Burger", 179, true, "Spiced paneer, slaw"), new Item("Loaded Fries", 129, true, "Cheese sauce, jalapeños"))),
          new Stall("Drinks", "🥤", "Shakes & sodas", List.of(new Item("Oreo Shake", 149, true, "Thick and creamy"),
              new Item("Lemon Iced Tea", 89, true, "Fresh brewed"))))));

  @Override
  public void run(ApplicationArguments args) {
    if (!props.seedDemo()) return;
    String hash = passwords.encode(DEMO_PASSWORD);
    boolean added = false;
    if (!exists("SELECT 1 FROM users WHERE lower(email) = ?", "platform@courthub.test")) {
      user(null, null, "platform@courthub.test", "Platform Owner", hash, "platform_admin");
      added = true;
    }
    for (Court c : COURTS) {
      if (exists("SELECT 1 FROM tenants WHERE slug = ?", c.slug())) continue;
      added = true;
      UUID tenantId = UUID.randomUUID();
      jdbc.sql("""
          INSERT INTO tenants (id, slug, name, location, plan_id, business_type, brand_color, tagline, custom_domain, logo_data)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""")
          .params(tenantId, c.slug(), c.name(), c.location(), c.plan(), c.type(), c.color(), c.tagline(), c.domain(), c.logo()).update();
      user(tenantId, null, c.admin(), c.name() + ("restaurant".equals(c.type()) ? " Owner" : " Manager"), hash, "court_admin");
      for (Stall s : c.stalls()) {
        UUID stallId = UUID.randomUUID();
        jdbc.sql("INSERT INTO stalls (id, tenant_id, name, emoji, cuisine) VALUES (?, ?, ?, ?, ?)")
            .params(stallId, tenantId, s.name(), s.emoji(), s.cuisine()).update();
        if (s.name().equals("Burger Barn")) user(tenantId, stallId, "burgerbarn@metromall.test", "Burger Barn Staff", hash, "stall_staff");
        for (Item i : s.items()) {
          jdbc.sql("INSERT INTO menu_items (id, tenant_id, stall_id, name, description, price_cents, is_veg) VALUES (?, ?, ?, ?, ?, ?, ?)")
              .params(UUID.randomUUID(), tenantId, stallId, i.name(), i.desc(), i.price() * 100L, i.veg()).update();
        }
      }
      history(tenants.byId(tenantId).orElseThrow(), c.history());
      addOns(tenantId, c.slug());
    }
    if (added) log.info("Demo data added (password for all demo sign-ins: {})", DEMO_PASSWORD);
    translateDemoMenus();
    itemCodes.fillMissing();
    categories.fillMissing();
  }

  /**
   * Demo add-ons, so every kind shows up: Sindu's (Solo plan) has paid, free and time-limited ones; Tech Park
   * (Basic) kept its menu languages from before add-ons and has asked for the kiosk. Sindu's bookings trial ends in
   * 3 days, and Metro Mall has a payment link for its own brand waiting.
   */
  private void addOns(UUID tenantId, String slug) {
    record G(String feature, String kind, Integer months, Long amount, String reference, String note, Integer freeDays) {}
    List<G> grants = switch (slug) {
      case "sindus" -> List.of(
          new G("kiosk", "paid", 1, 99900L, "UPI 451277890021", "", null),
          new G("upi_qr", "paid", 3, 119700L, "NEFT N2412345", "", null),
          new G("smart_menu", "paid", 12, 399000L, "UPI 451277894410", "Yearly, 2 months free", null),
          new G("bookings", "trial", null, null, "", "14-day free trial", 3),
          new G("menu_languages", "free", null, null, "", "Launch offer", 90),
          new G("cash_shifts", "free", null, null, "", "Pilot partner", null));
      case "tech-park" -> List.of(new G("menu_languages", "legacy", null, null, "", "Kept from before add-ons started", null));
      default -> List.of();
    };
    for (G g : grants) {
      java.time.OffsetDateTime end = g.months() != null ? java.time.OffsetDateTime.now().plusMonths(g.months())
          : g.freeDays() != null ? java.time.OffsetDateTime.now().plusDays(g.freeDays()) : null;
      jdbc.sql("""
          INSERT INTO feature_grants (id, tenant_id, feature, kind, ends_at, grace_ends_at, months, amount_cents, reference, note, created_by)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'platform@courthub.test')""")
          .params(UUID.randomUUID(), tenantId, g.feature(), g.kind(), end, "paid".equals(g.kind()) ? end.plusDays(3) : null,
              g.months(), g.amount(), g.reference(), g.note()).update();
    }
    if ("metro-mall".equals(slug)) {
      UUID pay = UUID.randomUUID();
      jdbc.sql("""
          INSERT INTO addon_payments (id, tenant_id, feature, months, amount_cents, currency, via, link_id, link_url, note, created_by, expires_at)
          VALUES (?, ?, 'white_label', 12, 1499000, 'INR', 'link', ?, ?, 'Yearly price, 2 months free', 'platform@courthub.test', now() + interval '7 days')""")
          .params(pay, tenantId, "mock_plink_" + pay.toString().substring(0, 12), "/staff/billing?pay=" + pay).update();
    }
    if ("tech-park".equals(slug)) {
      jdbc.sql("INSERT INTO feature_requests (id, tenant_id, feature, requested_by) VALUES (?, ?, 'kiosk', 'admin@techpark.test')")
          .params(UUID.randomUUID(), tenantId).update();
    }
  }

  /**
   * Telugu / Tamil / Hindi / Kannada names for the demo menus. Applied once per demo business: only while it has
   * no menu languages chosen, and only to items that have no translations yet (owners' own edits are never replaced).
   */
  private void translateDemoMenus() {
    com.fasterxml.jackson.databind.JsonNode data;
    try (var in = getClass().getResourceAsStream("/seed/demo-menu-translations.json")) {
      data = new com.fasterxml.jackson.databind.ObjectMapper().readTree(in);
    } catch (java.io.IOException e) {
      throw new IllegalStateException(e);
    }
    var langs = data.get("languages").fields();
    while (langs.hasNext()) {
      var e = langs.next();
      List<String> codes = new ArrayList<>();
      e.getValue().forEach(c -> codes.add(c.asText()));
      int changed = jdbc.sql("UPDATE tenants SET menu_languages = ? WHERE slug = ? AND menu_languages = ''")
          .params(String.join(",", codes), e.getKey()).update();
      if (changed == 0) continue;
      record Row(UUID id, String name) {}
      for (Row r : jdbc.sql("SELECT mi.id, mi.name FROM menu_items mi JOIN tenants t ON t.id = mi.tenant_id WHERE t.slug = ? AND mi.translations = '{}'::jsonb")
          .param(e.getKey()).query(Row.class).list()) {
        var names = data.get("names").get(r.name());
        if (names == null) continue;
        var tr = new java.util.LinkedHashMap<String, Object>();
        for (String c : codes) if (names.has(c)) tr.put(c, Map.of("name", names.get(c).asText()));
        jdbc.sql("UPDATE menu_items SET translations = ?::jsonb WHERE id = ?")
            .params(com.courthub.menu.MenuLanguages.checkTranslations(tr), r.id()).update();
      }
      log.info("Demo menu translations added for {} ({})", e.getKey(), codes);
    }
  }

  /** Completed past orders so dashboards have data. */
  private void history(TenantRow t, int count) {
    List<UUID> items = jdbc.sql("SELECT id FROM menu_items WHERE tenant_id = ? ORDER BY created_at, name").param(t.id()).query(UUID.class).list();
    String[] names = {"Asha", "Ravi", "Meera", "John", "Fatima", "Karan", "Neha", "Arjun", "Priya", "Sam"};
    for (int k = 0; k < count; k++) {
      List<Map<String, Object>> lines = new ArrayList<>();
      lines.add(Map.of("itemId", items.get((k * 7) % items.size()).toString(), "qty", 1 + (k % 4 == 0 ? 1 : 0)));
      if (k % 2 == 1) lines.add(Map.of("itemId", items.get((k * 3 + 1) % items.size()).toString(), "qty", 1));
      var order = orders.placeOrder(t, Map.of("customerName", names[k % names.length], "paymentMethod", k % 3 == 0 ? "card" : "upi",
          "items", lines), List.of("upi", "card", "cash"));
      OffsetDateTime at = OffsetDateTime.now().minusMinutes((long) ((k * 4.3 + 0.5) * 60));
      jdbc.sql("UPDATE orders SET created_at = ?, payment_status = 'paid', payment_provider = 'mock', payment_ref = ?, paid_at = ? WHERE id = ?")
          .params(at, "mock_pay_seed_" + k, at, order.id()).update();
      jdbc.sql("UPDATE order_tickets SET status = 'collected', updated_at = ? WHERE order_id = ?").params(at, order.id()).update();
    }
  }

  private boolean exists(String sql, Object param) {
    return !jdbc.sql(sql).param(param).query().listOfRows().isEmpty();
  }

  private void user(UUID tenantId, UUID stallId, String email, String name, String hash, String role) {
    jdbc.sql("""
        INSERT INTO users (id, tenant_id, stall_id, email, name, password_hash, role, email_verified_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, now())""")
        .params(UUID.randomUUID(), tenantId, stallId, email, name, hash, role).update();
  }
}
