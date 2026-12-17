package com.courthub.menu;

import static com.courthub.common.Rows.obj;

import com.courthub.auth.Auth;
import com.courthub.common.Check;
import com.courthub.orders.OrderService;
import com.courthub.tenant.TenantRow;
import jakarta.servlet.http.HttpServletRequest;
import java.util.Map;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

/** The owner arranges the menu: categories, their order, which items go in each and in what order. */
@RestController
@RequestMapping("/api/admin/categories")
public class CategoriesController {
  private final MenuCategories categories;
  private final OrderService orders;
  private final ItemCodes codes;

  public CategoriesController(MenuCategories categories, OrderService orders, ItemCodes codes, com.courthub.billing.Features features) {
    this.features = features;
    this.categories = categories;
    this.orders = orders;
    this.codes = codes;
  }

  private final com.courthub.billing.Features features;

  private void smart(TenantRow t) {
    features.require(t, com.courthub.billing.Features.SMART_MENU);
  }

  private static TenantRow owner(HttpServletRequest req) {
    return Auth.require(req, "court_admin").tenant();
  }

  private Map<String, Object> changed(TenantRow t) {
    orders.menuChanged(t.id()); // open menus refresh
    return categories.overview(t);
  }

  @GetMapping
  public Map<String, Object> list(HttpServletRequest req) {
    return categories.overview(owner(req));
  }

  @PostMapping
  @ResponseStatus(HttpStatus.CREATED)
  public Map<String, Object> create(@RequestBody(required = false) Map<String, Object> body, HttpServletRequest req) {
    TenantRow t = owner(req);
    UUID id = categories.create(t, Check.body(body));
    Map<String, Object> out = new java.util.LinkedHashMap<>(changed(t));
    out.put("id", id);
    return out;
  }

  @PatchMapping("/{id}")
  @Transactional
  public Map<String, Object> edit(@PathVariable String id, @RequestBody(required = false) Map<String, Object> body, HttpServletRequest req) {
    TenantRow t = owner(req);
    Map<String, Object> b = Check.body(body);
    if (b.containsKey("channels") || b.containsKey("hours") || b.containsKey("color")) smart(t);
    categories.edit(t, categories.own(t, id), b);
    return changed(t);
  }

  /** {image: "data:image/jpeg;base64,…"}: the category's photo for kiosk and menu tiles. */
  @PutMapping("/{id}/image")
  public Map<String, Object> setImage(@PathVariable String id, @RequestBody(required = false) Map<String, Object> body, HttpServletRequest req) {
    TenantRow t = owner(req);
    smart(t);
    categories.setImage(categories.own(t, id), Check.body(body).get("image"));
    return changed(t);
  }

  @DeleteMapping("/{id}/image")
  public Map<String, Object> removeImage(@PathVariable String id, HttpServletRequest req) {
    TenantRow t = owner(req);
    categories.setImage(categories.own(t, id), null);
    return changed(t);
  }

  /** {name, emoji, stallId, items: [{name, priceCents, isVeg, description}]}: a category and its items from a template. */
  @PostMapping("/template")
  @ResponseStatus(HttpStatus.CREATED)
  public Map<String, Object> fromTemplate(@RequestBody(required = false) Map<String, Object> body, HttpServletRequest req) {
    TenantRow t = owner(req);
    smart(t);
    UUID id = categories.fromTemplate(t, Check.body(body), codes);
    Map<String, Object> out = new java.util.LinkedHashMap<>(changed(t));
    out.put("id", id);
    return out;
  }

  /** {enabled}: the automatic Popular section on guest menus. */
  @PutMapping("/popular")
  public Map<String, Object> popular(@RequestBody(required = false) Map<String, Object> body, HttpServletRequest req) {
    TenantRow t = owner(req);
    if (Boolean.TRUE.equals(Check.body(body).get("enabled"))) smart(t);
    categories.setPopular(t, Check.body(body).get("enabled"));
    return changed(t);
  }

  @DeleteMapping("/{id}")
  public Map<String, Object> delete(@PathVariable String id, HttpServletRequest req) {
    TenantRow t = owner(req);
    categories.delete(categories.own(t, id));
    return changed(t);
  }

  /** {ids: [category ids, first to last]} */
  @PutMapping("/order")
  public Map<String, Object> order(@RequestBody(required = false) Map<String, Object> body, HttpServletRequest req) {
    TenantRow t = owner(req);
    categories.order(t, Check.body(body).get("ids"));
    return changed(t);
  }

  /** {ids: [item ids in this category, first to last]} */
  @PutMapping("/{id}/items/order")
  public Map<String, Object> orderItems(@PathVariable String id, @RequestBody(required = false) Map<String, Object> body, HttpServletRequest req) {
    TenantRow t = owner(req);
    categories.orderItems(categories.own(t, id), Check.body(body).get("ids"));
    return changed(t);
  }

  /** {itemIds: [...]}: moves the items into this category, at its end. */
  @PostMapping("/{id}/items")
  public Map<String, Object> move(@PathVariable String id, @RequestBody(required = false) Map<String, Object> body, HttpServletRequest req) {
    TenantRow t = owner(req);
    int n = categories.move(t, Check.body(body).get("itemIds"), categories.own(t, id));
    Map<String, Object> out = new java.util.LinkedHashMap<>(changed(t));
    out.put("moved", n);
    return out;
  }
}
