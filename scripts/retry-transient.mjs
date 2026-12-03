// Retry only failures that are likely temporary at the upstream boundary.
// Three total attempts with bounded exponential backoff keep sync traffic controlled.
const TRANSIENT_STATUSES = new Set([500, 502, 503, 504]);
const TRANSIENT_MESSAGES = new Set(["upstream_timeout", "upstream_unreachable"]);

export function isTransientError(error) {
  if (TRANSIENT_STATUSES.has(Number(error?.status))) return true;
  return TRANSIENT_MESSAGES.has(String(error?.message || ""));
}

export async function withTransientRetry(operation, {
  attempts = 3,
  baseDelayMs = 500,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
} = {}) {
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      return await operation();
    } catch (error) {
      lastError = error;
      if (attempt >= attempts || !isTransientError(error)) throw error;
      await sleep(baseDelayMs * (2 ** (attempt - 1)));
    }
  }
  throw lastError;
}
