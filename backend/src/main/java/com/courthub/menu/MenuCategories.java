package com.courthub.menu;

import com.courthub.common.ApiException;
import com.courthub.common.Check;
import com.courthub.common.Rows;
import com.courthub.tenant.TenantRow;
import com.fasterxml.jackson.databind.JsonNode;
import java.time.ZoneId;
import java.time.ZonedDateTime;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.Set;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Menu categories: how the menu is grouped for guests and staff (Starters, Mains, Combos…). They are separate from
 * kitchen stations/stalls, which decide which kitchen cooks an item. A restaurant's categories are for the whole business;
 * a food court's belong to one stall each. A category can be marked sold out for the day: its items cannot be ordered.
 */
@Service
public class MenuCategories {
  private final JdbcClient jdbc;

  private com.courthub.billing.Limits limits;

  public MenuCategories(JdbcClient jdbc) {
    this.jdbc = jdbc;
  }

  @org.springframework.beans.factory.annotation.Autowired
  void setLimits(com.courthub.billing.Limits limits) {
    this.limits = limits;
  }

  public record Category(UUID id, UUID tenantId, UUID stallId, String name, String emoji, Integer sort, Boolean isAvailable) {}

  static boolean foodCourt(TenantRow t) {
    return !"restaurant".equals(t.businessType());
  }

  /** The categories of a menu, in order; translations only for the languages the business offers (null: all). */
  public List<Map<String, Object>> forMenu(UUID tenantId, List<String> langs) {
    List<Map<String, Object>> rows = Rows.camel(jdbc.sql("""
        SELECT c.id, c.stall_id, c.name, c.emoji, c.translations, c.sort, c.is_available, c.channels, c.hours, c.color,
               (c.image IS NOT NULL) AS has_image, c.image_version
        FROM menu_categories c LEFT JOIN stalls s ON s.id = c.stall_id
        WHERE c.tenant_id = ? AND NOT c.archived AND (s.id IS NULL OR NOT s.archived)
        ORDER BY c.sort, c.created_at, c.id""").param(tenantId).query().listOfRows());
    for (Map<String, Object> c : rows) {
      c.put("imageUrl", Boolean.TRUE.equals(c.remove("hasImage")) ? "/api/public/categories/" + c.get("id") + "/image?v=" + c.remove("imageVersion") : null);
      c.remove("imageVersion");
    }
    if (langs != null) {
      for (Map<String, Object> c : rows) {
        JsonNode all = (JsonNode) c.get("translations");
        Map<String, Object> offered = new LinkedHashMap<>();
        for (String l : langs) if (all != null && all.has(l)) offered.put(l, all.get(l));
        c.put("translations", offered);
      }
    }
    return rows;
  }

  /** A menu as one screen sees it: its categories, and the ones whose items it must leave out. */
  public record View(List<Map<String, Object>> categories, Set<UUID> hidden, List<UUID> popular) {
    /** Leaves out the items of hidden categories. */
    public <M extends Map<String, Object>> List<M> items(List<M> items) {
      items.removeIf(i -> hidden.contains(i.get("categoryId")));
      return items;
    }

    /**
     * The categories, with the Popular section first when there is one: {id: "popular", auto: true, itemIds}. It lists only
     * items on this menu that can be ordered now (its items stay in their own sections too). Call after items().
     */
    public List<Map<String, Object>> categories(List<? extends Map<String, Object>> items) {
      if (popular.isEmpty()) return categories;
      Map<Object, Map<String, Object>> byId = new LinkedHashMap<>();
      for (Map<String, Object> i : items) byId.put(i.get("id"), i);
      List<Object> ids = new ArrayList<>();
      for (UUID id : popular) {
        Map<String, Object> i = byId.get(id);
        if (i != null && Boolean.TRUE.equals(i.get("isAvailable"))) ids.add(id);
      }
      if (ids.size() < POPULAR_MIN) return categories;
      List<Map<String, Object>> out = new ArrayList<>();
      Map<String, Object> p = new LinkedHashMap<>();
      p.put("id", "popular");
      p.put("auto", true);
      p.put("name", "Popular");
      p.put("emoji", "🔥");
      p.put("isAvailable", true);
      p.put("openNow", true);
      p.put("itemIds", ids);
      out.add(p);
      out.addAll(categories);
      return out;
    }
  }

