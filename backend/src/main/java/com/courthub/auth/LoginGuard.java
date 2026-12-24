package com.courthub.auth;

import static com.courthub.common.Rows.obj;

import com.courthub.common.ApiException;
import com.courthub.email.Mailer;
import java.time.OffsetDateTime;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;

/**
 * Per-account lockout: wrong passwords or two-factor codes in a row (five for platform owners, ten for everyone else)
 * lock signing in for 15 minutes and email the person. This holds however many addresses the guesses come from; the
 * gateway also limits each address.
 */
@Service
public class LoginGuard {
  public static final int LOCK_AFTER = 5, LOCK_AFTER_BUSINESS = 10, LOCK_MINUTES = 15;
  private final JdbcClient jdbc;
  private final Mailer mailer;

  public LoginGuard(JdbcClient jdbc, Mailer mailer) {
    this.jdbc = jdbc;
    this.mailer = mailer;
  }

  static String time(OffsetDateTime t) {
    return t.atZoneSameInstant(ZoneId.of("Asia/Kolkata")).format(DateTimeFormatter.ofPattern("h:mm a"));
  }

  /** Locked until, if signing in to this account is locked now. */
  public OffsetDateTime lockedUntil(UserRow u) {
    OffsetDateTime until = jdbc.sql("SELECT locked_until FROM users WHERE id = ?").param(u.id()).query(OffsetDateTime.class).optional().orElse(null);
    return until != null && until.isAfter(OffsetDateTime.now()) ? until : null;
  }

  public ApiException lockedError(OffsetDateTime until) {
    return new ApiException(429, "Too many wrong attempts. Signing in to this account is locked until " + time(until)
        + ". You can reset your password to get in now.", "ACCOUNT_LOCKED");
  }

  public void checkNotLocked(UserRow u) {
    OffsetDateTime until = lockedUntil(u);
    if (until != null) throw lockedError(until);
  }

  /** A wrong password or code. Too many in a row lock the account for 15 minutes and emails its owner. */
  public void failed(UserRow u) {
    int n = jdbc.sql("UPDATE users SET failed_logins = failed_logins + 1 WHERE id = ? RETURNING failed_logins").param(u.id()).query(Integer.class).single();
    int most = "platform_admin".equals(u.role()) ? LOCK_AFTER : LOCK_AFTER_BUSINESS;
    if (n < most) return;
    OffsetDateTime until = OffsetDateTime.now().plusMinutes(LOCK_MINUTES);
    jdbc.sql("UPDATE users SET failed_logins = 0, locked_until = ? WHERE id = ?").params(until, u.id()).update();
    mailer.send("account_locked", u.email(), obj("name", u.name(), "attempts", most, "minutes", LOCK_MINUTES, "until", time(until)), u.tenantId(), null);
  }

  /** Fully signed in: clears the count and records the time (also the start of platform idle time). */
  public void succeeded(UserRow u) {
    jdbc.sql("UPDATE users SET failed_logins = 0, locked_until = NULL, last_login_at = now(), last_seen_at = now() WHERE id = ?").param(u.id()).update();
  }
}
