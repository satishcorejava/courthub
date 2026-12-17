package com.courthub.events;

import java.io.IOException;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

/**
 * Live updates (Server-Sent Events). Channels:
 *   public:{tenantId}  order numbers and statuses only (pickup board, customer tracking), plus menu changes
 *   staff:{tenantId}   the same events for kitchen screens and admins (they refetch details over the API)
 * Subscribers live in this process's memory: one backend instance. To run several, publish through Redis.
 */
@Component
public class EventHub {
  private final Map<String, Set<SseEmitter>> channels = new ConcurrentHashMap<>();

  public SseEmitter subscribe(String channel) {
    SseEmitter emitter = new SseEmitter(0L);
    Set<SseEmitter> set = channels.computeIfAbsent(channel, k -> ConcurrentHashMap.newKeySet());
    set.add(emitter);
    Runnable remove = () -> set.remove(emitter);
    emitter.onCompletion(remove);
    emitter.onTimeout(remove);
    emitter.onError(e -> remove.run());
    try {
      emitter.send(SseEmitter.event().reconnectTime(3000).comment("connected"));
    } catch (IOException e) {
      remove.run();
    }
    return emitter;
  }

  public void publish(String channel, String event, Object data) {
    Set<SseEmitter> set = channels.get(channel);
    if (set == null) return;
    for (SseEmitter e : set) {
      try {
        e.send(SseEmitter.event().name(event).data(data));
      } catch (IOException | IllegalStateException ex) {
        set.remove(e);
      }
    }
  }

  /** Keeps idle connections (and any proxies between) from timing out. */
  @Scheduled(fixedRate = 25_000)
  public void heartbeat() {
    channels.values().forEach(set -> set.forEach(e -> {
      try {
        e.send(SseEmitter.event().comment("ping"));
      } catch (IOException | IllegalStateException ex) {
        set.remove(e);
      }
    }));
  }
}
