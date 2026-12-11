// Nuvio collections (3.16.0): a ready file to import in Nuvio
// (nuvio.tv -> Account -> Collections -> Import). Each folder points at one
// of the addon's own home rows, in the shape of the Nuvio collections blob
// (https://nuvio.tv/docs/server-api#collections): catalogSources
// {addonId, type, catalogId}, mirrored in "sources" with provider "addon"
// for newer builds. Built at deploy time into a static file
// (public/nuvio-collections.json), so it never reaches the Worker.

const GROUPS = [
  ["cbx-col-discover", "اكتشف", ["cbx-trending", "cbx-recently-added", "cbx-latest-movies", "cbx-latest-series", "cbx-new-episodes", "cbx-coming-episodes"]],
  ["cbx-col-streaming", "منصات البث", ["cbx-on-netflix", "cbx-on-shahid"]],
  ["cbx-col-arabic", "عربي", ["cbx-series-arabic", "cbx-ramadan", "cbx-movies-arabic", "cbx-arabic-comedy"]],
  ["cbx-col-world", "عالمي", ["cbx-series-turkish", "cbx-series-asian", "cbx-movies-foreign", "cbx-series-foreign", "cbx-movies-indian"]],
  ["cbx-col-genres", "حسب النوع", ["cbx-popular-action", "cbx-popular-comedy", "cbx-popular-thriller", "cbx-popular-horror", "cbx-series-horror", "cbx-documentaries", "cbx-tv-shows"]],
  ["cbx-col-family", "أنمي وعائلة", ["cbx-anime", "cbx-movies-animation", "cbx-cartoon"]],
  ["cbx-col-picks", "مختارات", ["cbx-col-marvel", "cbx-col-top250", "cbx-top-imdb-movies", "cbx-top-imdb-series"]],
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
