// Delay a static snapshot until the next index epoch when the current epoch
// is close to expiring. This prevents page 1 and later pages being read from
// different index generations.
export function snapshotWaitMs(nowMs, epochSeconds, guardSeconds = 600, settleMs = 15_000) {
  const epochMs = Number(epochSeconds) * 1000;
  if (!Number.isFinite(nowMs) || !Number.isFinite(epochMs) || epochMs <= 0) {
    throw new TypeError("nowMs and epochSeconds must be finite, with epochSeconds positive.");
  }
  const nextBoundary = (Math.floor(nowMs / epochMs) + 1) * epochMs;
  const remainingMs = Math.max(0, nextBoundary - nowMs);
  return remainingMs <= guardSeconds * 1000 ? remainingMs + settleMs : 0;
}
