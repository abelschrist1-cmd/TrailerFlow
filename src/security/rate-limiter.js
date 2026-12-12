export class TokenBucketRateLimiter {
  constructor({ maxEntries = 10_000, now = Date.now } = {}) {
    this.maxEntries = Math.max(100, Math.min(50_000, Number(maxEntries) || 10_000));
    this.now = now;
    this.buckets = new Map();
  }

  consume(key, { capacity = 60, refillPerSecond = 1 } = {}) {
    const safeKey = String(key || "unknown").slice(0, 180);
    const safeCapacity = Math.max(1, Math.min(10_000, Number(capacity) || 60));
    const safeRefill = Math.max(0.001, Math.min(1000, Number(refillPerSecond) || 1));
    const now = this.now();
    const previous = this.buckets.get(safeKey);
    const tokens = previous
      ? Math.min(safeCapacity, previous.tokens + Math.max(0, now - previous.updatedAt) / 1000 * safeRefill)
      : safeCapacity;

    if (this.buckets.size >= this.maxEntries && !previous) {
      // Bound memory use even if an attacker sends many distinct source IPs.
      const oldest = this.buckets.keys().next().value;
      if (oldest !== undefined) this.buckets.delete(oldest);
    }

    if (tokens < 1) {
      const retryAfterSeconds = Math.max(1, Math.ceil((1 - tokens) / safeRefill));
      this.buckets.set(safeKey, { tokens, updatedAt: now });
      return { allowed: false, retryAfterSeconds, remaining: 0 };
    }

    const remaining = tokens - 1;
    this.buckets.delete(safeKey);
    this.buckets.set(safeKey, { tokens: remaining, updatedAt: now });
    return { allowed: true, retryAfterSeconds: 0, remaining: Math.floor(remaining) };
  }

  get size() {
    return this.buckets.size;
  }
}
