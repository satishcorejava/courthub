package com.courthub.auth;

import com.courthub.config.AppProperties;
import com.nimbusds.jose.jwk.source.ImmutableSecret;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.UUID;
import javax.crypto.SecretKey;
import javax.crypto.spec.SecretKeySpec;
import org.springframework.security.oauth2.jose.jws.MacAlgorithm;
import org.springframework.security.oauth2.jwt.JwsHeader;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.security.oauth2.jwt.JwtClaimsSet;
import org.springframework.security.oauth2.jwt.JwtDecoder;
import org.springframework.security.oauth2.jwt.JwtEncoder;
import org.springframework.security.oauth2.jwt.JwtEncoderParameters;
import org.springframework.security.oauth2.jwt.JwtException;
import org.springframework.security.oauth2.jwt.NimbusJwtDecoder;
import org.springframework.security.oauth2.jwt.NimbusJwtEncoder;
import org.springframework.stereotype.Service;

/**
 * Session tokens. The Express gateway keeps the token in an HttpOnly cookie and sends it back as a Bearer token.
 * "v" is the user's token version: changing or resetting a password bumps it, which ends every other session.
 * "mfa" is when the person last confirmed it was them in this session (epoch seconds): with two-factor, or with their
 * password if they have not set two-factor up. Platform owner
 * sessions last at most {@link #PLATFORM_HOURS} hours (and end after 30 idle minutes; see AuthFilter).
 */
@Service
public class JwtService {
  private final JwtEncoder encoder;
  private final JwtDecoder decoder;
  private final int sessionHours;

  public static final int PLATFORM_HOURS = 8;

  /** sessionId stays the same when a session's token is renewed, so signing out ends all of them. */
  public record Claims(UUID userId, int version, Long confirmedAt, String sessionId) {}

  public JwtService(AppProperties props) {
    byte[] secret = props.jwtSecret().getBytes(StandardCharsets.UTF_8);
    if (secret.length < 32) throw new IllegalStateException("JWT_SECRET must be at least 32 characters");
    SecretKey key = new SecretKeySpec(secret, "HmacSHA256");
    this.encoder = new NimbusJwtEncoder(new ImmutableSecret<>(key));
    this.decoder = NimbusJwtDecoder.withSecretKey(key).macAlgorithm(MacAlgorithm.HS256).build();
    this.sessionHours = props.sessionHours();
  }

  public String issue(UserRow user, Long confirmedAt) {
    return issue(user, confirmedAt, null);
  }

  /** A session; {@code confirmedAt} is when they last confirmed it was them; {@code sessionId} is given when renewing one. */
  public String issue(UserRow user, Long confirmedAt, String sessionId) {
    Instant now = Instant.now();
    JwtClaimsSet.Builder b = JwtClaimsSet.builder()
        .issuer("courthub")
        .id(sessionId == null || sessionId.isEmpty() ? UUID.randomUUID().toString() : sessionId)
        .subject(user.id().toString())
        .claim("v", user.tokenVersion() == null ? 0 : user.tokenVersion())
        .issuedAt(now)
        .expiresAt(now.plus(hours(user), ChronoUnit.HOURS));
    if (confirmedAt != null) b.claim("mfa", confirmedAt);
    JwtClaimsSet claims = b.build();
    return encoder.encode(JwtEncoderParameters.from(JwsHeader.with(MacAlgorithm.HS256).build(), claims)).getTokenValue();
  }

  /** Returns the claims of a valid, unexpired token, or null. */
  public Claims verify(String token) {
    try {
      Jwt jwt = decoder.decode(token);
      Object v = jwt.getClaim("v");
      Object mfa = jwt.getClaim("mfa");
      return new Claims(UUID.fromString(jwt.getSubject()), v instanceof Number n ? n.intValue() : 0, mfa instanceof Number m ? m.longValue() : null,
          jwt.getId() == null ? "" : jwt.getId());
    } catch (JwtException | IllegalArgumentException e) {
      return null;
    }
  }

  private int hours(UserRow user) {
    return "platform_admin".equals(user.role()) ? Math.min(PLATFORM_HOURS, sessionHours) : sessionHours;
  }

  public int sessionSeconds() {
    return sessionHours * 3600;
  }

  public int sessionSeconds(UserRow user) {
    return hours(user) * 3600;
  }
}
