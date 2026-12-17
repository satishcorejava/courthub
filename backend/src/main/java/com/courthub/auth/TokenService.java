package com.courthub.auth;

import com.courthub.common.ApiException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.SecureRandom;
import java.time.Duration;
import java.time.OffsetDateTime;
import java.util.Base64;
import java.util.HexFormat;
import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;

/** One-time links in emails (confirm email, reset or set password). Only a SHA-256 hash of each token is stored. */
@Service
public class TokenService {
  private static final SecureRandom RANDOM = new SecureRandom();
  private final JdbcClient jdbc;

  public TokenService(JdbcClient jdbc) {
    this.jdbc = jdbc;
  }

  record TokenRow(UUID id, UUID userId, OffsetDateTime expiresAt, OffsetDateTime usedAt) {}

  static String hash(String raw) {
    try {
      return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(raw.getBytes(StandardCharsets.UTF_8)));
    } catch (NoSuchAlgorithmException e) {
      throw new IllegalStateException(e);
    }
  }

  /** Creates a token; returns the raw value for the email link. */
  public String create(UUID userId, String purpose, Duration ttl) {
    byte[] b = new byte[32];
    RANDOM.nextBytes(b);
    String raw = Base64.getUrlEncoder().withoutPadding().encodeToString(b);
    jdbc.sql("INSERT INTO auth_tokens (id, user_id, purpose, token_hash, expires_at) VALUES (?, ?, ?, ?, ?)")
        .params(UUID.randomUUID(), userId, purpose, hash(raw), OffsetDateTime.now().plus(ttl)).update();
    return raw;
  }

  /** Whose valid, unused token this is, without using it up (so a refused password does not spend the link). */
  public UserRow peek(Object raw, String purpose) {
    ApiException bad = new ApiException(400, "This link is invalid or has expired. Please ask for a new one.", "BAD_TOKEN");
    if (!(raw instanceof String s) || s.isEmpty() || s.length() > 200) throw bad;
    TokenRow t = jdbc.sql("SELECT id, user_id, expires_at, used_at FROM auth_tokens WHERE token_hash = ? AND purpose = ?")
        .params(hash(s), purpose).query(TokenRow.class).optional().orElseThrow(() -> bad);
    if (t.usedAt() != null || t.expiresAt().isBefore(OffsetDateTime.now())) throw bad;
    return jdbc.sql("SELECT * FROM users WHERE id = ? AND is_active").param(t.userId()).query(UserRow.class).optional().orElseThrow(() -> bad);
  }

  /** Uses a token up (exactly once, even if two requests race) and returns its user. */
  public UserRow consume(Object raw, String purpose) {
    ApiException bad = new ApiException(400, "This link is invalid or has expired. Please ask for a new one.", "BAD_TOKEN");
    if (!(raw instanceof String s) || s.isEmpty() || s.length() > 200) throw bad;
    TokenRow t = jdbc.sql("SELECT id, user_id, expires_at, used_at FROM auth_tokens WHERE token_hash = ? AND purpose = ?")
        .params(hash(s), purpose).query(TokenRow.class).optional().orElseThrow(() -> bad);
    if (t.usedAt() != null || t.expiresAt().isBefore(OffsetDateTime.now())) throw bad;
    UserRow user = jdbc.sql("SELECT * FROM users WHERE id = ? AND is_active").param(t.userId()).query(UserRow.class).optional().orElseThrow(() -> bad);
    int changed = jdbc.sql("UPDATE auth_tokens SET used_at = now() WHERE id = ? AND used_at IS NULL").param(t.id()).update();
    if (changed == 0) throw new ApiException(400, "This link has already been used. Please ask for a new one.", "BAD_TOKEN");
    return user;
  }

  public void revoke(UUID userId, String purpose) {
    jdbc.sql("UPDATE auth_tokens SET used_at = now() WHERE user_id = ? AND purpose = ? AND used_at IS NULL").params(userId, purpose).update();
  }
}
