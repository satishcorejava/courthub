package com.courthub.unit;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.courthub.auth.PasswordPolicy;
import com.courthub.auth.PlatformSetup;
import com.courthub.common.ApiException;
import org.junit.jupiter.api.Test;

class PasswordPolicyTest {
  private static void refused(String pw, String role, String email) {
    assertThrows(ApiException.class, () -> PasswordPolicy.check(pw, role, email), pw);
  }

  @Test
  void everyoneAvoidsCommonAndSimplePasswords() {
    for (String pw : new String[] {"short", "password", "Password@123", "Welcome@2026", "12345678", "87654321", "abcdefgh", "aaaaaaaa", "ababababab",
        "Qwerty123!", "biryani123", "CourtHub@1"}) {
      refused(pw, "court_admin", "owner@example.test");
    }
    assertEquals("owner-pass-1", PasswordPolicy.check("owner-pass-1", "court_admin", "owner@example.test"));
    assertEquals("mango lassi at noon", PasswordPolicy.check("mango lassi at noon", "cashier", "c@example.test"));
  }

  @Test
  void platformOwnersNeedLongerPasswordsWithoutTheirNameOrCourtHub() {
    refused("tea-pass-12", "platform_admin", "satya@example.test");
    refused("satya-kitchen-2026", "platform_admin", "satya@example.test");
    refused("my court hub key 9", "platform_admin", "satya@example.test");
    assertEquals("tangerine bicycle lamp", PasswordPolicy.check("tangerine bicycle lamp", "platform_admin", "satya@example.test"));
    assertEquals(12, PasswordPolicy.min("platform_admin"));
    assertEquals(8, PasswordPolicy.min("court_admin"));
  }

  @Test
  void demoDataOnlyOnLocalAddresses() {
    for (String u : new String[] {"http://localhost:4000", "http://127.0.0.1:4000", "http://app.test", "https://demo.localhost", "http://[::1]:4000"}) {
      assertTrue(PlatformSetup.isLocal(u), u);
    }
    for (String u : new String[] {"https://courthub.in", "https://localhost.evil.com", "http://10.0.0.5", "", "not a url"}) {
      assertFalse(PlatformSetup.isLocal(u), u);
    }
  }
}
