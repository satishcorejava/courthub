package com.courthub.web;

import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import org.springframework.web.filter.OncePerRequestFilter;

/**
 * Only the Express gateway may call the backend: every request must carry the shared X-Internal-Key.
 * This stops anyone who reaches the backend port directly from skipping the gateway's sessions, rate limits
 * and security headers.
 */
public class InternalKeyFilter extends OncePerRequestFilter {
  private final byte[] key;

  public InternalKeyFilter(String key) {
    this.key = key.getBytes(StandardCharsets.UTF_8);
  }

  @Override
  protected void doFilterInternal(HttpServletRequest req, HttpServletResponse res, FilterChain chain) throws ServletException, IOException {
    // Every request, whatever its path: a check on the path could be passed by writing the same path another way.
    String given = req.getHeader("X-Internal-Key");
    if (given == null || !MessageDigest.isEqual(key, given.getBytes(StandardCharsets.UTF_8))) {
      refuse(res, 403, "{\"error\":\"Forbidden\",\"code\":\"INTERNAL_ONLY\"}");
      return;
    }
    chain.doFilter(req, res);
  }

  static void refuse(HttpServletResponse res, int status, String json) throws IOException {
    res.setStatus(status);
    res.setContentType("application/json");
    res.getWriter().write(json);
  }

  @Override
  protected boolean shouldNotFilterAsyncDispatch() {
    return true;
  }
}
