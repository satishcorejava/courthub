package com.courthub.common;

import com.courthub.config.AppProperties;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.Base64;
import java.util.HexFormat;
import javax.crypto.Cipher;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;
import org.springframework.stereotype.Component;

/**
 * Encrypts secrets stored in the database (each business's Razorpay key secret and webhook secret) with
 * AES-256-GCM. Format: "v1:iv:tag+ciphertext" (base64). Losing APP_ENCRYPTION_KEY means businesses must
 * reconnect their payment accounts.
 */
@Component
public class SecretBox {
  private static final SecureRandom RANDOM = new SecureRandom();
  private final SecretKeySpec key;

  public SecretBox(AppProperties props) {
    this.key = new SecretKeySpec(keyBytes(props), "AES");
  }

  private static byte[] keyBytes(AppProperties props) {
    String k = props.encryptionKey() == null ? "" : props.encryptionKey().trim();
    if (!k.isEmpty()) {
      byte[] b = k.matches("^[0-9a-fA-F]{64}$") ? HexFormat.of().parseHex(k) : Base64.getDecoder().decode(k);
      if (b.length != 32) throw new IllegalStateException("APP_ENCRYPTION_KEY must be 32 bytes (64 hex characters or base64)");
      return b;
    }
    try { // development only: derived from the JWT secret
      return MessageDigest.getInstance("SHA-256").digest(("courthub-dev-encryption:" + props.jwtSecret()).getBytes(StandardCharsets.UTF_8));
    } catch (GeneralSecurityException e) {
      throw new IllegalStateException(e);
    }
  }

  public String encrypt(String plain) {
    try {
      byte[] iv = new byte[12];
      RANDOM.nextBytes(iv);
      Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
      c.init(Cipher.ENCRYPT_MODE, key, new GCMParameterSpec(128, iv));
      byte[] ct = c.doFinal(plain.getBytes(StandardCharsets.UTF_8));
      Base64.Encoder e = Base64.getEncoder();
      return "v1:" + e.encodeToString(iv) + ":" + e.encodeToString(ct);
    } catch (GeneralSecurityException e) {
      throw new IllegalStateException(e);
    }
  }

  public String decrypt(String blob) {
    if (blob == null || blob.isEmpty()) return "";
    String[] p = blob.split(":");
    if (p.length != 3 || !p[0].equals("v1")) throw new IllegalStateException("Unknown secret format");
    try {
      Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
      c.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(128, Base64.getDecoder().decode(p[1])));
      return new String(c.doFinal(Base64.getDecoder().decode(p[2])), StandardCharsets.UTF_8);
    } catch (GeneralSecurityException e) {
      throw new IllegalStateException("Could not decrypt a stored secret (has APP_ENCRYPTION_KEY changed?)", e);
    }
  }

  public static String hmacHex(String secret, byte[] data) {
    try {
      javax.crypto.Mac mac = javax.crypto.Mac.getInstance("HmacSHA256");
      mac.init(new SecretKeySpec(secret.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
      return HexFormat.of().formatHex(mac.doFinal(data));
    } catch (GeneralSecurityException e) {
      throw new IllegalStateException(e);
    }
  }

  public static boolean safeEquals(String a, String b) {
    if (a == null || b == null) return false;
    return MessageDigest.isEqual(a.getBytes(StandardCharsets.UTF_8), b.getBytes(StandardCharsets.UTF_8));
  }
}