  /**
   * The menu's categories for one channel (online, kiosk, table, counter). Categories not offered there are left out.
   * Outside its hours a category is left out for guests; staff still get it, with openNow false, so they can sell it
   * on request. Every category says whether it is being served now.
   */
  public View view(TenantRow t, List<String> langs, String channel, boolean staff) {
    ZonedDateTime now = ZonedDateTime.now(zone(t.id()));
    View v = rules(t, langs, channel, staff, now);
    // Guests also get the automatic "Popular" section first: the top sellers they can order right now.
    if (!staff && popularOn(t.id()) && smart(t.id())) {
      List<UUID> top = popular(t.id(), now.toLocalDate());
      if (!top.isEmpty()) v = new View(v.categories(), v.hidden(), top);
    }
    return v;
  }

  // ---------------------------------------------------------------- the automatic "Popular" section

  /** How many top sellers the Popular section shows, and the fewest that make it worth showing. */
  static final int POPULAR_MAX = 8;
  static final int POPULAR_MIN = 3;
  static final int POPULAR_DAYS = 14;

  private record Cached(java.time.LocalDate day, List<UUID> ids) {}
  private final java.util.concurrent.ConcurrentHashMap<UUID, Cached> popularCache = new java.util.concurrent.ConcurrentHashMap<>();

  /**
   * The business's best sellers over the last 14 days (paid orders, by quantity), worked out once a day so the section
   * stays the same all day. Empty when fewer than three items have sold more than once.
   */
  public List<UUID> popular(UUID tenantId, java.time.LocalDate today) {
    Cached c = popularCache.get(tenantId);
    if (c != null && c.day().equals(today)) return c.ids();
    List<UUID> ids = jdbc.sql("""
        SELECT l.menu_item_id FROM order_lines l
        JOIN order_tickets tk ON tk.id = l.ticket_id JOIN orders o ON o.id = tk.order_id
        JOIN menu_items mi ON mi.id = l.menu_item_id AND NOT mi.archived
        WHERE o.tenant_id = ? AND o.payment_status = 'paid' AND NOT tk.held AND o.created_at >= now() - make_interval(days => ?)
        GROUP BY l.menu_item_id HAVING SUM(l.qty) >= 2
        ORDER BY SUM(l.qty) DESC, COUNT(DISTINCT o.id) DESC, l.menu_item_id LIMIT ?""")
        .params(tenantId, POPULAR_DAYS, POPULAR_MAX).query(UUID.class).list();
    if (ids.size() < POPULAR_MIN) ids = List.of();
    popularCache.put(tenantId, new Cached(today, ids));
    return ids;
  }

  /** Hours, channels and the Popular section are the Smart menu add-on; without it every category shows everywhere, all day. */
  public boolean smart(UUID tenantId) {
    return Boolean.TRUE.equals(jdbc.sql("SELECT has_feature(?, 'smart_menu')").param(tenantId).query(Boolean.class).single());
  }

  public boolean popularOn(UUID tenantId) {
    return jdbc.sql("SELECT popular_category FROM tenants WHERE id = ?").param(tenantId).query(Boolean.class).optional().orElse(false);
  }

  /** The owner turns the Popular section on or off; turning it on works it out afresh. */
  public void setPopular(TenantRow t, Object raw) {
    jdbc.sql("UPDATE tenants SET popular_category = ? WHERE id = ?").params(Check.bool(raw, "Popular"), t.id()).update();
    popularCache.remove(t.id());
  }

  private View rules(TenantRow t, List<String> langs, String channel, boolean staff, ZonedDateTime now) {
    List<Map<String, Object>> out = new ArrayList<>();
    Set<UUID> hidden = new HashSet<>();
    boolean smart = smart(t.id());
    for (Map<String, Object> c : forMenu(t.id(), langs)) {
      JsonNode channels = (JsonNode) c.remove("channels");
      boolean here = !smart || channels == null || has(channels, channel);
      boolean open = !smart || CategoryRules.openAt(CategoryRules.parse((JsonNode) c.get("hours")), now);
      c.put("openNow", open);
      if (!here || (!open && !staff)) hidden.add((UUID) c.get("id"));
      else out.add(c);
    }
    return new View(out, hidden, List.of());
  }

  private static boolean has(JsonNode arr, String v) {
    for (JsonNode n : arr) if (v.equals(n.asText())) return true;
    return false;
  }

  /** The business's time zone (set under bookings; India by default). */
  public ZoneId zone(UUID tenantId) {
    String tz = jdbc.sql("SELECT time_zone FROM tenants WHERE id = ?").param(tenantId).query(String.class).optional().orElse(null);
    try {
      return ZoneId.of(tz == null || tz.isBlank() ? "Asia/Kolkata" : tz);
    } catch (java.time.DateTimeException e) {
      return ZoneId.of("Asia/Kolkata");
    }
  }

