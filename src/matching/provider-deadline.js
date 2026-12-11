export async function resolveWithDeadline(provider, parsed, { defaultTimeoutMs, deadlineMs }) {
  const timeoutMs = Math.min(
    provider.timeoutMs || defaultTimeoutMs,
    deadlineMs
  );
  let timer;
  try {
    return await Promise.race([
      provider.resolve(parsed),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`provider timeout after ${timeoutMs}ms`)), timeoutMs);
      })
    ]);
  } finally {
    clearTimeout(timer);
  }
}
