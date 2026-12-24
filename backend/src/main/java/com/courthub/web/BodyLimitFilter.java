package com.courthub.web;

import jakarta.servlet.FilterChain;
import jakarta.servlet.ReadListener;
import jakarta.servlet.ServletException;
import jakarta.servlet.ServletInputStream;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletRequestWrapper;
import jakarta.servlet.http.HttpServletResponse;
import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import org.springframework.web.filter.OncePerRequestFilter;

/**
 * Refuses very large request bodies before they are read into memory: 1 MB (enough for a photo), 256 KB for payment
 * webhooks, which anyone can call. A body sent without its length is counted as it is read.
 */
public class BodyLimitFilter extends OncePerRequestFilter {
  static final int MAX = 1_048_576, MAX_WEBHOOK = 262_144;
  private static final String TOO_LARGE = "{\"error\":\"That is too large to send\",\"code\":\"TOO_LARGE\"}";

  @Override
  protected void doFilterInternal(HttpServletRequest req, HttpServletResponse res, FilterChain chain) throws ServletException, IOException {
    int max = req.getRequestURI().startsWith("/api/webhooks/") ? MAX_WEBHOOK : MAX;
    if (req.getContentLengthLong() > max) {
      InternalKeyFilter.refuse(res, 413, TOO_LARGE);
      return;
    }
    chain.doFilter(req.getContentLengthLong() >= 0 ? req : new Counted(req, max), res);
  }

  @Override
  protected boolean shouldNotFilterAsyncDispatch() {
    return true;
  }

  private static final class Counted extends HttpServletRequestWrapper {
    private final int max;
    private ServletInputStream stream;

    Counted(HttpServletRequest req, int max) {
      super(req);
      this.max = max;
    }

    @Override
    public ServletInputStream getInputStream() throws IOException {
      if (stream == null) stream = new Limited(super.getInputStream(), max);
      return stream;
    }

    @Override
    public BufferedReader getReader() throws IOException {
      return new BufferedReader(new InputStreamReader(getInputStream(), StandardCharsets.UTF_8));
    }
  }

  private static final class Limited extends ServletInputStream {
    private final ServletInputStream in;
    private long left;

    Limited(ServletInputStream in, long max) {
      this.in = in;
      this.left = max;
    }

    private int count(int n) throws IOException {
      left -= n;
      if (left < 0) throw new IOException("The request body is too large");
      return n;
    }

    @Override
    public int read() throws IOException {
      int b = in.read();
      if (b >= 0) count(1);
      return b;
    }

    @Override
    public int read(byte[] b, int off, int len) throws IOException {
      int n = in.read(b, off, len);
      return n > 0 ? count(n) : n;
    }

    @Override
    public boolean isFinished() {
      return in.isFinished();
    }

    @Override
    public boolean isReady() {
      return in.isReady();
    }

    @Override
    public void setReadListener(ReadListener l) {
      in.setReadListener(l);
    }
  }
}
