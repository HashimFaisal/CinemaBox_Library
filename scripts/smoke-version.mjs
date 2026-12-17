// Shared version assertion for the live production smoke test and its unit tests.
export function assertExpectedVersion(manifest, expectedVersion) {
  const expected = String(expectedVersion || "").trim();
  if (!expected) return;
  if (manifest?.version !== expected) {
    throw new Error(`/manifest.json: expected version ${expected}, received ${manifest?.version || "(missing)"}`);
  }
}