  record Rule(String name, String channels, String hours) {}

  /**
   * Why an item of this category cannot be ordered on this channel right now (null: it can). Staff may sell
   * outside a category's hours, never on a channel it is not offered on.
   */
  public String refusal(TenantRow t, UUID categoryId, String itemName, String channel, boolean staff) {
    if (categoryId == null || !smart(t.id())) return null;
    Rule r = jdbc.sql("SELECT name, channels::text AS channels, hours::text AS hours FROM menu_categories WHERE id = ? AND NOT archived")
        .param(categoryId).query(Rule.class).optional().orElse(null);
    if (r == null) return null;
    try {
      var json = new com.fasterxml.jackson.databind.ObjectMapper();
      if (!has(json.readTree(r.channels()), channel)) return itemName + " is not on this menu";
      if (staff) return null;
      var h = CategoryRules.parse(r.hours() == null ? null : json.readTree(r.hours()));
      if (!CategoryRules.openAt(h, ZonedDateTime.now(zone(t.id())))) return itemName + " is served " + CategoryRules.describe(h) + " only";
    } catch (com.fasterxml.jackson.core.JsonProcessingException e) {
      throw new IllegalStateException(e);
    }
    return null;
  }

  public Category own(TenantRow t, Object rawId) {
    UUID id = rawId == null ? null : parse(String.valueOf(rawId));
    Category c = id == null ? null : jdbc.sql("""
        SELECT id, tenant_id, stall_id, name, emoji, sort, is_available FROM menu_categories WHERE id = ? AND tenant_id = ? AND NOT archived""")
        .params(id, t.id()).query(Category.class).optional().orElse(null);
    if (c == null) throw ApiException.notFound("Category");
    return c;
  }

  /** The category an item of this stall may go into: given by the owner, or the stall's first one (made if there is none). */
  public UUID forItem(TenantRow t, Object rawCategoryId, UUID stallId) {
    if (rawCategoryId != null && !"".equals(rawCategoryId)) {
      Category c = own(t, rawCategoryId);
      if (c.stallId() != null && !c.stallId().equals(stallId)) {
        throw ApiException.bad("“" + c.name() + "” belongs to another stall. Choose one of this stall's categories.");
      }
      return c.id();
    }
    return defaultFor(t.id(), stallId, foodCourt(t));
  }

  /** The stall's first category (a restaurant's category named like the station), made if there is none. */
  private UUID defaultFor(UUID tenantId, UUID stallId, boolean perStall) {
    UUID found = jdbc.sql("""
        SELECT c.id FROM menu_categories c WHERE c.tenant_id = ? AND NOT c.archived
          AND (c.stall_id = ? OR (c.stall_id IS NULL AND c.name = (SELECT name FROM stalls WHERE id = ?)))
        ORDER BY (c.stall_id IS NULL), c.sort LIMIT 1""").params(tenantId, stallId, stallId).query(UUID.class).optional().orElse(null);
    if (found != null) return found;
    record Stall(String name, String emoji) {}
    Stall s = jdbc.sql("SELECT name, emoji FROM stalls WHERE id = ?").param(stallId).query(Stall.class).single();
    return insert(tenantId, perStall ? stallId : null, s.name(), s.emoji(), "{}");
  }

  /**
   * Items without a category (added before categories existed, or by the demo seeder) go into their stall's category,
   * in item-number order, so nothing is ever missing from a menu.
   */
  @org.springframework.context.event.EventListener(org.springframework.boot.context.event.ApplicationReadyEvent.class)
  @Transactional
  public void fillMissing() {
    record Need(UUID tenantId, UUID stallId, String businessType) {}
    List<Need> needs = jdbc.sql("""
        SELECT DISTINCT mi.tenant_id, mi.stall_id, t.business_type FROM menu_items mi JOIN tenants t ON t.id = mi.tenant_id
        JOIN stalls s ON s.id = mi.stall_id WHERE mi.category_id IS NULL AND NOT mi.archived AND NOT s.archived""").query(Need.class).list();
    for (Need n : needs) {
      UUID cat = defaultFor(n.tenantId(), n.stallId(), !"restaurant".equals(n.businessType()));
      int sort = nextItemSort(cat);
      for (UUID item : jdbc.sql("SELECT id FROM menu_items WHERE stall_id = ? AND category_id IS NULL AND NOT archived ORDER BY code NULLS LAST, created_at, id")
          .param(n.stallId()).query(UUID.class).list()) {
        jdbc.sql("UPDATE menu_items SET category_id = ?, sort = ? WHERE id = ?").params(cat, sort++, item).update();
      }
    }
  }

