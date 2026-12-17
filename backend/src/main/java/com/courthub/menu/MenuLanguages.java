package com.courthub.menu;

import com.courthub.common.ApiException;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** The languages menus can be translated into, and checks for translation data sent by owners. */
public final class MenuLanguages {
  private MenuLanguages() {}

  private static final ObjectMapper JSON = new ObjectMapper();

  /** Code → name in English, in display order. */
  public static final Map<String, String> SUPPORTED = new LinkedHashMap<>();
  static {
    SUPPORTED.put("te", "Telugu");
    SUPPORTED.put("ta", "Tamil");
    SUPPORTED.put("hi", "Hindi");
    SUPPORTED.put("kn", "Kannada");
  }

  /** A business's offered languages, from the stored comma-separated value (unknown codes are ignored). */
  public static List<String> parse(String stored) {
    if (stored == null || stored.isBlank()) return List.of();
    return Arrays.stream(stored.split(",")).map(String::trim).filter(SUPPORTED::containsKey).distinct().toList();
  }

  /** Checks a list sent by the owner and returns the value to store. */
  public static String checkList(Object raw) {
    if (!(raw instanceof List<?> list)) throw ApiException.bad("Menu languages must be a list");
    List<String> out = new ArrayList<>();
    for (Object o : list) {
      if (!(o instanceof String code) || !SUPPORTED.containsKey(code)) throw ApiException.bad("Unsupported menu language: " + o);
      if (!out.contains(code)) out.add(code);
    }
    // Keep a stable order (te, ta, hi, kn) whatever order the browser sent.
    return String.join(",", SUPPORTED.keySet().stream().filter(out::contains).toList());
  }

  /**
   * Checks translations sent by the owner: {"te": {"name": "...", "description": "..."}, ...}.
   * Empty texts are dropped, so clearing a field removes that translation. Returns JSON to store.
   */
  public static String checkTranslations(Object raw) {
    if (raw == null) return "{}";
    if (!(raw instanceof Map<?, ?> map)) throw ApiException.bad("Translations must be an object");
    Map<String, Map<String, String>> out = new LinkedHashMap<>();
    for (var e : map.entrySet()) {
      if (!(e.getKey() instanceof String code) || !SUPPORTED.containsKey(code)) throw ApiException.bad("Unsupported menu language: " + e.getKey());
      if (e.getValue() == null) continue;
      if (!(e.getValue() instanceof Map<?, ?> fields)) throw ApiException.bad("Translation for " + SUPPORTED.get(code) + " must be an object");
      Map<String, String> clean = new LinkedHashMap<>();
      text(fields.get("name"), SUPPORTED.get(code) + " name", 80).ifPresent(v -> clean.put("name", v));
      text(fields.get("description"), SUPPORTED.get(code) + " description", 200).ifPresent(v -> clean.put("description", v));
      for (Object k : fields.keySet()) {
        if (!"name".equals(k) && !"description".equals(k)) throw ApiException.bad("Unknown translation field: " + k);
      }
      if (!clean.isEmpty()) out.put(code, clean);
    }
    try {
      return JSON.writeValueAsString(out);
    } catch (JsonProcessingException ex) {
      throw new IllegalStateException(ex);
    }
  }

  private static java.util.Optional<String> text(Object v, String label, int max) {
    if (v == null) return java.util.Optional.empty();
    if (!(v instanceof String s)) throw ApiException.bad(label + " must be text");
    String t = s.strip();
    if (t.codePointCount(0, t.length()) > max) throw ApiException.bad(label + " is too long (max " + max + " characters)");
    if (t.chars().anyMatch(c -> Character.isISOControl(c))) throw ApiException.bad(label + " contains invalid characters");
    return t.isEmpty() ? java.util.Optional.empty() : java.util.Optional.of(t);
  }
}
