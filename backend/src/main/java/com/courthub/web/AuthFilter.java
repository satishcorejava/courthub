package com.courthub.web;

import com.courthub.auth.Auth;
import com.courthub.auth.JwtService;
import com.courthub.auth.UserRow;
import com.courthub.common.ApiException;
import com.courthub.tenant.TenantRow;
import com.courthub.tenant.TenantService;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.web.filter.OncePerRequestFilter;

/**
 * Works out who is calling. The user is loaded fresh on every request, so deactivating a user, suspending a
 * business or changing a password takes effect immediately. A missing or invalid token just means "anonymous";
 * endpoints that need a user call {@link Auth#require}.
 */
public class AuthFilter extends OncePerRequestFilter {
  private final JwtService jwt;
  private final JdbcClient jdbc;
  private final TenantService tenants;

  public AuthFilter(JwtService jwt, JdbcClient jdbc, TenantService tenants) {
    this.jwt = jwt;
    this.jdbc = jdbc;
    this.tenants = tenants;
  }

  @Override
  protected void doFilterInternal(HttpServletRequest req, HttpServletResponse res, FilterChain chain) throws ServletException, IOException {
    // The gateway passes the browser's Host, so a business's own web address shows only that business.
    String host = req.getHeader("X-Site-Host");
    TenantRow site = null;
    if (host != null) {
      site = tenants.byDomain(host.replaceFirst(":\\d+$", "")).orElse(null);
      req.setAttribute(Auth.SITE_ATTR, site);
    }

    String header = req.getHeader("Authorization");
    if (header != null && header.startsWith("Bearer ")) {
      JwtService.Claims claims = jwt.verify(header.substring(7));
      UserRow user = claims == null ? null
          : jdbc.sql("""
              SELECT * FROM users u WHERE id = ? AND is_active
              AND NOT EXISTS (SELECT 1 FROM ended_sessions e WHERE e.id = ?)""").params(claims.userId(), claims.sessionId()).query(UserRow.class).optional().orElse(null);
      boolean current = user != null && claims.version() == (user.tokenVersion() == null ? 0 : user.tokenVersion());
      boolean sameSite = current && (site == null || site.id().equals(user.tenantId()));
      if (sameSite && "platform_admin".equals(user.role()) && !platformActive(user, claims)) {
        req.setAttribute(Auth.ERROR_ATTR, new ApiException(401, "You were signed out after 30 minutes without activity. Please sign in again.", "UNAUTHENTICATED"));
        res.setHeader("X-Session-Ended", "1");
      } else if (sameSite) {
        TenantRow tenant = user.tenantId() == null ? null : tenants.byId(user.tenantId()).orElse(null);
        if (user.tenantId() != null && (tenant == null || !tenant.active())) {
          req.setAttribute(Auth.ERROR_ATTR, new ApiException(403,
              "This food court account is suspended. Contact the platform administrator.", "SUSPENDED"));
        } else {
          req.setAttribute(Auth.USER_ATTR, new Auth.CurrentUser(user, tenant));
          req.setAttribute(Auth.SESSION_ATTR, claims.sessionId());
          if (claims.confirmedAt() != null) req.setAttribute(Auth.CONFIRMED_AT_ATTR, claims.confirmedAt());
        }
      } else if (claims != null && user != null && !current) {
        req.setAttribute(Auth.ERROR_ATTR, new ApiException(401, "Your password was changed. Please sign in again.", "UNAUTHENTICATED"));
      }
    }
    chain.doFilter(req, res);
  }

  public static final int PLATFORM_IDLE_MINUTES = 30;

  /**
   * Platform owner sessions end after 30 minutes without a request. Each request counts as activity (stored at most
   * once a minute). Sessions are started with last_seen_at set, so a new sign-in is never idle.
   */
  private boolean platformActive(UserRow user, JwtService.Claims claims) {
    java.time.OffsetDateTime seen = jdbc.sql("SELECT last_seen_at FROM users WHERE id = ?").param(user.id())
        .query(java.time.OffsetDateTime.class).optional().orElse(null);
    java.time.OffsetDateTime now = java.time.OffsetDateTime.now();
    if (seen == null || seen.isBefore(now.minusMinutes(PLATFORM_IDLE_MINUTES))) return false;
    if (seen.isBefore(now.minusMinutes(1))) jdbc.sql("UPDATE users SET last_seen_at = now() WHERE id = ?").param(user.id()).update();
    return true;
  }

  @Override
  protected boolean shouldNotFilterAsyncDispatch() {
    return true;
  }
}
