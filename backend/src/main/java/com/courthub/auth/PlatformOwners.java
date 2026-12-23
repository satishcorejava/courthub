package com.courthub.auth;

import static com.courthub.common.Rows.camel;
import static com.courthub.common.Rows.obj;

import com.courthub.common.ApiException;
import com.courthub.common.Check;
import com.courthub.email.Mailer;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Platform owners: one account per person, each invited by email to choose their own password (no password is ever
 * sent or stored by whoever invites them). The last active owner can never be switched off. Every addition and
 * removal is emailed to all the other owners.
 */
@Service
public class PlatformOwners {
  public static final Duration INVITE_TTL = Duration.ofHours(24);
  private final JdbcClient jdbc;
  private final PasswordEncoder passwords;
  private final TokenService tokens;
  private final Mailer mailer;
  private final TwoFactor twoFactor;
  private final com.courthub.billing.PlatformLog log;

  public PlatformOwners(JdbcClient jdbc, PasswordEncoder passwords, TokenService tokens, Mailer mailer, TwoFactor twoFactor,
                        com.courthub.billing.PlatformLog log) {
    this.log = log;
    this.twoFactor = twoFactor;
    this.jdbc = jdbc;
    this.passwords = passwords;
    this.tokens = tokens;
    this.mailer = mailer;
  }

  public List<Map<String, Object>> list() {
    return camel(jdbc.sql("""
        SELECT id, name, email, is_active, email_verified_at IS NULL AS invited, last_login_at, invited_by, created_at,
               locked_until > now() AS locked, mfa_enabled_at IS NOT NULL AS mfa,
               (SELECT COUNT(*) FROM user_passkeys p WHERE p.user_id = users.id) AS passkeys, totp_secret IS NOT NULL AS totp
        FROM users WHERE role = 'platform_admin' ORDER BY is_active DESC, created_at""").query().listOfRows());
  }

  public int activeCount() {
    return jdbc.sql("SELECT COUNT(*) FROM users WHERE role = 'platform_admin' AND is_active").query(Integer.class).single();
  }

  /** A password nobody knows, for an account whose owner has not chosen one yet. */
  String unusableHash() {
    return passwords.encode(UUID.randomUUID() + "-" + UUID.randomUUID() + "-unusable");
  }

  /** Adds a platform owner and emails them a link to choose their own password. */
  @Transactional
  public UUID invite(Object nameIn, Object emailIn, String by) {
    String email = Check.email(emailIn);
    String name = Check.str(nameIn, "Name", 80).trim();
    if (name.isEmpty()) throw ApiException.bad("Enter their name");
    if (!jdbc.sql("SELECT 1 FROM users WHERE lower(email) = ?").param(email).query().listOfRows().isEmpty()) {
      throw ApiException.conflict("That email already has a CourtHub account. Platform owners need an email of their own.", "EMAIL_TAKEN");
    }
    UUID id = UUID.randomUUID();
    jdbc.sql("INSERT INTO users (id, email, name, password_hash, role, invited_by) VALUES (?, ?, ?, ?, 'platform_admin', ?)")
        .params(id, email, name, unusableHash(), by).update();
    sendInvite(id, by);
    tellOthers(id, name + " (" + email + ")", "was added as a platform owner", by);
    return id;
  }

  /** Emails (again) the set-password link; any earlier link stops working. */
  public void sendInvite(UUID id, String by) {
    var u = owner(id);
    tokens.revoke(u.id(), "reset_password");
    String token = tokens.create(u.id(), "reset_password", INVITE_TTL);
    mailer.send("platform_invite", u.email(), obj("name", u.name(), "invitedBy", by, "hours", INVITE_TTL.toHours(), "link", mailer.link("reset/" + token)), null, null);
  }

  public void resend(UUID id, String by) {
    var u = owner(id);
    if (u.emailVerifiedAt() != null) throw ApiException.conflict(u.name() + " has already chosen a password. They can use Forgot password.", "ALREADY_SET");
    if (!Boolean.TRUE.equals(u.isActive())) throw ApiException.conflict("Switch them on first", "INACTIVE");
    sendInvite(id, by);
  }

  /** Switches an owner off (signed out everywhere at once) or back on. Never yourself, never the last one. */
  @Transactional
  public void setActive(UUID id, boolean active, UserRow me) {
    var u = owner(id);
    if (Boolean.valueOf(active).equals(u.isActive())) return;
    if (!active) {
      if (u.id().equals(me.id())) throw ApiException.conflict("You cannot switch off your own account. Ask another platform owner.", "SELF");
      if (activeCount() <= 1) throw ApiException.conflict("There must always be at least one platform owner", "LAST_OWNER");
      jdbc.sql("UPDATE users SET is_active = FALSE, token_version = token_version + 1 WHERE id = ?").param(id).update();
      tokens.revoke(id, "reset_password");
    } else {
      jdbc.sql("UPDATE users SET is_active = TRUE, failed_logins = 0, locked_until = NULL WHERE id = ?").param(id).update();
    }
    tellOthers(id, u.name() + " (" + u.email() + ")", active ? "was switched back on as a platform owner" : "was switched off as a platform owner", me.email());
  }

  /**
   * Another owner lost their passkeys and authenticator and recovery codes: removes them all and signs them out; they
   * set two-factor up again at their next sign-in. Not for yourself (use your own settings).
   */
  @Transactional
  public void resetTwoFactor(UUID id, UserRow me) {
    var u = owner(id);
    if (u.id().equals(me.id())) throw ApiException.conflict("Change your own two-factor methods under Your sign-in", "SELF");
    twoFactor.clear(id);
    mailer.send("two_factor_changed", u.email(), obj("name", u.name(), "what", me.name() + " (" + me.email()
        + ") reset your two-factor sign-in. Set it up again the next time you sign in", "at", java.time.OffsetDateTime.now()), null, null);
    tellOthers(id, u.name() + " (" + u.email() + ")", "had their two-factor sign-in reset", me.email());
  }

  private UserRow owner(UUID id) {
    return jdbc.sql("SELECT * FROM users WHERE id = ? AND role = 'platform_admin'").param(id).query(UserRow.class).optional()
        .orElseThrow(() -> ApiException.notFound("Platform owner"));
  }

  /** Logs a change to the team and emails every other active platform owner about it. */
  public void tellOthers(UUID about, String who, String what, String by) {
    log.add("team", about.toString(), who + " " + what, by);
    record O(String email, String name) {}
    for (O o : jdbc.sql("SELECT email, name FROM users WHERE role = 'platform_admin' AND is_active AND id <> ?").param(about).query(O.class).list()) {
      mailer.send("platform_owner_changed", o.email(), obj("name", o.name(), "who", who, "what", what, "by", by, "link", mailer.link("console/team")), null, null);
    }
  }
}
