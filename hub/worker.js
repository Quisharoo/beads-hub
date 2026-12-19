/**
 * In-process event-driven worker replacing polling systemd timers for
 * gate alerts, activity feed, handoff wakes, and lease expiry.
 *
 * Mutations trigger immediate coalesced runs via the event bus, while
 * lightweight fallback intervals handle external inbox replies and TTL expiry.
 *
 * @param {Object} options
 * @param {import('./events.js').EventBus} options.bus
 * @param {() => Promise<unknown>} [options.gateAlerts]
 * @param {() => Promise<unknown>} [options.activityFeed]
 * @param {() => Promise<unknown>} [options.handoffWake]
 * @param {() => Promise<unknown>} [options.reclaim]
 * @param {number} [options.debounceMs]
 * @param {{inboxMs?: number, reclaimMs?: number}} [options.intervals]
 * @param {(job: string, error: unknown) => void} [options.onError]
 */
export function startHubWorker({
  bus,
  gateAlerts,
  activityFeed,
  handoffWake,
  reclaim,
  debounceMs = 50,
  intervals = {},
  onError
}) {
  /** @type {(() => void)[]} */
  const unsubscribes = [];
  /** @type {ReturnType<typeof setInterval>[]} */
  const timers = [];
  /** @type {ReturnType<import('./events.js').EventBus['createCoalescer']>[]} */
  const jobs = [];

  /**
   * @param {string} name
   * @param {(() => Promise<unknown>) | undefined} fn
   * @param {import('./events.js').HubEventType[]} events
   * @param {number} [intervalMs]
   */
  function attach(name, fn, events, intervalMs) {
    if (!fn) return;
    const job = bus.createCoalescer(name, fn, { debounceMs, onError });
    jobs.push(job);
    for (const type of events) {
      unsubscribes.push(bus.on(type, () => job.trigger()));
    }
    if (intervalMs && intervalMs > 0) {
      const handle = setInterval(() => job.trigger(), intervalMs);
      handle.unref?.();
      timers.push(handle);
    }
  }

  attach(
    'gate-alerts',
    gateAlerts,
    ['gate.created', 'gate.resolved'],
    intervals.inboxMs ?? 20_000
  );
  attach('activity-feed', activityFeed, [
    'issue.claimed',
    'issue.released',
    'issue.closed',
    'issue.reopened',
    'issue.updated'
  ]);
  attach('handoff-wake', handoffWake, ['issue.created', 'issue.updated']);
  attach('reclaim', reclaim, [], intervals.reclaimMs ?? 60_000);

  return {
    async flush() {
      await Promise.all(jobs.map((job) => job.flush()));
    },
    stop() {
      for (const off of unsubscribes) off();
      for (const handle of timers) clearInterval(handle);
      for (const job of jobs) job.stop();
    }
  };
}
