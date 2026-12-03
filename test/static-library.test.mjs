import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { buildVideos, extractSeasons, toCatalogItems, toMeta } from '../src/mappers.js';

const fixture = async (name) => JSON.parse(await readFile(new URL(`./fixtures/${name}`, import.meta.url), 'utf8'));

test('static catalog mapping returns unique Stremio-compatible IDs', async () => {
  const home = await fixture('home.json');
  const rows = home.sections.flatMap((section) => Array.isArray(section.data) ? section.data : []);
  const metas = toCatalogItems(rows);
  assert.ok(metas.length > 0);
  assert.equal(new Set(metas.map((item) => item.id)).size, metas.length);
  assert.ok(metas.every((item) => /^cbx_\d+$/.test(item.id) && ['movie', 'series'].includes(item.type) && item.name));
});

test('movie metadata maps to a Stremio meta object', async () => {
  const details = await fixture('details_movie_43365.json');
  const meta = toMeta(details, 'movie');
  assert.ok(meta);
  assert.equal(meta.type, 'movie');
  assert.match(meta.id, /^cbx_\d+$/);
  assert.ok(meta.name);
  assert.ok(meta.behaviorHints?.defaultVideoId);
});

test('series episode mapping preserves season and episode numbering', async () => {
  const season = await fixture('season_25465.json');
  const seasonEpisodes = [{ season: { id: 25465, number: 1, poster: '' }, episodes: season.episodes }];
  const videos = buildVideos('cbx_43292', seasonEpisodes);
  assert.ok(videos.length > 0);
  assert.equal(videos[0].season, 1);
  assert.equal(videos[0].episode, 1);
  assert.equal(videos[0].id, 'cbx_43292:1:1');
});

test('series season extraction returns unique season IDs', async () => {
  const details = await fixture('details_series_43292.json');
  const seasons = extractSeasons(details);
  assert.equal(new Set(seasons.map((season) => season.id)).size, seasons.length);
  assert.ok(seasons.every((season) => Number.isInteger(season.id) && Number.isInteger(season.number)));
});