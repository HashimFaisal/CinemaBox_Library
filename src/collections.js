// Nuvio collections (3.16.0): a ready file to import in Nuvio
// (nuvio.tv -> Account -> Collections -> Import). Each folder points at one
// of the addon's own home rows, in the shape of the Nuvio collections blob
// (https://nuvio.tv/docs/server-api#collections): catalogSources
// {addonId, type, catalogId}, mirrored in "sources" with provider "addon"
// for newer builds. Built at deploy time into a static file
// (public/nuvio-collections.json), so it never reaches the Worker.

import { WORLD_SECTIONS, worldRowId } from "./worldsections.js";

const GROUPS = [
  ["cbx-col-discover", "الجديد", ["cbx-new-movies", "cbx-latest-movies", "cbx-latest-series"]],
  ["cbx-col-horror", "رعب", ["cbx-world-movie-horror", "cbx-world-series-horror"]],
  ["cbx-col-streaming", "الشائع ومنصات البث", ["popular-movies", "popular-series", "cbx-on-netflix", "cbx-on-netflix-series", "cbx-on-shahid", "cbx-on-shahid-series", "cbx-on-osn", "cbx-on-osn-series", "cbx-on-disney", "cbx-on-disney-series", "cbx-on-prime", "cbx-on-prime-series", "cbx-on-apple", "cbx-on-apple-series", "cbx-on-starz", "cbx-on-starz-series"]],
  ["cbx-col-arabic", "عربي", ["cbx-series-arabic", "cbx-ramadan", "cbx-movies-arabic"]],
  ["cbx-col-world", "تركي وآسيوي وهندي", ["cbx-series-turkish", "cbx-movies-turkish", "cbx-series-asian", "cbx-movies-asian", "cbx-movies-indian", "cbx-series-indian"]],
  // World sections (worldsections.js): one folder group per type.
  ["cbx-col-world-movies", "أفلام عالمية", WORLD_SECTIONS.movie.map((s) => worldRowId("movie", s.key))],
  ["cbx-col-world-series", "مسلسلات عالمية", WORLD_SECTIONS.series.map((s) => worldRowId("series", s.key))],
  ["cbx-col-family", "أنمي وعائلة", ["cbx-anime", "cbx-anime-movies", "cbx-movies-animation", "cbx-movies-dubbed", "cbx-cartoon"]],
  ["cbx-col-shows", "وثائقيات وبرامج", ["cbx-documentaries", "cbx-tv-shows", "cbx-plays"]],
];
const MORE = ["cbx-col-more", "المزيد"];

// Only rows a client can open without a required filter (home rows).
const openable = (c) => c && c.showInHome !== false && !(c.extra || []).some((e) => e.isRequired);

function folder(addonId, c) {
  return {
    id: `folder-${c.id}`,
    title: c.name,
    tileShape: "POSTER",
    hideTitle: false,
    catalogSources: [{ addonId, type: c.type, catalogId: c.id }],
    sources: [{ provider: "addon", addonId, type: c.type, catalogId: c.id }],
  };
}

export function nuvioCollections(manifest) {
  const addonId = manifest.id;
  const rows = (manifest.catalogs || []).filter(openable);
  const byId = new Map(rows.map((c) => [c.id, c]));
  const used = new Set();
  const out = [];
  const add = (id, title, list) => {
    const folders = list.filter((c) => c && !used.has(`${c.type}/${c.id}`)).map((c) => {
      used.add(`${c.type}/${c.id}`);
      return folder(addonId, c);
    });
    if (folders.length) out.push({ id, title, pinToTop: false, viewMode: "TABBED_GRID", showAllTab: true, folders });
  };
  for (const [id, title, ids] of GROUPS) add(id, title, ids.map((x) => byId.get(x)));
  add(MORE[0], MORE[1], rows.filter((c) => !used.has(`${c.type}/${c.id}`)));
  return out;
}
