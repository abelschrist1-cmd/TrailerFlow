export class MemoryCache {
  #entries = new Map();
  #hits = 0;
  #misses = 0;
  #evictions = 0;
  constructor(ttlSeconds = 21600, maxEntries = 1000, now = Date.now) {
    this.ttlMs = Math.max(1, Number(ttlSeconds) || 21600) * 1000;
    this.maxEntries = Math.max(1, Number(maxEntries) || 1000);
    this.now = now;
  }
  get(key) {
    const entry = this.#entries.get(key);
    if (!entry || entry.expiresAt <= this.now()) {
      if (entry) this.#entries.delete(key);
      this.#misses += 1;
      return undefined;
    }
    this.#entries.delete(key);
    this.#entries.set(key, entry);
    this.#hits += 1;
    return entry.value;
  }
  set(key, value, ttlSeconds = this.ttlMs / 1000) {
    const ttl = Number(ttlSeconds);
    if (!Number.isFinite(ttl) || ttl <= 0) return;
    this.#entries.delete(key);
    this.#entries.set(key, { value, expiresAt: this.now() + ttl * 1000 });
    while (this.#entries.size > this.maxEntries) {
      this.#entries.delete(this.#entries.keys().next().value);
      this.#evictions += 1;
    }
  }
  getStats() {
    return { entries: this.#entries.size, maxEntries: this.maxEntries, hits: this.#hits, misses: this.#misses, evictions: this.#evictions };
  }
}
