export class SingleFlight {
  #inFlight = new Map();
  run(key, task) {
    if (this.#inFlight.has(key)) return this.#inFlight.get(key);
    const promise = Promise.resolve().then(task).finally(() => {
      if (this.#inFlight.get(key) === promise) this.#inFlight.delete(key);
    });
    this.#inFlight.set(key, promise);
    return promise;
  }
  get size() { return this.#inFlight.size; }
}
