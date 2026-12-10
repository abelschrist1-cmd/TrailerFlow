export class MemoryCache {
  #entries = new Map();
  constructor(ttlSeconds = 21600) { this.ttlMs = ttlSeconds * 1000; }
  get(key) {
    const entry = this.#entries.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt <= Date.now()) {
      this.#entries.delete(key);
      return undefined;
    }
    return entry.value;
  }
  set(key, value) {
    this.#entries.set(key, { value, expiresAt: Date.now() + this.ttlMs });
  }
}
