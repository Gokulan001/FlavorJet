/**
 * In-memory sliding-window rate limiter.
 * Tracks request timestamps per key and enforces limits within a time window.
 * State lives in this server instance and resets on restart.
 */

interface Entry {
  hits: number[];
  windowMs: number;
}

const store = new Map<string, Entry>();

export const MAX_TRACKED_KEYS = 10_000;
const SWEEP_INTERVAL_MS = 60_000;
let lastSweep = 0;

// Removes keys whose requests have all left their window, so the map cannot grow forever
function sweep(now: number) {
  lastSweep = now;
  for (const [key, entry] of store) {
    const newest = entry.hits[entry.hits.length - 1];
    if (newest === undefined || newest <= now - entry.windowMs) store.delete(key);
  }
}

export function trackedKeyCount(): number {
  return store.size;
}

export function rateLimit(
  key: string,
  opts: { limit: number; windowMs: number }
): { allowed: boolean } {
  const now = Date.now();
  if (now - lastSweep > SWEEP_INTERVAL_MS) sweep(now);

  const windowStart = now - opts.windowMs;

  // Get existing timestamps, filter to current window
  const timestamps = (store.get(key)?.hits ?? []).filter((t) => t > windowStart);

  if (!store.has(key) && store.size >= MAX_TRACKED_KEYS) {
    // Flood of new keys within one sweep interval: drop the oldest tracked key
    const oldest = store.keys().next().value;
    if (oldest !== undefined) store.delete(oldest);
  }

  if (timestamps.length >= opts.limit) {
    store.set(key, { hits: timestamps, windowMs: opts.windowMs });
    return { allowed: false };
  }

  timestamps.push(now);
  store.set(key, { hits: timestamps, windowMs: opts.windowMs });
  return { allowed: true };
}