  private UUID insert(UUID tenantId, UUID stallId, String name, String emoji, String translations) {
    UUID id = UUID.randomUUID();
    int sort = jdbc.sql("SELECT COALESCE(MAX(sort), 0) + 1 FROM menu_categories WHERE tenant_id = ? AND NOT archived").param(tenantId)
        .query(Integer.class).single();
    jdbc.sql("INSERT INTO menu_categories (id, tenant_id, stall_id, name, emoji, translations, sort) VALUES (?, ?, ?, ?, ?, ?::jsonb, ?)")
        .params(id, tenantId, stallId, name, emoji, translations, sort).update();
    return id;
  }

  /** Next position for an item at the end of a category. */
  public int nextItemSort(UUID categoryId) {
    return jdbc.sql("SELECT COALESCE(MAX(sort), 0) + 1 FROM menu_items WHERE category_id = ? AND NOT archived").param(categoryId)
        .query(Integer.class).single();
  }

  // ---------------------------------------------------------------- the owner's Categories screen

  /** Every category with its items (lightweight), for arranging the menu. */
  public Map<String, Object> overview(TenantRow t) {
    List<Map<String, Object>> cats = forMenu(t.id(), null);
    List<Map<String, Object>> items = Rows.camel(jdbc.sql("""
        SELECT mi.id, mi.name, mi.code, mi.stall_id, mi.category_id, mi.sort, mi.is_available, mi.is_veg, mi.price_cents
        FROM menu_items mi JOIN stalls s ON s.id = mi.stall_id
        WHERE mi.tenant_id = ? AND NOT mi.archived AND NOT s.archived ORDER BY mi.sort, mi.code NULLS LAST, mi.name""")
        .param(t.id()).query().listOfRows());
    boolean on = popularOn(t.id());
    List<UUID> top = popular(t.id(), java.time.LocalDate.now(zone(t.id())));
    return Map.of("categories", cats, "items", items, "perStall", foodCourt(t), "timeZone", zone(t.id()).getId(), "smart", smart(t.id()),
        "popular", Map.of("enabled", on, "itemIds", top, "days", POPULAR_DAYS, "min", POPULAR_MIN));
  }

  public UUID create(TenantRow t, Map<String, Object> b) {
    UUID stallId = null;
    if (foodCourt(t)) {
      stallId = parse(Check.str(b.get("stallId"), "Stall", 64));
      boolean ok = stallId != null && jdbc.sql("SELECT COUNT(*) FROM stalls WHERE id = ? AND tenant_id = ? AND NOT archived")
          .params(stallId, t.id()).query(Integer.class).single() > 0;
      if (!ok) throw ApiException.bad("Choose the stall this category belongs to");
    }
    String name = Check.str(b.get("name"), "Category name", 40).trim();
    if (name.isEmpty()) throw ApiException.bad("Enter a category name");
    duplicate(t, stallId, name, null);
    if (count(t) >= 60) throw ApiException.bad("At most 60 categories");
    return insert(t.id(), stallId, name, emoji(b.get("emoji")), MenuLanguages.checkTranslations(b.get("translations")));
  }

