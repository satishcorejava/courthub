package com.courthub.auth;

import com.courthub.common.ApiException;
import com.courthub.common.Check;
import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;

/**
 * Password rules. Everyone: 8 characters to 72 bytes (bcrypt reads no more than that), not a common password (also with digits or symbols added at the end,
 * like "Welcome@123"), not one character repeated or a simple run. Platform owners, who can see and change every
 * business: at least 12 characters, and not containing their email name or "courthub". The list of common passwords
 * is kept on this server; nothing is sent anywhere to check a password.
 */
public final class PasswordPolicy {
  public static final int MIN = 8, PLATFORM_MIN = 12, MAX_BYTES = 72;
  private static final Set<String> COMMON = load();

  private PasswordPolicy() {}

  private static Set<String> load() {
    Set<String> s = new HashSet<>();
    try (var in = PasswordPolicy.class.getResourceAsStream("/security/common-passwords.txt");
         var r = new BufferedReader(new InputStreamReader(in, StandardCharsets.UTF_8))) {
      r.lines().map(String::trim).filter(l -> !l.isEmpty() && !l.startsWith("#")).forEach(l -> s.add(l.toLowerCase(Locale.ROOT)));
    } catch (IOException | NullPointerException e) {
      throw new IllegalStateException("security/common-passwords.txt is missing", e);
    }
    return s;
  }

  /** The smallest length for this role (shown on the set-password page). */
  public static int min(String role) {
    return "platform_admin".equals(role) ? PLATFORM_MIN : MIN;
  }

  /** Checks a new password for someone with this role and email; returns it or refuses with a plain reason. */
  public static String check(Object v, String role, String email) {
    String pw = Check.password(v);
    if (pw.getBytes(StandardCharsets.UTF_8).length > MAX_BYTES) {
      throw ApiException.bad("That password is too long. Use at most 72 characters (fewer with accents, emoji or Indian scripts).");
    }
    String low = pw.toLowerCase(Locale.ROOT);
    String stem = low.replaceAll("[\\d\\W_]+$", "").replaceAll("^[\\d\\W_]+", "");
    if (COMMON.contains(low) || (stem.length() >= 3 && COMMON.contains(stem))) {
      throw ApiException.bad("That password is too common and easy to guess. Try a few unrelated words together.");
    }
    if (low.chars().distinct().count() <= 2 || isRun(low)) {
      throw ApiException.bad("That password is too easy to guess. Try a few unrelated words together.");
    }
    if ("platform_admin".equals(role)) {
      if (pw.length() < PLATFORM_MIN) throw ApiException.bad("Platform owner passwords need at least " + PLATFORM_MIN + " characters. A short sentence works well.");
      String name = email == null ? "" : email.toLowerCase(Locale.ROOT).split("@")[0].replaceAll("[^a-z0-9]", "");
      String squashed = low.replaceAll("[^a-z0-9]", "");
      if (squashed.contains("courthub") || (name.length() >= 4 && squashed.contains(name))) {
        throw ApiException.bad("Don't use your email name or the word CourtHub in a platform owner password.");
      }
    }
    return pw;
  }

  /** "abcdefgh", "12345678", "87654321": each character one more (or less) than the last. */
  private static boolean isRun(String s) {
    if (s.length() < 4) return false;
    int step = s.charAt(1) - s.charAt(0);
    if (Math.abs(step) != 1) return false;
    for (int i = 2; i < s.length(); i++) if (s.charAt(i) - s.charAt(i - 1) != step) return false;
    return true;
  }
}
