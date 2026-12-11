export async function resolveWithDeadline(provider, parsed, { defaultTimeoutMs, deadlineMs }) {
  const configured = Number(provider?.timeoutMs) || Number(defaultTimeoutMs) || 4800;
  const remaining = Number(deadlineMs);
  const timeoutMs = Math.max(1, Math.min(configured, Number.isFinite(remaining) ? remaining : configured));
  const controller = new AbortController();
  let timer;

  try {
    return await Promise.race([
      Promise.resolve().then(() => provider.resolve({
        ...parsed,
        signal: controller.signal,
        timeoutMs
      })),
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          controller.abort(new Error("provider deadline exceeded"));
          reject(new Error("provider timeout after " + timeoutMs + "ms"));
        }, timeoutMs);
      })
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
