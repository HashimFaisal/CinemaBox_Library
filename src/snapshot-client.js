// Adapter-driven snapshot reader. The consumer supplies persistent storage
// (SQLite, IndexedDB, or another device-private store); this module never assumes
// a browser API and never writes to a remote database.
const STORAGE_KEY = "cinemabox:snapshot:v1";

const validSnapshot = (value) => {
  if (!value || value.schema !== 1 || typeof value.version !== "string" ||
      !Array.isArray(value.sections) || !Array.isArray(value.catalogs)) return false;
  const sectionIds = new Set();
  if (!value.sections.every((section) => {
    const id = Number(section?.id);
    if (!Number.isInteger(id) || id <= 0 || !Array.isArray(section.data) || sectionIds.has(id)) return false;
    sectionIds.add(id);
    return true;
  })) return false;
  const catalogIds = new Set();
  return value.catalogs.every((catalog) => {
    if (!catalog || typeof catalog.id !== "string" ||
        !["movie", "series"].includes(catalog.type) || !Array.isArray(catalog.metas) ||
        catalogIds.has(catalog.id)) return false;
    catalogIds.add(catalog.id);
    return catalog.metas.every((meta) => meta?.type === catalog.type && typeof meta.id === "string");
  });
};

function applyDelta(previous, delta, manifest) {
  if (!validSnapshot(previous) || !delta || delta.schema !== 1 ||
      delta.from !== previous.version || delta.to !== manifest.version ||
      !Array.isArray(delta.upsert) || !Array.isArray(delta.removed) ||
      !Array.isArray(delta.catalogUpsert) || !Array.isArray(delta.catalogRemoved) ||
      !Array.isArray(manifest.catalogs)) return null;

  const sections = new Map(previous.sections.map((section) => [String(section.id), section]));
  for (const id of delta.removed) sections.delete(String(id));
  for (const section of delta.upsert) {
    if (!Number.isInteger(Number(section?.id)) || !Array.isArray(section?.data)) return null;
    sections.set(String(section.id), section);
  }
  const manifestIds = (manifest.sections || []).map((entry) => Number(entry?.id));
  if (manifestIds.some((id) => !Number.isInteger(id) || id <= 0) ||
      new Set(manifestIds).size !== manifestIds.length) return null;
  const ordered = manifestIds.map((id) => sections.get(String(id)));
  if (ordered.length !== manifest.sectionCount || ordered.some((section) => !section)) return null;

  const catalogs = new Map(previous.catalogs.map((catalog) => [catalog.id, catalog]));
  for (const id of delta.catalogRemoved) catalogs.delete(String(id));
  for (const catalog of delta.catalogUpsert) {
    if (!catalog || typeof catalog.id !== "string" ||
        !["movie", "series"].includes(catalog.type) || !Array.isArray(catalog.metas)) return null;
    catalogs.set(catalog.id, catalog);
  }
  const catalogIds = manifest.catalogs.map((entry) => String(entry?.id || ""));
  if (catalogIds.some((id) => !id) || new Set(catalogIds).size !== catalogIds.length) return null;
  const orderedCatalogs = catalogIds.map((id) => catalogs.get(id));
  if (orderedCatalogs.length !== manifest.catalogCount || orderedCatalogs.some((catalog) => !catalog)) return null;
  return {
    schema: 1,
    version: manifest.version,
    generatedAt: manifest.generatedAt,
    source: "CinemaBox API",
    sections: ordered,
    catalogs: orderedCatalogs,
  };
}

export async function loadSnapshot({ baseUrl, storage, fetchImpl = fetch } = {}) {
  if (!baseUrl || !storage || typeof storage.get !== "function" || typeof storage.set !== "function") {
    throw new TypeError("baseUrl and persistent storage with get/set are required");
  }
  let root = baseUrl;
  while (root.endsWith("/")) root = root.slice(0, -1);
  const read = async (path) => {
    const response = await fetchImpl(`${root}/${path}`, { headers: { Accept: "application/json" } });
    if (!response.ok) throw new Error(`snapshot_http_${response.status}`);
    return response.json();
  };

  const cached = await storage.get(STORAGE_KEY);
  try {
    const manifest = await read("manifest.json");
    if (manifest?.schema !== 1 || typeof manifest.version !== "string" ||
        !Array.isArray(manifest.sections) || !Number.isInteger(manifest.sectionCount) ||
        !Array.isArray(manifest.catalogs) || !Number.isInteger(manifest.catalogCount)) {
      throw new Error("snapshot_manifest_invalid");
    }
    if (validSnapshot(cached) && cached.version === manifest.version) return cached;

    if (validSnapshot(cached) && cached.version === manifest.previousVersion) {
      try {
        const delta = await read("delta.json");
        const updated = applyDelta(cached, delta, manifest);
        if (updated) {
          await storage.set(STORAGE_KEY, updated);
          return updated;
        }
      } catch {
        // A missing or incompatible delta falls back to the full snapshot.
      }
    }

    const current = await read("current.json");
    if (!validSnapshot(current) || current.version !== manifest.version ||
        current.sections.length !== manifest.sectionCount ||
        current.catalogs.length !== manifest.catalogCount) {
      throw new Error("snapshot_current_invalid");
    }
    await storage.set(STORAGE_KEY, current);
    return current;
  } catch (error) {
    // Offline startup: use the last complete local copy, never an empty catalog.
    if (validSnapshot(cached)) return cached;
    throw error;
  }
}

export const snapshotStorageKey = STORAGE_KEY;
