package com.courthub.auth;

import com.courthub.config.AppProperties;
import com.courthub.email.Mailer;
import java.net.URI;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.ApplicationArguments;
import org.springframework.boot.ApplicationRunner;
import org.springframework.boot.SpringApplication;
import org.springframework.context.ApplicationContext;
import org.springframework.core.annotation.Order;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Component;

/**
 * Keeps the platform owner account safe from the first start:
 * <ul>
 *   <li>Demo data (whose accounts share a password written in the code) only runs on a local address. Started anywhere
 *   else with SEED_DEMO on, the server refuses to start. With demo data off, any demo account still active is switched off.</li>
 *   <li>PLATFORM_ADMIN_EMAIL creates the first platform owner, once, when there is none, and emails them a link to choose
 *   their own password. No password is ever kept in configuration.</li>
 *   <li>Break-glass: run the server once with {@code --break-glass=email} to get a 30-minute set-password link for that
 *   platform owner (creating them if needed), printed on the server's console only. It signs that account out
 *   everywhere, lifts any lockout and tells every other platform owner. Then the command exits.</li>
 * </ul>
 */
@Component
@Order(0)
public class PlatformSetup implements ApplicationRunner {
  private static final Logger log = LoggerFactory.getLogger(PlatformSetup.class);
  private final JdbcClient jdbc;
  private final PasswordEncoder passwords;
  private final PlatformOwners owners;
  private final TokenService tokens;
  private final Mailer mailer;
  @org.springframework.beans.factory.annotation.Autowired private TwoFactor twoFactor;
  private final AppProperties props;
  private final ApplicationContext ctx;
  private final String adminEmail, adminName, breakGlass, emailProvider;

  public PlatformSetup(JdbcClient jdbc, PasswordEncoder passwords, PlatformOwners owners, TokenService tokens, Mailer mailer, AppProperties props,
                       ApplicationContext ctx, @Value("${courthub.platform-admin-email:}") String adminEmail,
                       @Value("${courthub.platform-admin-name:Platform owner}") String adminName, @Value("${break-glass:}") String breakGlass) {
    this.jdbc = jdbc;
    this.passwords = passwords;
    this.owners = owners;
    this.tokens = tokens;
    this.mailer = mailer;
    this.props = props;
    this.ctx = ctx;
    this.adminEmail = adminEmail == null ? "" : adminEmail.trim().toLowerCase();
    this.adminName = adminName;
    this.breakGlass = breakGlass == null ? "" : breakGlass.trim().toLowerCase();
    this.emailProvider = props.email() == null ? "none" : props.email().provider();
    if (props.seedDemo() && this.breakGlass.isEmpty() && !isLocal(props.publicUrl())) {
      throw new IllegalStateException("SEED_DEMO is on but PUBLIC_URL (" + props.publicUrl() + ") is not a local address. Demo accounts share a "
          + "password written in the code, so they must never exist on a reachable server. Set SEED_DEMO=false.");
    }
  }

  /** localhost, 127.0.0.1, [::1], or a name ending in .localhost or .test. */
  public static boolean isLocal(String url) {
    try {
      String host = URI.create(url == null ? "" : url.trim()).getHost();
      if (host == null) return false;
      host = host.toLowerCase();
      return host.equals("localhost") || host.equals("127.0.0.1") || host.equals("[::1]") || host.equals("::1")
          || host.endsWith(".localhost") || host.endsWith(".test");
    } catch (IllegalArgumentException e) {
      return false;
    }
  }

  @Override
  public void run(ApplicationArguments args) {
    if (!breakGlass.isEmpty()) {
      int code = 1;
      try {
        System.out.println(breakGlass(breakGlass));
        code = 0;
      } catch (RuntimeException e) {
        System.out.println("\nBreak-glass refused: " + e.getMessage() + "\n");
      }
      int exit = code;
      System.exit(SpringApplication.exit(ctx, () -> exit));
      return;
    }
    if (!props.seedDemo()) switchOffDemoAccounts();
    firstOwner();
  }