  public void edit(TenantRow t, Category c, Map<String, Object> b) {
    if (b.containsKey("name")) {
      String name = Check.str(b.get("name"), "Category name", 40).trim();
      if (name.isEmpty()) throw ApiException.bad("Enter a category name");
      duplicate(t, c.stallId(), name, c.id());
      jdbc.sql("UPDATE menu_categories SET name = ? WHERE id = ?").params(name, c.id()).update();
    }
    if (b.containsKey("emoji")) jdbc.sql("UPDATE menu_categories SET emoji = ? WHERE id = ?").params(emoji(b.get("emoji")), c.id()).update();
    if (b.containsKey("translations")) {
      jdbc.sql("UPDATE menu_categories SET translations = ?::jsonb WHERE id = ?").params(MenuLanguages.checkTranslations(b.get("translations")), c.id()).update();
    }
    if (b.containsKey("isAvailable")) {
      jdbc.sql("UPDATE menu_categories SET is_available = ? WHERE id = ?").params(Check.bool(b.get("isAvailable"), "isAvailable"), c.id()).update();
    }
    var json = new com.fasterxml.jackson.databind.ObjectMapper();
    try {
      if (b.containsKey("channels")) {
        jdbc.sql("UPDATE menu_categories SET channels = ?::jsonb WHERE id = ?")
            .params(json.writeValueAsString(CategoryRules.checkChannels(b.get("channels"))), c.id()).update();
      }
      if (b.containsKey("hours")) {
        var h = CategoryRules.checkHours(b.get("hours"));
        jdbc.sql("UPDATE menu_categories SET hours = ?::jsonb WHERE id = ?").params(h == null ? null : json.writeValueAsString(h), c.id()).update();
      }
    } catch (com.fasterxml.jackson.core.JsonProcessingException e) {
      throw new IllegalStateException(e);
    }
    if (b.containsKey("color")) {
      Object raw = b.get("color");
      String color = raw == null || "".equals(raw) ? null : String.valueOf(raw).toLowerCase();
      if (color != null && !color.matches("#[0-9a-f]{6}")) throw ApiException.bad("Colours look like #ea580c");
      jdbc.sql("UPDATE menu_categories SET color = ? WHERE id = ?").params(color, c.id()).update();
    }
  }

  /** The category's photo (a data: URL, checked like item photos), or null to remove it. */
  public void setImage(Category c, Object raw) {
    if (raw == null) {
      jdbc.sql("UPDATE menu_categories SET image = NULL, image_type = '', image_version = image_version + 1 WHERE id = ?").param(c.id()).update();
      return;
    }
    ItemImages.Image img = ItemImages.decode(raw);
    jdbc.sql("UPDATE menu_categories SET image = ?, image_type = ?, image_version = image_version + 1 WHERE id = ?")
        .params(img.bytes(), img.type(), c.id()).update();
  }

  /**
   * A whole category from a template in one go: {name, emoji, stallId (the kitchen station/stall its items go to),
   * items: [{name, priceCents, isVeg, description}]}. Each item gets the next number in that station's series.
   * Nothing is made unless all of it can be.
   */
  @Transactional
  public UUID fromTemplate(TenantRow t, Map<String, Object> b, ItemCodes codes) {
    UUID stallId = parse(Check.str(b.get("stallId"), "Kitchen station", 64));
    boolean ok = stallId != null && jdbc.sql("SELECT COUNT(*) FROM stalls WHERE id = ? AND tenant_id = ? AND NOT archived")
        .params(stallId, t.id()).query(Integer.class).single() > 0;
    if (!ok) throw ApiException.bad("Choose the kitchen station that makes these items");
    if (!(b.get("items") instanceof List<?> raw) || raw.isEmpty()) throw ApiException.bad("Keep at least one item");
    if (raw.size() > 40) throw ApiException.bad("At most 40 items at a time");
    if (limits != null) limits.check(t, "items", raw.size());
    UUID cat = create(t, b);
    int sort = 1;
    java.util.Set<String> names = new java.util.HashSet<>();
    for (Object o : raw) {
      if (!(o instanceof Map<?, ?> m)) throw ApiException.bad("Invalid item");
      String name = Check.str(m.get("name"), "Item name", 80).trim();
      if (name.isEmpty()) throw ApiException.bad("Every item needs a name");
      if (!names.add(name.toLowerCase())) throw ApiException.bad(name + " is in the list twice");
      if (m.get("priceCents") == null || "".equals(m.get("priceCents"))) throw ApiException.bad("Enter a price for " + name);
      jdbc.sql("""
          INSERT INTO menu_items (id, tenant_id, stall_id, name, description, price_cents, is_veg, code, category_id, sort)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""")
          .params(UUID.randomUUID(), t.id(), stallId, name, Check.str(m.get("description"), "Description", 200, true),
              Check.longInt(m.get("priceCents"), "Price of " + name, 0, 10_000_000), m.get("isVeg") == null || Check.bool(m.get("isVeg"), "isVeg"),
              codes.next(t.id(), stallId), cat, sort++)
          .update();
    }
    return cat;
  }

  /** Only an empty category can be deleted, so no item is ever left off the menu by accident. */
  public void delete(Category c) {
    int items = jdbc.sql("SELECT COUNT(*) FROM menu_items WHERE category_id = ? AND NOT archived").param(c.id()).query(Integer.class).single();
    if (items > 0) throw ApiException.conflict("“" + c.name() + "” still has " + items + " item(s). Move them to another category first.", "HAS_ITEMS");
    jdbc.sql("UPDATE menu_items SET category_id = NULL WHERE category_id = ?").param(c.id()).update(); // archived items
    jdbc.sql("UPDATE menu_categories SET archived = TRUE WHERE id = ?").param(c.id()).update();
  }

