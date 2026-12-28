#!/usr/bin/env node
// One-title live diagnostic for the metadata route that blocked the static build.
// This does not build or publish a snapshot.
import { createAddon } from "../src/addon.js";

const id = process.env.CBX_PROBE_META_ID || "cbx_22486";
let addon;
addon = createAddon({ selfFetch: (request, env) => addon.handle(request, env) });
const env = {
  TMDB_API_KEY: process.env.TMDB_API_KEY,
  TMDB_ACCESS_TOKEN: process.env.TMDB_ACCESS_TOKEN,
  OMDB_API_KEY: process.env.OMDB_API_KEY,
};
const request = new Request(`https://cinemabox-static-build.invalid/meta/movie/${encodeURIComponent(id)}.json`);
const response = await addon.handle(request, env);
let body = null;
try {
  body = await response.json();
} catch {}
const meta = body?.meta;
const valid = response.status === 200 &&
  meta?.type === "movie" &&
  meta?.id === id &&
  typeof meta?.name === "string" &&
  Boolean(meta.name);
console.log(JSON.stringify({
  target: id,
  status: response.status,
  cacheControl: response.headers.get("Cache-Control"),
  validCoreMetadata: valid,
  name: meta?.name || null,
  hasPoster: Boolean(meta?.poster),
  castCount: Array.isArray(meta?.cast) ? meta.cast.length : null,
  hasImdbId: Boolean(meta?.imdb_id),
}, null, 2));
if (!valid) process.exitCode = 1;
