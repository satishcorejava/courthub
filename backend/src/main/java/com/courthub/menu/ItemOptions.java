package com.courthub.menu;

import com.courthub.common.ApiException;
import com.courthub.common.Check;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Collectors;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;

/**
 * Sizes and add-ons for menu items. A group says how many of its choices a customer picks (min..max: "Size" 1..1,
 * "Extras" 0..3); a choice adds its price to the item. Orders send the chosen choice ids; prices come from here.
 */
@Service
public class ItemOptions {
  private final JdbcClient jdbc;

  public ItemOptions(JdbcClient jdbc) {
    this.jdbc = jdbc;
  }

  public record Choice(UUID id, UUID groupId, String name, Long priceCents, Boolean isAvailable, Integer sort) {}

  public record Group(UUID id, UUID itemId, String name, Integer minChoices, Integer maxChoices, Integer sort) {}

  /** An item's groups with their choices, for menus and the editor. */
  public List<Map<String, Object>> forItem(UUID itemId) {
    return attachTo(List.of(itemId)).getOrDefault(itemId, List.of());
  }

  /** Groups (with choices) for many items at once: itemId → groups. Items without options are left out. */
  public Map<UUID, List<Map<String, Object>>> attachTo(List<UUID> itemIds) {
    Map<UUID, List<Map<String, Object>>> out = new LinkedHashMap<>();
    if (itemIds.isEmpty()) return out;
    String in = itemIds.stream().map(x -> "?").collect(Collectors.joining(","));
    List<Group> groups = jdbc.sql("SELECT id, item_id, name, min_choices, max_choices, sort FROM item_option_groups WHERE item_id IN (" + in + ") ORDER BY sort, name")
        .params(new ArrayList<Object>(itemIds)).query(Group.class).list();
    if (groups.isEmpty()) return out;
    String gin = groups.stream().map(x -> "?").collect(Collectors.joining(","));
    List<Choice> choices = jdbc.sql("SELECT id, group_id, name, price_cents, is_available, sort FROM item_option_choices WHERE group_id IN (" + gin + ") ORDER BY sort, name")
        .params(new ArrayList<Object>(groups.stream().map(Group::id).toList())).query(Choice.class).list();
    for (Group g : groups) {
      Map<String, Object> m = new LinkedHashMap<>();
      m.put("id", g.id());
      m.put("name", g.name());
      m.put("min", g.minChoices());
      m.put("max", g.maxChoices());
      m.put("choices", choices.stream().filter(c -> c.groupId().equals(g.id())).map(c -> {
        Map<String, Object> cm = new LinkedHashMap<>();
        cm.put("id", c.id());
        cm.put("name", c.name());
        cm.put("priceCents", c.priceCents());
        cm.put("isAvailable", c.isAvailable());
        return cm;
      }).toList());
      out.computeIfAbsent(g.itemId(), k -> new ArrayList<>()).add(m);
    }
    return out;
  }

  /** Adds "options" to each menu row (a map with "id") that has any. */
  public void decorate(List<Map<String, Object>> items) {
    Map<UUID, List<Map<String, Object>>> by = attachTo(items.stream().map(i -> (UUID) i.get("id")).toList());
    for (Map<String, Object> i : items) {
      List<Map<String, Object>> g = by.get((UUID) i.get("id"));
      if (g != null) i.put("options", g);
    }
  }

  /** What a cart line's choices add up to, and how they read on the bill ("Large · Extra cheese"). */
  public record Picked(long extraCents, String label, String key) {}

  /** Checks a line's choices against the item's groups (counts, availability) and prices them. */
  public Picked pick(UUID itemId, String itemName, Object rawChoices) {
    List<UUID> chosen = new ArrayList<>();
    if (rawChoices instanceof List<?> l) {
      if (l.size() > 40) throw ApiException.bad("Too many options");
      for (Object o : l) {
        try {
          chosen.add(UUID.fromString(String.valueOf(o)));
        } catch (IllegalArgumentException e) {
          throw unavailable(itemName);
        }
      }
    } else if (rawChoices != null) {
      throw ApiException.bad("Options must be a list");
    }
    if (new HashSet<>(chosen).size() != chosen.size()) throw ApiException.bad("An option was picked twice");
    List<Group> groups = jdbc.sql("SELECT id, item_id, name, min_choices, max_choices, sort FROM item_option_groups WHERE item_id = ? ORDER BY sort, name")
        .param(itemId).query(Group.class).list();
    if (groups.isEmpty()) {
      if (!chosen.isEmpty()) throw unavailable(itemName);
      return new Picked(0, "", "");
    }
    List<Choice> all = jdbc.sql("""
        SELECT c.id, c.group_id, c.name, c.price_cents, c.is_available, c.sort FROM item_option_choices c
        JOIN item_option_groups g ON g.id = c.group_id WHERE g.item_id = ? ORDER BY g.sort, g.name, c.sort, c.name""")
        .param(itemId).query(Choice.class).list();
    Set<UUID> want = new HashSet<>(chosen);
    List<Choice> picked = all.stream().filter(c -> want.contains(c.id())).toList();
    if (picked.size() != want.size()) throw unavailable(itemName); // a choice was removed from the menu
    for (Choice c : picked) {
      if (!c.isAvailable()) throw new ApiException(409, c.name() + " is sold out for " + itemName, "ITEM_UNAVAILABLE");
    }
    for (Group g : groups) {
      long n = picked.stream().filter(c -> c.groupId().equals(g.id())).count();
      if (n < g.minChoices()) {
        throw ApiException.bad(g.minChoices() == 1 ? "Choose a " + g.name().toLowerCase() + " for " + itemName
            : "Choose at least " + g.minChoices() + " " + g.name().toLowerCase() + " for " + itemName);
      }
      if (n > g.maxChoices()) throw ApiException.bad("Choose at most " + g.maxChoices() + " " + g.name().toLowerCase() + " for " + itemName);
    }
    long extra = picked.stream().mapToLong(Choice::priceCents).sum();
    String label = picked.stream().map(Choice::name).collect(Collectors.joining(" · "));
    String key = picked.stream().map(c -> c.id().toString()).sorted().collect(Collectors.joining(","));
    return new Picked(extra, label, key);
  }