  /** The order of the categories: ids, first to last; categories not listed keep their place after them. */
  @Transactional
  public void order(TenantRow t, Object rawIds) {
    List<UUID> ids = ids(rawIds, "categories");
    List<UUID> mine = jdbc.sql("SELECT id FROM menu_categories WHERE tenant_id = ? AND NOT archived ORDER BY sort, created_at, id")
        .param(t.id()).query(UUID.class).list();
    if (!mine.containsAll(ids)) throw ApiException.notFound("Category");
    List<UUID> all = new ArrayList<>(ids);
    for (UUID m : mine) if (!all.contains(m)) all.add(m);
    for (int i = 0; i < all.size(); i++) jdbc.sql("UPDATE menu_categories SET sort = ? WHERE id = ?").params(i + 1, all.get(i)).update();
  }

  /** The order of the items in a category: ids, first to last (all of them must be in it). */
  @Transactional
  public void orderItems(Category c, Object rawIds) {
    List<UUID> ids = ids(rawIds, "items");
    List<UUID> in = jdbc.sql("SELECT id FROM menu_items WHERE category_id = ? AND NOT archived ORDER BY sort, code NULLS LAST, id")
        .param(c.id()).query(UUID.class).list();
    if (!in.containsAll(ids)) throw ApiException.bad("Those items are not all in “" + c.name() + "”");
    List<UUID> all = new ArrayList<>(ids);
    for (UUID m : in) if (!all.contains(m)) all.add(m);
    for (int i = 0; i < all.size(); i++) jdbc.sql("UPDATE menu_items SET sort = ? WHERE id = ?").params(i + 1, all.get(i)).update();
  }

  /** Moves items (one or many) to the end of another category. */
  @Transactional
  public int move(TenantRow t, Object rawItemIds, Category to) {
    List<UUID> ids = ids(rawItemIds, "items");
    record It(UUID id, UUID stallId, String name) {}
    int sort = nextItemSort(to.id());
    for (UUID id : ids) {
      It it = jdbc.sql("SELECT id, stall_id, name FROM menu_items WHERE id = ? AND tenant_id = ? AND NOT archived").params(id, t.id())
          .query(It.class).optional().orElseThrow(() -> ApiException.notFound("Item"));
      if (to.stallId() != null && !to.stallId().equals(it.stallId())) {
        throw ApiException.bad(it.name() + " is from another stall, so it cannot go into “" + to.name() + "”");
      }
      jdbc.sql("UPDATE menu_items SET category_id = ?, sort = ? WHERE id = ? AND category_id IS DISTINCT FROM ?")
          .params(to.id(), sort++, id, to.id()).update();
    }
    return ids.size();
  }

  // ---------------------------------------------------------------- helpers

  private int count(TenantRow t) {
    return jdbc.sql("SELECT COUNT(*) FROM menu_categories WHERE tenant_id = ? AND NOT archived").param(t.id()).query(Integer.class).single();
  }

  private void duplicate(TenantRow t, UUID stallId, String name, UUID except) {
    boolean taken = jdbc.sql("""
        SELECT COUNT(*) FROM menu_categories WHERE tenant_id = ? AND NOT archived AND lower(name) = lower(?)
          AND stall_id IS NOT DISTINCT FROM ? AND id IS DISTINCT FROM ?""").params(t.id(), name, stallId, except).query(Integer.class).single() > 0;
    if (taken) throw ApiException.conflict("There is already a category called “" + name + "”", "DUPLICATE");
  }

  private static String emoji(Object raw) {
    return raw == null ? "" : Check.str(raw, "Icon", 16, true).trim();
  }

  private static List<UUID> ids(Object raw, String what) {
    if (!(raw instanceof List<?> list)) throw ApiException.bad("Send the " + what + " as a list");
    if (list.size() > 500) throw ApiException.bad("Too many " + what);
    List<UUID> out = new ArrayList<>();
    for (Object o : list) {
      UUID u = o == null ? null : parse(String.valueOf(o));
      if (u == null) throw ApiException.notFound(what.substring(0, 1).toUpperCase() + what.substring(1, what.length() - 1));
      if (!out.contains(u)) out.add(u);
    }
    return out;
  }

  private static UUID parse(String s) {
    try {
      return UUID.fromString(s);
    } catch (IllegalArgumentException e) {
      return null;
    }
  }
}
