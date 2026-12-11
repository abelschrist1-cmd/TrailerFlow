export async function resolveWithDeadline(provider, parsed, { defaultTimeoutMs, deadlineMs }) {
  const configured = Number(provider?.timeoutMs) || Number(defaultTimeoutMs) || 4800;
  const remaining = Number(deadlineMs);
  const timeoutMs = Math.max(1, Math.min(configured, Number.isFinite(remaining) ? remaining : configured));
  let timer;

  try {
    return await Promise.race([
      Promise.resolve().then(() => provider.resolve(parsed)),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("provider timeout after " + timeoutMs + "ms")), timeoutMs);
      })
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
