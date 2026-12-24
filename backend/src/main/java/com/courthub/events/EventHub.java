package com.courthub.events;

import com.courthub.common.ApiException;
import java.io.IOException;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.locks.ReentrantLock;
import java.util.function.Supplier;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

/**
 * Live updates (Server-Sent Events). Channels:
 *   public:{tenantId}  order numbers and statuses only (pickup board, customer tracking), plus menu changes
 *   staff:{tenantId}   the same events for kitchen screens and admins (they refetch details over the API)
 * Subscribers live in this process's memory: one backend instance. To run several, publish through Redis.
 * Each subscriber is written to on its own, off the request that caused the event, so one slow phone never holds up
 * an order. Streams end after an hour (browsers reconnect by themselves) and each channel has a limit.
 */
@Component
public class EventHub {
  static final int MAX_PER_CHANNEL = 2000, MAX_WAITING = 50;
  private static final long HOUR = 3_600_000L;
  private final Map<String, Set<Subscriber>> channels = new ConcurrentHashMap<>();
  private final ExecutorService sending = Executors.newVirtualThreadPerTaskExecutor();

  private static final class Subscriber {
    final SseEmitter emitter = new SseEmitter(HOUR);
    /** What is still to be sent, in the order it was published. */
    final BlockingQueue<Supplier<SseEmitter.SseEventBuilder>> waiting = new LinkedBlockingQueue<>(MAX_WAITING);
    final ReentrantLock turn = new ReentrantLock();
  }

  public SseEmitter subscribe(String channel) {
    Set<Subscriber> set = channels.computeIfAbsent(channel, k -> ConcurrentHashMap.newKeySet());
    if (set.size() >= MAX_PER_CHANNEL) throw new ApiException(503, "Live updates are busy. The page will try again shortly.", "TOO_MANY_STREAMS");
    Subscriber s = new Subscriber();
    set.add(s);
    Runnable remove = () -> set.remove(s);
    s.emitter.onCompletion(remove);
    s.emitter.onTimeout(() -> {
      remove.run();
      s.emitter.complete();
    });
    s.emitter.onError(e -> remove.run());
    try {
      s.emitter.send(SseEmitter.event().reconnectTime(3000).comment("connected"));
    } catch (IOException e) {
      remove.run();
    }
    return s.emitter;
  }

  public void publish(String channel, String event, Object data) {
    send(channels.get(channel), () -> SseEmitter.event().name(event).data(data));
  }

  /** Keeps idle connections (and any proxies between) from timing out, and finds the ones that have gone. */
  @Scheduled(fixedRate = 25_000)
  public void heartbeat() {
    channels.values().forEach(set -> send(set, () -> SseEmitter.event().comment("ping")));
  }

  private void send(Set<Subscriber> set, Supplier<SseEmitter.SseEventBuilder> event) {
    if (set == null) return;
    for (Subscriber s : set) {
      if (!s.waiting.offer(event)) { // stuck: drop it; the browser reconnects and catches up
        set.remove(s);
        continue;
      }
      sending.execute(() -> {
        s.turn.lock();
        try {
          Supplier<SseEmitter.SseEventBuilder> next = s.waiting.poll();
          if (next != null) s.emitter.send(next.get());
        } catch (IOException | IllegalStateException ex) {
          set.remove(s);
        } finally {
          s.turn.unlock();
        }
      });
    }
  }
}
