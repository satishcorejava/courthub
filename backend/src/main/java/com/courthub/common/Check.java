package com.courthub.common;

import java.util.Collection;
import java.util.Map;
import java.util.regex.Pattern;

/** Small input checks that turn bad input into friendly 400 errors (same messages as the browser shows). */
public final class Check {
  private Check() {}

  private static final Pattern EMAIL = Pattern.compile("^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$");

  public static String str(Object v, String name, int max, boolean optional) {
    if (v == null) v = "";
    if (!(v instanceof String s)) throw ApiException.bad(name + " must be text");
    s = s.trim();
    if (s.isEmpty()) {
      if (optional) return "";
      throw ApiException.bad(name + " is required");
    }
    if (s.length() > max) throw ApiException.bad(name + " is too long (max " + max + " characters)");
    return s;
  }

  public static String str(Object v, String name, int max) {
    return str(v, name, max, false);
  }

  private static final Pattern LINK = Pattern.compile("(?i)(https?:|www\\.|://|\\.[a-z]{2,}/)");

  /** A person's or business's name. Names go into emails we send, so one may not carry a web link. */
  public static String name(Object v, String name, int max) {
    String s = str(v, name, max);
    if (LINK.matcher(s).find()) throw ApiException.bad(name + " cannot contain a web link");
    return s;
  }

  public static int integer(Object v, String name, long min, long max) {
    if (!(v instanceof Number n) || n.doubleValue() != Math.rint(n.doubleValue()) || n.longValue() < min || n.longValue() > max) {
      throw ApiException.bad(name + " must be a whole number between " + min + " and " + max);
    }
    return n.intValue();
  }

  public static long longInt(Object v, String name, long min, long max) {
    if (!(v instanceof Number n) || n.doubleValue() != Math.rint(n.doubleValue()) || n.longValue() < min || n.longValue() > max) {
      throw ApiException.bad(name + " must be a whole number between " + min + " and " + max);
    }
    return n.longValue();
  }

  public static boolean bool(Object v, String name) {
    if (!(v instanceof Boolean b)) throw ApiException.bad(name + " must be true or false");
    return b;
  }

  public static String oneOf(Object v, String name, Collection<String> allowed) {
    if (!(v instanceof String s) || !allowed.contains(s)) {
      throw ApiException.bad(name + " must be one of: " + String.join(", ", allowed));
    }
    return s;
  }

  public static String email(Object v) {
    String s = str(v, "Email", 160).toLowerCase();
    if (!EMAIL.matcher(s).matches()) throw ApiException.bad("Email is not valid");
    return s;
  }

  public static String password(Object v) {
    if (!(v instanceof String s) || s.length() < 8 || s.length() > 200) throw ApiException.bad("Password must be at least 8 characters");
    return s;
  }

  @SuppressWarnings("unchecked")
  public static Map<String, Object> body(Map<String, Object> b) {
    return b == null ? Map.of() : b;
  }
}
