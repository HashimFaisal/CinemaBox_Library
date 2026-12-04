import test from "node:test";
import assert from "node:assert/strict";
import { buildVideos, episodeTitle } from "../src/mappers.js";

test("generic episode titles are shown as الحلقة N", () => {
  for (const raw of ["episode 3.mp4", "Episode 03", "حلقة 3", "الحلقة 03", "3", "E03", "S01E03", "Ep.3", "3. Bölüm", "Season 1 Episode 3", "", null]) {
    assert.equal(episodeTitle(raw, 3), "الحلقة 3", String(raw));
  }
});

test("last-episode markers are kept", () => {
  for (const raw of ["episode 13 end.mp4", "الحلقة 13 والأخيرة", "Episode 13 - Final", "الحلقة 13 الاخيرة"]) {
    assert.equal(episodeTitle(raw, 13), "الحلقة 13 (الأخيرة)", raw);
  }
});

test("real titles are kept, a generic prefix is removed", () => {
  assert.equal(episodeTitle("Vienna Calling", 1), "Vienna Calling");
  assert.equal(episodeTitle("الزورق في المرتبة الأولى", 1), "الزورق في المرتبة الأولى");
  assert.equal(episodeTitle("24 Hours", 1), "24 Hours");
  assert.equal(episodeTitle("1984", 2), "1984");
  assert.equal(episodeTitle("Episode 3: The Return", 3), "The Return");
  assert.equal(episodeTitle("الحلقة 3 - العودة", 3), "العودة");
});

test("one series with mixed generic forms gets uniform names", () => {
  const videos = buildVideos("cbx_1", [{
    season: { id: 10, number: 1, poster: "" },
    episodes: [
      { episode_number: 1, title: "الحلقة 1" },
      { episode_number: 2, title: "2" },
      { episode_number: 3, title: "episode 3.mp4" },
      { episode_number: 4, title: "حلقة 4 والأخيرة" },
    ],
  }]);
  assert.deepEqual(videos.map((v) => v.title), ["الحلقة 1", "الحلقة 2", "الحلقة 3", "الحلقة 4 (الأخيرة)"]);
  assert.deepEqual(videos.map((v) => v.id), ["cbx_1:1:1", "cbx_1:1:2", "cbx_1:1:3", "cbx_1:1:4"]);
});

test("duplicate episode_number: the entry whose title names an unused number takes it", () => {
  // CinemaBox season of show 41297: "episode 13" is sent as episode_number 12.
  const eps = [11, 12, 12, 14].map((n, i) => ({ id: i, episode_number: n, title: `episode ${[11, 13, 12, 14][i]}` }));
  const videos = buildVideos("cbx_41297", [{ season: { id: 1, number: 1, poster: "" }, episodes: eps }]);
  assert.deepEqual(videos.map((v) => [v.episode, v.title]), [[11, "الحلقة 11"], [12, "الحلقة 12"], [13, "الحلقة 13"], [14, "الحلقة 14"]]);
});

test("duplicate episode_number without a usable title number keeps the first entry", () => {
  const eps = [{ episode_number: 2, title: "episode 2" }, { episode_number: 2, title: "A Real Title" }, { episode_number: 3, title: "episode 2" }];
  const videos = buildVideos("cbx_1", [{ season: { id: 1, number: 1, poster: "" }, episodes: eps }]);
  assert.deepEqual(videos.map((v) => v.episode), [2, 3]);
});

test("duplicate episode_number: a numbered real title names its episode too", () => {
  const eps = [{ episode_number: 4, title: "Episode 5 - The Return" }, { episode_number: 4, title: "episode 4" }];
  const videos = buildVideos("cbx_1", [{ season: { id: 1, number: 1, poster: "" }, episodes: eps }]);
  assert.deepEqual(videos.map((v) => [v.episode, v.title]), [[4, "الحلقة 4"], [5, "The Return"]]);
});
