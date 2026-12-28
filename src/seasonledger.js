// Persistent season ledgers are intentionally disabled in direct API mode.
// Season discoveries are kept in the current runtime store by seasons.js.
export const KNOWN_MAX = 500;
export function createSeasonLedger() {
  return null;
}