  private static ApiException unavailable(String itemName) {
    return new ApiException(409, "The options for " + itemName + " have changed. Please choose again.", "ITEM_UNAVAILABLE");
  }

  /**
   * Replaces an item's groups and choices with the editor's version. Ids that are kept stay the same (carts that hold
   * them keep working); groups and choices left out are removed.
   */
  public void save(UUID tenantId, UUID itemId, Object raw) {
    if (!(raw instanceof List<?> groups)) throw ApiException.bad("Options are missing");
    if (groups.size() > 10) throw ApiException.bad("At most 10 option groups per item");
    Set<UUID> keepGroups = new HashSet<>();
    Set<UUID> keepChoices = new HashSet<>();
    List<UUID> existingGroups = jdbc.sql("SELECT id FROM item_option_groups WHERE item_id = ?").param(itemId).query(UUID.class).list();
    List<UUID> existingChoices = jdbc.sql("SELECT c.id FROM item_option_choices c JOIN item_option_groups g ON g.id = c.group_id WHERE g.item_id = ?")
        .param(itemId).query(UUID.class).list();
    int gs = 0;
    for (Object go : groups) {
      if (!(go instanceof Map<?, ?> g)) throw ApiException.bad("Invalid option group");
      String name = Check.str(g.get("name"), "Group name", 40).trim();
      if (name.isBlank()) throw ApiException.bad("Give each option group a name, like Size or Extras");
      int min = Check.integer(g.get("min") == null ? 0 : g.get("min"), "Least choices", 0, 20);
      int max = Check.integer(g.get("max") == null ? 1 : g.get("max"), "Most choices", 1, 20);
      if (min > max) throw ApiException.bad(name + ": the least number of choices is more than the most");
      if (!(g.get("choices") instanceof List<?> cl) || cl.isEmpty()) throw ApiException.bad(name + ": add at least one choice");
      if (cl.size() > 30) throw ApiException.bad(name + ": at most 30 choices");
      if (min > cl.size()) throw ApiException.bad(name + ": needs at least " + min + " choices");
      UUID gid = known(g.get("id"), existingGroups);
      if (gid == null) {
        gid = UUID.randomUUID();
        jdbc.sql("INSERT INTO item_option_groups (id, tenant_id, item_id, name, min_choices, max_choices, sort) VALUES (?, ?, ?, ?, ?, ?, ?)")
            .params(gid, tenantId, itemId, name, min, max, gs).update();
      } else {
        jdbc.sql("UPDATE item_option_groups SET name = ?, min_choices = ?, max_choices = ?, sort = ? WHERE id = ?").params(name, min, max, gs, gid).update();
      }
      keepGroups.add(gid);
      gs++;
      int cs = 0;
      for (Object co : cl) {
        if (!(co instanceof Map<?, ?> c)) throw ApiException.bad("Invalid option");
        String cname = Check.str(c.get("name"), "Option name", 60).trim();
        if (cname.isBlank()) throw ApiException.bad(name + ": every choice needs a name");
        long price = c.get("priceCents") == null || "".equals(c.get("priceCents")) ? 0 : Check.longInt(c.get("priceCents"), "Option price", 0, 10_000_000);
        boolean avail = c.get("isAvailable") == null || Check.bool(c.get("isAvailable"), "Available");
        UUID cid = known(c.get("id"), existingChoices);
        if (cid == null) {
          cid = UUID.randomUUID();
          jdbc.sql("INSERT INTO item_option_choices (id, group_id, name, price_cents, is_available, sort) VALUES (?, ?, ?, ?, ?, ?)")
              .params(cid, gid, cname, price, avail, cs).update();
        } else {
          jdbc.sql("UPDATE item_option_choices SET group_id = ?, name = ?, price_cents = ?, is_available = ?, sort = ? WHERE id = ?")
              .params(gid, cname, price, avail, cs, cid).update();
        }
        keepChoices.add(cid);
        cs++;
      }
    }
    for (UUID c : existingChoices) if (!keepChoices.contains(c)) jdbc.sql("DELETE FROM item_option_choices WHERE id = ?").param(c).update();
    for (UUID g : existingGroups) if (!keepGroups.contains(g)) jdbc.sql("DELETE FROM item_option_groups WHERE id = ?").param(g).update();
  }

  private static UUID known(Object raw, List<UUID> existing) {
    if (raw == null || "".equals(raw)) return null;
    try {
      UUID id = UUID.fromString(String.valueOf(raw));
      return existing.contains(id) ? id : null;
    } catch (IllegalArgumentException e) {
      return null;
    }
  }
}
