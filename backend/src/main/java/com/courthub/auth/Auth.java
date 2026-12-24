package com.courthub.auth;

import com.courthub.common.ApiException;
import com.courthub.tenant.TenantRow;
import jakarta.servlet.http.HttpServletRequest;
import java.util.Arrays;

/** Who is calling. Set on each request by {@link com.courthub.web.AuthFilter}. */
public final class Auth {
  private Auth() {}

  public static final String USER_ATTR = "courthub.user";
  public static final String ERROR_ATTR = "courthub.authError";
  public static final String SITE_ATTR = "courthub.siteTenant";
  public static final String CONFIRMED_AT_ATTR = "courthub.confirmedAt";
  public static final String SESSION_ATTR = "courthub.sessionId";
  /** Platform changes, and a business's payment and manager changes, need "it's you" confirmed within this many minutes. */
  public static final int FRESH_MINUTES = 15;

  public record CurrentUser(UserRow user, TenantRow tenant) {
    public boolean is(String role) {
      return role.equals(user.role());
    }
  }

  public static CurrentUser optional(HttpServletRequest req) {
    return (CurrentUser) req.getAttribute(USER_ATTR);
  }

  /** The signed-in user, who must have one of the given roles. */
  public static CurrentUser require(HttpServletRequest req, String... roles) {
    if (req.getAttribute(ERROR_ATTR) instanceof ApiException e) throw e;
    CurrentUser u = optional(req);
    if (u == null) throw ApiException.unauthenticated();
    if (roles.length > 0 && Arrays.stream(roles).noneMatch(u::is)) throw ApiException.forbidden();
    if (u.is("platform_admin") && Arrays.asList(roles).contains("platform_admin")) platformChecks(req, u);
    return u;
  }

  /**
   * Platform owners must have two-factor set up, must have used it to start this session, and must have confirmed it
   * in the last 15 minutes to change anything (any write under /api/platform, except previews).
   */
  private static void platformChecks(HttpServletRequest req, CurrentUser u) {
    if (u.user().mfaEnabledAt() == null) {
      throw new ApiException(403, "Set up two-factor sign-in first. Platform owners need it.", "MFA_SETUP_REQUIRED");
    }
    Long at = confirmedAt(req);
    if (at == null) throw new ApiException(401, "Please sign in again with your second step.", "UNAUTHENTICATED");
    boolean write = !"GET".equals(req.getMethod()) && !"HEAD".equals(req.getMethod());
    // The path of the endpoint that matched, not the address as it was typed (which can be written in many ways).
    String path = String.valueOf(req.getAttribute(org.springframework.web.servlet.HandlerMapping.BEST_MATCHING_PATTERN_ATTRIBUTE));
    if (write && path.startsWith("/api/platform/") && !path.endsWith("/preview") && !fresh(req)) {
      throw new ApiException(403, "Confirm it's you to make this change.", "REAUTH_REQUIRED");
    }
  }

  /** When this person last confirmed it was them in this session (epoch seconds), or null. */
  public static Long confirmedAt(HttpServletRequest req) {
    return req.getAttribute(CONFIRMED_AT_ATTR) instanceof Long l ? l : null;
  }

  public static boolean fresh(HttpServletRequest req) {
    Long at = confirmedAt(req);
    return at != null && java.time.Instant.now().getEpochSecond() - at <= FRESH_MINUTES * 60L;
  }

  /** This session's id, kept when its token is renewed. */
  public static String sessionId(HttpServletRequest req) {
    return req.getAttribute(SESSION_ATTR) instanceof String s ? s : "";
  }

  /**
   * For changes that could lock the real owner out or move their money (sign-in methods, payment details, managers):
   * signed in or confirmed in the last 15 minutes, so a till left unlocked or a stolen session is not enough.
   */
  public static void requireFresh(HttpServletRequest req) {
    if (!fresh(req)) throw new ApiException(403, "Confirm it's you to make this change.", "REAUTH_REQUIRED");
  }

  /** On a business's own web address, the business that address belongs to; otherwise null. */
  public static TenantRow site(HttpServletRequest req) {
    return (TenantRow) req.getAttribute(SITE_ATTR);
  }
}
