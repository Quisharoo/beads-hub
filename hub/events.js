/**
 * @typedef {'issue.created'
 *   | 'issue.updated'
 *   | 'issue.claimed'
 *   | 'issue.released'
 *   | 'issue.closed'
 *   | 'issue.reopened'
 *   | 'gate.created'
 *   | 'gate.resolved'} HubEventType
 */

/**
 * @typedef {Object} HubEvent
 * @property {HubEventType} type
 * @property {string} space
 * @property {string} id
 * @property {string} actor
 * @property {string} at
 * @property {string} [status]
 * @property {string[]} [labels]
 */

/**
 * In-process event bus with coalesced, serialized background triggers.
 * Replaces polling systemd timers for hub-local mutations without ever
 * blocking or failing the originating write request.
 */
export function createEventBus() {
  /** @type {Map<string, Set<(event: HubEvent) => void>>} */
  const listeners = new Map();
  /** @type {Set<(event: HubEvent) => void>} */
  const wildcard = new Set();

  /**
   * @param {HubEventType} type
   * @param {(event: HubEvent) => void} listener
   */
  function on(type, listener) {
    let bucket = listeners.get(type);
    if (!bucket) {
      bucket = new Set();
      listeners.set(type, bucket);
    }
    bucket.add(listener);
    return () => {
      bucket.delete(listener);
    };
  }

  /** @param {(event: HubEvent) => void} listener */
  function onAny(listener) {
    wildcard.add(listener);
    return () => {
      wildcard.delete(listener);
    };
  }

  /** @param {HubEvent} event */
  function emit(event) {
    const targets = [...(listeners.get(event.type) ?? []), ...wildcard];
    for (const listener of targets) {
      try {
        listener(event);
      } catch (error) {
        console.error('hub_event_listener_failed type=%s', event.type, error);
      }
    }
  }

  /**
   * Coalesce rapid triggers for a named job into serialized executions.
   * If triggered while already running, queues exactly one follow-up pass.
   *
   * @param {string} name
   * @param {() => Promise<unknown>} task
   * @param {{debounceMs?: number, onError?: (name: string, error: unknown) => void}} [options]
   */
  function createCoalescer(name, task, options = {}) {
    const debounceMs = options.debounceMs ?? 50;
    const onError =
      options.onError ??
      ((job, error) => console.error('hub_worker_failed job=%s', job, error));
    let running = false;
    let dirty = false;
    let stopped = false;
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let timer;
    /** @type {Promise<void> | undefined} */
    let inflight;

    async function drain() {
      if (running || stopped) return;
      running = true;
      try {
        while (dirty && !stopped) {
          dirty = false;
          try {
            await task();
          } catch (error) {
            onError(name, error);
          }
        }
      } finally {
        running = false;
        inflight = undefined;
      }
    }

    function trigger() {
      if (stopped) return;
      dirty = true;
      if (running || timer) return;
      if (debounceMs <= 0) {
        inflight = drain();
        return;
      }
      timer = setTimeout(() => {
        timer = undefined;
        inflight = drain();
      }, debounceMs);
      timer.unref?.();
    }

    async function flush() {
      if (timer) {
        clearTimeout(timer);
        timer = undefined;
      }
      if (dirty && !running) {
        inflight = drain();
      }
      if (inflight) await inflight;
    }

    function stop() {
      stopped = true;
      dirty = false;
      if (timer) {
        clearTimeout(timer);
        timer = undefined;
      }
    }

    return { trigger, flush, stop };
  }

  return { on, onAny, emit, createCoalescer };
}

/** @typedef {ReturnType<typeof createEventBus>} EventBus */
