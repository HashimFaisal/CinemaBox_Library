import test from "node:test";
import assert from "node:assert/strict";
import { assertExpectedVersion } from "../scripts/smoke-version.mjs";

test("live smoke accepts the expected manifest version", () => {
  assert.doesNotThrow(() => assertExpectedVersion({ version: "3.43.0" }, "3.43.0"));
});

test("live smoke rejects an old production manifest version", () => {
  assert.throws(
    () => assertExpectedVersion({ version: "3.42.1" }, "3.43.0"),
    /expected version 3.43.0, received 3.42.1/,
  );
});

test("live smoke remains usable without an explicitly supplied expected version", () => {
  assert.doesNotThrow(() => assertExpectedVersion({ version: "3.42.1" }, ""));
});
