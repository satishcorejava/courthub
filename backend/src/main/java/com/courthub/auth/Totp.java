package com.courthub.auth;

import java.nio.ByteBuffer;
import java.security.GeneralSecurityException;
import java.security.SecureRandom;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

/** Authenticator-app codes (RFC 6238: HMAC-SHA1, 6 digits, 30-second steps), as Google Authenticator, Authy or 1Password use. */
public final class Totp {
  private static final String B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  private static final SecureRandom RANDOM = new SecureRandom();

  private Totp() {}

  /** A new 160-bit secret in base32, as authenticator apps expect. */
  public static String newSecret() {
    byte[] b = new byte[20];
    RANDOM.nextBytes(b);
    return base32(b);
  }

  public static long step(long epochSeconds) {
    return Math.floorDiv(epochSeconds, 30);
  }

  public static String code(String secret, long step) {
    try {
      Mac mac = Mac.getInstance("HmacSHA1");
      mac.init(new SecretKeySpec(unbase32(secret), "HmacSHA1"));
      byte[] h = mac.doFinal(ByteBuffer.allocate(8).putLong(step).array());
      int o = h[h.length - 1] & 0xf;
      int bin = ((h[o] & 0x7f) << 24) | ((h[o + 1] & 0xff) << 16) | ((h[o + 2] & 0xff) << 8) | (h[o + 3] & 0xff);
      return String.format("%06d", bin % 1_000_000);
    } catch (GeneralSecurityException e) {
      throw new IllegalStateException(e);
    }
  }

  /**
   * The step a code matches, allowing one step either side for clock drift, but never one at or before {@code lastStep}
   * (so a code cannot be used twice). Returns -1 when it does not match.
   */
  public static long match(String secret, String code, long nowSeconds, Long lastStep) {
    if (code == null) return -1;
    String c = code.replaceAll("\\s", "");
    if (!c.matches("\\d{6}")) return -1;
    long now = step(nowSeconds);
    for (long s = now - 1; s <= now + 1; s++) {
      if (lastStep != null && s <= lastStep) continue;
      if (java.security.MessageDigest.isEqual(code(secret, s).getBytes(), c.getBytes())) return s;
    }
    return -1;
  }

  public static String uri(String secret, String account) {
    String label = java.net.URLEncoder.encode("CourtHub:" + account, java.nio.charset.StandardCharsets.UTF_8).replace("+", "%20");
    return "otpauth://totp/" + label + "?secret=" + secret + "&issuer=CourtHub&algorithm=SHA1&digits=6&period=30";
  }

  static String base32(byte[] b) {
    StringBuilder sb = new StringBuilder();
    int buf = 0, bits = 0;
    for (byte x : b) {
      buf = (buf << 8) | (x & 0xff);
      bits += 8;
      while (bits >= 5) {
        sb.append(B32.charAt((buf >> (bits - 5)) & 31));
        bits -= 5;
      }
    }
    if (bits > 0) sb.append(B32.charAt((buf << (5 - bits)) & 31));
    return sb.toString();
  }

  static byte[] unbase32(String s) {
    String t = s.replaceAll("[\\s=-]", "").toUpperCase();
    ByteBuffer out = ByteBuffer.allocate(t.length() * 5 / 8);
    int buf = 0, bits = 0;
    for (char c : t.toCharArray()) {
      int v = B32.indexOf(c);
      if (v < 0) throw new IllegalArgumentException("Not base32");
      buf = (buf << 5) | v;
      bits += 5;
      if (bits >= 8) {
        out.put((byte) (buf >> (bits - 8)));
        bits -= 8;
      }
    }
    return java.util.Arrays.copyOf(out.array(), out.position());
  }
}
