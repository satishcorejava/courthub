package com.courthub.config;

import com.courthub.auth.PlatformSetup;
import java.util.ArrayList;
import java.util.List;
import org.springframework.stereotype.Component;

/**
 * Refuses to start on a public address with development settings. The development keys are written in the code, so with
 * them anyone could sign in as anybody; the stand-in payment provider marks orders and plans paid without any money.
 */
@Component
public class ProductionChecks {
  static final String DEV_INTERNAL_KEY = "dev-internal-key-change-me", DEV_JWT_SECRET = "dev-only-insecure-jwt-secret-change-me-please";

  public ProductionChecks(AppProperties props) {
    props.unfinished().forEach(m -> org.slf4j.LoggerFactory.getLogger(ProductionChecks.class).warn("Not set up yet: {}", m));
    List<String> problems = problems(props);
    if (!problems.isEmpty()) {
      throw new IllegalStateException("PUBLIC_URL (" + props.publicUrl() + ") is a public address, but this server still has development settings:\n  - "
          + String.join("\n  - ", problems));
    }
  }

  static List<String> problems(AppProperties p) {
    if (PlatformSetup.isLocal(p.publicUrl())) return List.of();
    List<String> out = new ArrayList<>();
    if (blank(p.internalKey()) || p.internalKey().equals(DEV_INTERNAL_KEY)) out.add("INTERNAL_KEY: set a long random value (the same one for the gateway)");
    if (blank(p.jwtSecret()) || p.jwtSecret().equals(DEV_JWT_SECRET)) out.add("JWT_SECRET: set a long random value");
    if (blank(p.encryptionKey())) out.add("APP_ENCRYPTION_KEY: set 32 random bytes, and keep a copy somewhere safe");
    if (p.mockPayments()) out.add("PAYMENT_PROVIDER: mock marks orders paid without any money; use none");
    if (p.billing() != null && "mock".equals(p.billing().provider())) out.add("BILLING_PROVIDER: mock marks plans paid without any money; use razorpay or none");
    if (!String.valueOf(p.publicUrl()).trim().toLowerCase(java.util.Locale.ROOT).startsWith("https://")) out.add("PUBLIC_URL: use https://, or passwords travel unprotected");
    return out;
  }

  private static boolean blank(String s) {
    return s == null || s.isBlank();
  }
}