  /** Demo accounts left over from a demo run, still using the public demo password. */
  void switchOffDemoAccounts() {
    record U(UUID id, String email, String passwordHash) {}
    for (U u : jdbc.sql("SELECT id, email, password_hash FROM users WHERE is_active AND lower(email) LIKE '%.test'").query(U.class).list()) {
      if (passwords.matches(com.courthub.seed.DemoSeeder.DEMO_PASSWORD, u.passwordHash())) {
        jdbc.sql("UPDATE users SET is_active = FALSE, token_version = token_version + 1 WHERE id = ?").param(u.id()).update();
        log.warn("Switched off demo account {}: it uses the public demo password and demo data is off", u.email());
      }
    }
  }

  void firstOwner() {
    int active = owners.activeCount();
    if (adminEmail.isEmpty()) {
      if (active == 0 && !props.seedDemo()) {
        log.warn("There is no platform owner yet. Set PLATFORM_ADMIN_EMAIL and restart, or run the server once with --break-glass=you@example.com");
      }
      return;
    }
    var existing = jdbc.sql("SELECT role FROM users WHERE lower(email) = ?").param(adminEmail).query(String.class).optional();
    if (existing.isPresent()) {
      if (!existing.get().equals("platform_admin")) log.warn("PLATFORM_ADMIN_EMAIL {} belongs to a business account; it was not made a platform owner", adminEmail);
      return;
    }
    if (active > 0) {
      log.info("PLATFORM_ADMIN_EMAIL ignored: platform owners already exist. Invite more from the platform console.");
      return;
    }
    UUID id = UUID.randomUUID();
    jdbc.sql("INSERT INTO users (id, email, name, password_hash, role, invited_by) VALUES (?, ?, ?, ?, 'platform_admin', 'CourtHub setup')")
        .params(id, adminEmail, adminName, owners.unusableHash()).update();
    owners.sendInvite(id, "CourtHub setup");
    log.info("First platform owner {} created; a link to choose their password has been emailed", adminEmail);
    if ("none".equals(emailProvider)) {
      log.warn("Email is off (EMAIL_PROVIDER=none), so that link cannot be delivered. Run the server once with --break-glass={} instead.", adminEmail);
    }
  }

  /** Recovery from the server itself. Returns the console message with the link. */
  public String breakGlass(String emailIn) {
    String email = com.courthub.common.Check.email(emailIn);
    record U(UUID id, String role, String name) {}
    U u = jdbc.sql("SELECT id, role, name FROM users WHERE lower(email) = ?").param(email).query(U.class).optional().orElse(null);
    if (u != null && !u.role().equals("platform_admin")) {
      throw new IllegalStateException(email + " is a business account. Break-glass only works for platform owners.");
    }
    UUID id = u != null ? u.id() : UUID.randomUUID();
    if (u == null) {
      jdbc.sql("INSERT INTO users (id, email, name, password_hash, role, invited_by) VALUES (?, ?, ?, ?, 'platform_admin', 'break-glass')")
          .params(id, email, email.split("@")[0], owners.unusableHash()).update();
    }
    jdbc.sql("UPDATE users SET is_active = TRUE, failed_logins = 0, locked_until = NULL, token_version = token_version + 1 WHERE id = ?").param(id).update();
    twoFactor.clear(id); // lost passkeys and authenticator: set up again at the next sign-in
    tokens.revoke(id, "reset_password");
    String link = mailer.link("reset/" + tokens.create(id, "reset_password", java.time.Duration.ofMinutes(30)));
    owners.tellOthers(id, email, u == null ? "was created as a platform owner with the break-glass command on the server"
        : "had their access reset with the break-glass command on the server", "the server operator");
    log.warn("Break-glass used for {}", email);
    return "\n================ CourtHub break-glass ================\n"
        + (u == null ? "Created platform owner " : "Reset access for ") + email + ". Signed out everywhere and two-factor removed (set it up again after"
        + " signing in); other platform owners have been told.\n"
        + "Open this link within 30 minutes to choose a new password (works once, do not share it):\n\n  " + link + "\n"
        + "======================================================\n";
  }
}
