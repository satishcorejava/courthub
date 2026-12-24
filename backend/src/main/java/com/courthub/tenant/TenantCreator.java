package com.courthub.tenant;

import com.courthub.auth.UserRow;
import com.courthub.common.ApiException;
import com.courthub.common.Check;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.regex.Pattern;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/** Creates a business and its owner account. Used by platform onboarding and self-service sign-up. */
@Service
public class TenantCreator {
  private static final Pattern SLUG = Pattern.compile("^[a-z0-9]+(-[a-z0-9]+)*$");
  // Web addresses that would clash with the app's own pages or look official.
  private static final Set<String> RESERVED = Set.of("admin", "api", "app", "www", "platform", "signup", "sign-up", "login", "staff",
      "board", "courthub", "support", "help", "billing", "static", "assets", "mail", "test", "demo", "root", "system", "c", "console");

  private final JdbcClient jdbc;
  private final PasswordEncoder passwords;

  public TenantCreator(JdbcClient jdbc, PasswordEncoder passwords) {
    this.jdbc = jdbc;
    this.passwords = passwords;
  }

  public record Created(TenantRow tenant, UserRow user) {}

  public String checkSlug(Object raw) {
    String slug = Check.str(raw, "Web address", 40).toLowerCase();
    if (slug.length() < 3 || !SLUG.matcher(slug).matches()) throw ApiException.bad("Web address must be 3-40 lowercase letters, numbers and dashes");
    if (RESERVED.contains(slug)) throw ApiException.conflict("That web address is reserved. Please choose another.", "SLUG_TAKEN");
    if (!jdbc.sql("SELECT 1 FROM tenants WHERE slug = ?").param(slug).query().listOfRows().isEmpty()) {
      throw ApiException.conflict("That web address is taken", "SLUG_TAKEN");
    }
    return slug;
  }

  @Transactional
  public Created create(Map<String, Object> b, String source, int trialDays) {
    String name = Check.name(b.get("name"), "Business name", 80);
    String slug = checkSlug(b.get("slug"));
    List<String> planIds = jdbc.sql("SELECT id FROM plans" + ("self".equals(source) ? " WHERE on_sale" : "")).query(String.class).list();
    String planId = Check.oneOf(b.get("planId"), "Plan", planIds);
    String type = Check.oneOf(b.getOrDefault("businessType", "food_court"), "Business type", List.of("food_court", "restaurant"));
    String location = Check.str(b.get("location"), "Location", 120, true);
    String email = Check.email(b.get("adminEmail"));
    String adminName = Check.name(b.get("adminName"), "Your name", 80);
    // The platform can leave the password out: the owner is emailed a link to choose their own (see PlatformController).
    boolean invite = "platform".equals(source) && (b.get("adminPassword") == null || "".equals(b.get("adminPassword")));
    String hash = passwords.encode(invite ? UUID.randomUUID() + "-unusable"
        : com.courthub.auth.PasswordPolicy.check(b.get("adminPassword"), "court_admin", email));
    if (!jdbc.sql("SELECT 1 FROM users WHERE lower(email) = ?").param(email).query().listOfRows().isEmpty()) {
      throw ApiException.conflict("That email is already registered. Sign in instead.", "EMAIL_TAKEN");
    }
    UUID tenantId = UUID.randomUUID(), userId = UUID.randomUUID();
    OffsetDateTime trialEnds = trialDays > 0 ? OffsetDateTime.now().plusDays(trialDays) : null;
    jdbc.sql("""
        INSERT INTO tenants (id, slug, name, location, plan_id, business_type, trial_ends_at, signup_source, billing_status, billing_updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, now())""")
        .params(tenantId, slug, name, location, planId, type, trialEnds, source, trialEnds != null ? "trialing" : "manual").update();
    jdbc.sql("INSERT INTO users (id, tenant_id, email, name, password_hash, role) VALUES (?, ?, ?, ?, ?, 'court_admin')")
        .params(userId, tenantId, email, adminName, hash).update();
    // A standalone restaurant starts with one kitchen, so it can add its menu straight away.
    if (type.equals("restaurant")) {
      jdbc.sql("INSERT INTO stalls (id, tenant_id, name, emoji) VALUES (?, ?, 'Kitchen', '🍳')").params(UUID.randomUUID(), tenantId).update();
    }
    return new Created(
        jdbc.sql("SELECT * FROM tenants WHERE id = ?").param(tenantId).query(TenantRow.class).single(),
        jdbc.sql("SELECT * FROM users WHERE id = ?").param(userId).query(UserRow.class).single());
  }
}
