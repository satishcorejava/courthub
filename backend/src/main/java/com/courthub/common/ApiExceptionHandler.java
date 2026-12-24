package com.courthub.common;

import java.util.Map;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.ResponseEntity;
import org.springframework.http.converter.HttpMessageNotReadableException;
import org.springframework.web.HttpMediaTypeNotSupportedException;
import org.springframework.web.bind.MissingServletRequestParameterException;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;
import org.springframework.web.context.request.async.AsyncRequestNotUsableException;
import org.springframework.web.method.annotation.MethodArgumentTypeMismatchException;
import org.springframework.web.servlet.resource.NoResourceFoundException;

@RestControllerAdvice
public class ApiExceptionHandler {
  private static final Logger log = LoggerFactory.getLogger(ApiExceptionHandler.class);

  private static ResponseEntity<Map<String, String>> body(int status, String message, String code) {
    return ResponseEntity.status(status).body(Map.of("error", message, "code", code));
  }

  @ExceptionHandler(ApiException.class)
  public ResponseEntity<Map<String, String>> api(ApiException e) {
    return body(e.status(), e.getMessage(), e.code());
  }

  @ExceptionHandler(HttpMessageNotReadableException.class)
  public ResponseEntity<Map<String, String>> unreadable(HttpMessageNotReadableException e) {
    return body(400, "Invalid JSON", "BAD_JSON");
  }

  @ExceptionHandler({MethodArgumentTypeMismatchException.class, MissingServletRequestParameterException.class})
  public ResponseEntity<Map<String, String>> badParam(Exception e) {
    return body(400, "Invalid request", "VALIDATION");
  }

  @ExceptionHandler(HttpMediaTypeNotSupportedException.class)
  public ResponseEntity<Map<String, String>> mediaType(HttpMediaTypeNotSupportedException e) {
    return body(415, "Requests must be sent as JSON", "UNSUPPORTED_MEDIA_TYPE");
  }

  @ExceptionHandler(NoResourceFoundException.class)
  public ResponseEntity<Map<String, String>> notFound(NoResourceFoundException e) {
    return body(404, "Not found", "NOT_FOUND");
  }

  /** A live-update client went away; nothing to report. */
  @ExceptionHandler(AsyncRequestNotUsableException.class)
  public void clientGone(AsyncRequestNotUsableException e) {}

  /** The connection broke while answering (usually a closed browser): there is nobody left to answer. */
  @ExceptionHandler(java.io.IOException.class)
  public ResponseEntity<Map<String, String>> connection(java.io.IOException e, jakarta.servlet.http.HttpServletResponse res) {
    String type = res.getContentType();
    if (res.isCommitted() || (type != null && type.startsWith("text/event-stream"))) return null;
    return other(e);
  }

  @ExceptionHandler(Exception.class)
  public ResponseEntity<Map<String, String>> other(Exception e) {
    log.error("Unhandled error", e);
    return body(500, "Something went wrong", "INTERNAL");
  }
}
