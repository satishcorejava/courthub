/**
 * Server-Sent Events hub. Channels:
 *   public:<tenantId>  order numbers + statuses only (pickup board, customer tracking), plus menu changes
 *   staff:<tenantId>   the same events for kitchen screens and admins (clients refetch details over the API)
 *
 * This keeps subscribers in memory, so it works on a single server instance. To run several instances,
 * publish through Redis pub/sub (or similar) and have each instance forward to its own subscribers.
 */
export class EventHub {
  constructor() {
    this.channels = new Map();
  }

  subscribe(channel, req, res) {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write('retry: 3000\n\n');
    let set = this.channels.get(channel);
    if (!set) this.channels.set(channel, (set = new Set()));
    set.add(res);
    const heartbeat = setInterval(() => res.write(': ping\n\n'), 25000);
    req.on('close', () => {
      clearInterval(heartbeat);
      set.delete(res);
      if (!set.size) this.channels.delete(channel);
    });
  }

  publish(channel, event, data) {
    const set = this.channels.get(channel);
    if (!set) return;
    const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of set) res.write(msg);
  }

  closeAll() {
    for (const set of this.channels.values()) for (const res of set) res.end();
    this.channels.clear();
  }
}
