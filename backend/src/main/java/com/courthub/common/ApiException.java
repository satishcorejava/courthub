package com.courthub.common;

/** An error with an HTTP status and a short machine-readable code, shown to the user as { error, code }. */
public class ApiException extends RuntimeException {
  private final int status;
  private final String code;

  public ApiException(int status, String message, String code) {
    super(message);
    this.status = status;
    this.code = code;
  }

  public int status() { return status; }
  public String code() { return code; }

  public static ApiException bad(String message) { return new ApiException(400, message, "VALIDATION"); }
  public static ApiException notFound(String what) { return new ApiException(404, what + " not found", "NOT_FOUND"); }
  public static ApiException unauthenticated() { return new ApiException(401, "Please sign in", "UNAUTHENTICATED"); }
  public static ApiException forbidden() { return new ApiException(403, "You do not have access to this", "FORBIDDEN"); }
  public static ApiException conflict(String message, String code) { return new ApiException(409, message, code); }
}
