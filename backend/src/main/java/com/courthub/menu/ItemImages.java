package com.courthub.menu;

import com.courthub.common.ApiException;
import java.util.Base64;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Menu item photos: checking uploads and building their public links. */
public final class ItemImages {
  private ItemImages() {}

  public static final int MAX_BYTES = 400_000;
  private static final Pattern DATA_URL = Pattern.compile("^data:(image/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=\\s]+)$");

  public record Image(byte[] bytes, String type) {}

  /** A photo sent as a data: URL (JPEG, PNG or WebP). The bytes must really be that kind of image. */
  public static Image decode(Object raw) {
    if (!(raw instanceof String s)) throw ApiException.bad("Choose a photo");
    if (s.length() > MAX_BYTES * 4 / 3 + 100) throw ApiException.bad("The photo is too large (400 KB at most)");
    Matcher m = DATA_URL.matcher(s);
    if (!m.matches()) throw ApiException.bad("The photo must be a JPEG, PNG or WebP image");
    byte[] b;
    try {
      b = Base64.getMimeDecoder().decode(m.group(2));
    } catch (IllegalArgumentException e) {
      throw ApiException.bad("The photo could not be read");
    }
    if (b.length > MAX_BYTES) throw ApiException.bad("The photo is too large (400 KB at most)");
    String type = m.group(1);
    boolean ok = switch (type) {
      case "image/jpeg" -> b.length > 3 && (b[0] & 0xff) == 0xff && (b[1] & 0xff) == 0xd8 && (b[2] & 0xff) == 0xff;
      case "image/png" -> b.length > 8 && (b[0] & 0xff) == 0x89 && b[1] == 'P' && b[2] == 'N' && b[3] == 'G';
      default -> b.length > 12 && b[0] == 'R' && b[1] == 'I' && b[2] == 'F' && b[3] == 'F' && b[8] == 'W' && b[9] == 'E' && b[10] == 'B' && b[11] == 'P';
    };
    if (!ok) throw ApiException.bad("The photo must be a JPEG, PNG or WebP image");
    return new Image(b, type);
  }

  /** The public, cacheable link to an item's photo, or null when it has none. */
  public static String url(Object itemId, boolean hasImage, Object version) {
    return hasImage ? "/api/public/items/" + itemId + "/image?v=" + version : null;
  }

  /** SQL columns for item lists: whether there is a photo, without loading the photo itself. */
  public static final String LIST_COLUMNS = "(mi.image IS NOT NULL) AS has_image, mi.image_version";
}
