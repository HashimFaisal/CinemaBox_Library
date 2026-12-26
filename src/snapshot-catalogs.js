import { addonType, toCatalogItems } from "./mappers.js";

// Convert raw CinemaBox home shelves into ordered, type-safe Stremio catalog
// payloads. Images stay as direct CinemaBox URLs: no image proxy/Worker URL is
// introduced by this static build path.
export function buildSnapshotCatalogs(snapshot) {
  if (!snapshot || snapshot.schema !== 1 || typeof snapshot.version !== "string" ||
      !Array.isArray(snapshot.sections) || !snapshot.sections.length) {
    throw new TypeError("A validated CinemaBox snapshot is required");
  }

  const catalogs = [];
  const seenCatalogIds = new Set();
  for (const section of snapshot.sections) {
    const sectionId = Number(section?.id);
    if (!Number.isInteger(sectionId) || sectionId <= 0 ||
        typeof section.title !== "string" || !section.title.trim() ||
        !Array.isArray(section.data)) {
      throw new TypeError("Snapshot contains an invalid section");
    }

    const byType = new Map([["movie", []], ["series", []]]);
    for (const item of section.data) {
      const type = addonType(item?.type);
      if (type && byType.has(type)) byType.get(type).push(item);
    }

    for (const [type, items] of byType) {
      const metas = toCatalogItems(items, null, { directImages: true });
      if (!metas.length) continue;
      const id = `cbx-snapshot-${sectionId}-${type}`;
      if (seenCatalogIds.has(id)) throw new Error(`Duplicate snapshot catalog id: ${id}`);
      seenCatalogIds.add(id);
      catalogs.push({
        id,
        type,
        name: section.title.trim(),
        sectionId,
        itemCount: metas.length,
        metas,
      });
    }
  }

  return {
    schema: 1,
    version: snapshot.version,
    generatedAt: snapshot.generatedAt,
    source: "CinemaBox API",
    catalogCount: catalogs.length,
    catalogs,
  };
}
