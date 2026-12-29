import test from "node:test";
import assert from "node:assert/strict";
import { snapshotWaitMs } from "../scripts/lib/snapshot-window.mjs";

const EPOCH = 6 * 60 * 60;
const EPOCH_MS = EPOCH * 1000;

test("waits through a near index epoch boundary plus settling time", () => {
  const now = EPOCH_MS - 60_000;
  assert.equal(snapshotWaitMs(now, EPOCH), 75_000);
});

test("does not delay a snapshot when the current epoch has ample time left", () => {
  const now = EPOCH_MS - 11 * 60_000;
  assert.equal(snapshotWaitMs(now, EPOCH), 0);
});

test("does not wait immediately after a new epoch begins", () => {
  assert.equal(snapshotWaitMs(EPOCH_MS + 1_000, EPOCH), 0);
});

test("rejects invalid epoch configuration", () => {
  assert.throws(() => snapshotWaitMs(0, 0), /epochSeconds must be finite/);
});
