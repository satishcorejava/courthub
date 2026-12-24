package com.courthub.auth;

import java.time.OffsetDateTime;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.UUID;

public record UserRow(
    UUID id, UUID tenantId, UUID stallId, String email, String name, String passwordHash, String role,
    Boolean isActive, OffsetDateTime emailVerifiedAt, Integer tokenVersion, OffsetDateTime createdAt, OffsetDateTime mfaEnabledAt) {

  /** Platform owners must use two-factor sign-in; business owners and managers may. */
  public boolean canUseTwoFactor() {
    return "platform_admin".equals(role) || "court_admin".equals(role);
  }

  public Map<String, Object> out() {
    Map<String, Object> m = new LinkedHashMap<>();
    m.put("id", id);
    m.put("email", email);
    m.put("name", name);
    m.put("role", role);
    m.put("tenantId", tenantId);
    m.put("stallId", stallId);
    m.put("isActive", Boolean.TRUE.equals(isActive));
    m.put("emailVerified", emailVerifiedAt != null);
    m.put("createdAt", createdAt);
    if (canUseTwoFactor()) m.put("mfaEnabled", mfaEnabledAt != null);
    return m;
  }
}
