package com.courthub.common;

import com.fasterxml.jackson.databind.ObjectMapper;
import java.sql.Timestamp;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.postgresql.util.PGobject;

/** Turns SQL result rows into API objects: snake_case → camelCase, timestamps → ISO dates, JSONB → JSON. */
public final class Rows {
  private Rows() {}

  private static final ObjectMapper JSON = new ObjectMapper();

  public static Map<String, Object> camel(Map<String, Object> row) {
    Map<String, Object> out = new LinkedHashMap<>();
    row.forEach((k, v) -> out.put(toCamel(k), convert(v)));
    return out;
  }

  public static List<Map<String, Object>> camel(List<Map<String, Object>> rows) {
    List<Map<String, Object>> out = new ArrayList<>(rows.size());
    rows.forEach(r -> out.add(camel(r)));
    return out;
  }

  /** Builds a JSON object from key/value pairs (null values allowed, unlike Map.of). */
  public static Map<String, Object> obj(Object... kv) {
    Map<String, Object> m = new LinkedHashMap<>();
    for (int i = 0; i < kv.length; i += 2) m.put((String) kv[i], kv[i + 1]);
    return m;
  }

  private static Object convert(Object v) {
    if (v instanceof Timestamp ts) return ts.toInstant().atOffset(ZoneOffset.UTC);
    if (v instanceof PGobject pg && pg.getValue() != null && pg.getType() != null && pg.getType().startsWith("json")) {
      try {
        return JSON.readTree(pg.getValue());
      } catch (Exception e) {
        return pg.getValue();
      }
    }
    return v;
  }

  private static String toCamel(String s) {
    StringBuilder b = new StringBuilder();
    boolean up = false;
    for (char c : s.toCharArray()) {
      if (c == '_') up = true;
      else {
        b.append(up ? Character.toUpperCase(c) : c);
        up = false;
      }
    }
    return b.toString();
  }
}
