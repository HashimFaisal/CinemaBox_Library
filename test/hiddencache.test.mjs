// Hidden sections (3.33.0): a section that cannot be read is never treated
// as empty for long, and a good copy is kept and used (no leaks on a cold
// start).
import { test } from "node:test";
import assert from "node:assert/strict";
import { hiddenTitles, clearHiddenCache } from "../src/catalogs.js";
import { HOME_CATALOGS } from "../src/config.js";
import { memoryStore } from "../src/store.js";
import { useProviderAssets, clearProviderCache } from "../src/providers.js";

const shahid = HOME_CATALOGS.find((c) => c.id === "cbx-on-shahid");

test("hidden sections: a missing source is incomplete, a stored copy is used", async () => {
  clearHiddenCache(); clearProviderCache();
  let file = null;
  useProviderAssets({ fetch: async () => (file ? new Response(JSON.stringify(file)) : new Response("", { status: 404 })) });
  const store = memoryStore();
  const first = await hiddenTitles(null, store, [shahid]);
  assert.equal(first.incomplete, true, "a source that failed marks the set incomplete");
  // The daily file arrives: read again once the short retry ends.
  clearHiddenCache(); clearProviderCache();
  file = { items: [["s", 7], ["m", 9]] };
  const second = await hiddenTitles(null, store, [shahid]);
  assert.equal(second.incomplete, undefined);
  assert.deepEqual([...second].sort(), ["m9", "s7"]);
  // The file fails later (new isolate): the stored copy still hides them.
  clearHiddenCache(); clearProviderCache();
  file = null;
  const third = await hiddenTitles(null, store, [shahid]);
  assert.equal(third.incomplete, undefined);
  assert.deepEqual([...third].sort(), ["m9", "s7"]);
  clearHiddenCache(); clearProviderCache();
  useProviderAssets({ fetch: async () => new Response("", { status: 404 }) });
});
