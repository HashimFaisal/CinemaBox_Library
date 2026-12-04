import test from "node:test";
import assert from "node:assert/strict";
import { hasScheduledVideos } from "../src/meta.js";

const now = Date.parse("2026-12-04T00:00:00Z");
const ep = [{ id: "x:1:1", season: 1, episode: 1 }];

test("a series with no uploaded episode has scheduled videos", () => {
  assert.equal(hasScheduledVideos({ videos: [] }, null, now), true);
});

test("a running series with a next air date has scheduled videos", () => {
  assert.equal(hasScheduledVideos({ videos: ep }, { nextAirDate: "2026-12-10" }, now), true);
  assert.equal(hasScheduledVideos({ videos: ep }, { nextAirDate: "2026-12-03" }, now), true);
});

test("an ended series or one without TMDB data has none", () => {
  assert.equal(hasScheduledVideos({ videos: ep }, { nextAirDate: null }, now), false);
  assert.equal(hasScheduledVideos({ videos: ep }, { none: true }, now), false);
  assert.equal(hasScheduledVideos({ videos: ep }, null, now), false);
  assert.equal(hasScheduledVideos({ videos: ep }, { nextAirDate: "2025-01-01" }, now), false);
});
