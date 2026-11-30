// Strict validators mirroring the Nuvio Enhanced parsers
// (AddonManifestParser / MetaDetailsParser / catalog parsing). Each function
// returns a list of problems (empty = valid).

const SCALAR_META_FIELDS = [
  "id", "type", "name", "imdb_id", "poster", "background", "logo", "description", "releaseInfo",
  "released", "lastAirDate", "status", "imdbRating", "runtime", "country", "awards", "language", "website", "posterShape",
];

const isNonEmptyString = (v) => typeof v === "string" && v.trim().length > 0;
const isHttps = (v) => typeof v === "string" && /^https:\/\/\S+$/.test(v);

export function validateManifest(m) {
  const p = [];
  if (!isNonEmptyString(m?.id)) p.push("manifest.id");
  if (!/^\d+\.\d+\.\d+$/.test(m?.version || "")) p.push("manifest.version semver");
  if (!isNonEmptyString(m?.name)) p.push("manifest.name");
  if (!Array.isArray(m?.types) || !m.types.length) p.push("manifest.types");
  if (!Array.isArray(m?.resources)) p.push("manifest.resources");
  const ids = new Set();
  for (const c of m?.catalogs || []) {
    const key = `${c.type}/${c.id}`;
    if (ids.has(key)) p.push(`duplicate catalog ${key}`);
    ids.add(key);
    if (!isNonEmptyString(c.id) || !isNonEmptyString(c.type) || !isNonEmptyString(c.name)) p.push(`catalog fields ${key}`);
    for (const e of c.extra || []) {
      if (!isNonEmptyString(e.name)) p.push(`extra name ${key}`);
      if (e.isRequired !== undefined && typeof e.isRequired !== "boolean") p.push(`extra isRequired ${key}`);
      if (e.options !== undefined && (!Array.isArray(e.options) || !e.options.every(isNonEmptyString))) p.push(`extra options ${key}`);
      if (e.isRequired && e.name === "genre" && !(e.options || []).length) p.push(`required genre without options ${key}`);
    }
  }
  const metaRes = (m?.resources || []).find((r) => (typeof r === "string" ? r : r?.name) === "meta");
  if (!metaRes) p.push("meta resource missing");
  return p;
}

function validateCommonMeta(meta, where) {
  const p = [];
  for (const field of SCALAR_META_FIELDS) {
    if (meta[field] !== undefined && typeof meta[field] !== "string") p.push(`${where}.${field} must be string`);
  }
  for (const field of ["poster", "background", "logo"]) {
    if (meta[field] !== undefined && !isHttps(meta[field])) p.push(`${where}.${field} must be https url`);
  }
  if (meta.genres !== undefined && (!Array.isArray(meta.genres) || !meta.genres.every(isNonEmptyString))) p.push(`${where}.genres`);
  if (meta.imdbRating !== undefined && !Number.isFinite(Number(meta.imdbRating))) p.push(`${where}.imdbRating numeric string`);
  if (meta.released !== undefined && Number.isNaN(Date.parse(meta.released))) p.push(`${where}.released ISO`);
  if (meta.posterShape !== undefined && !["poster", "landscape", "square"].includes(meta.posterShape)) p.push(`${where}.posterShape`);
  return p;
}

export function validateCatalogResponse(body, catalogType) {
  const p = [];
  if (!body || !Array.isArray(body.metas)) return ["metas must be array"];
  const ids = new Set();
  body.metas.forEach((m, i) => {
    const where = `metas[${i}]`;
    if (!/^(cbx_\d+|tt\d{5,}|tmdb:\d+)$/.test(m?.id || "")) p.push(`${where}.id`);
    if (m?.type !== "movie" && m?.type !== "series") p.push(`${where}.type`);
    if (!isNonEmptyString(m?.name)) p.push(`${where}.name`);
    if (ids.has(m?.id)) p.push(`${where} duplicate id ${m.id}`);
    ids.add(m?.id);
    p.push(...validateCommonMeta(m || {}, where));
  });
  void catalogType;
  return p;
}

export function validateMetaResponse(body, type, id) {
  const p = [];
  const meta = body?.meta;
  if (!meta || typeof meta !== "object") return ["meta object missing"];
  if (meta.id !== id) p.push(`meta.id ${meta.id} != ${id}`);
  if (meta.type !== type) p.push(`meta.type ${meta.type} != ${type}`);
  if (!isNonEmptyString(meta.name)) p.push("meta.name");
  p.push(...validateCommonMeta(meta, "meta"));
  if (meta.runtime !== undefined && !/^\d+ min$/.test(meta.runtime)) p.push("meta.runtime format");
  for (const f of ["cast", "director", "writer"]) {
    if (meta[f] !== undefined && (!Array.isArray(meta[f]) || !meta[f].every(isNonEmptyString))) p.push(`meta.${f}`);
  }
  if (meta.imdb_id !== undefined && !/^tt\d+$/.test(meta.imdb_id)) p.push("meta.imdb_id");
  for (const t of meta.trailers || []) if (!/^[A-Za-z0-9_-]{11}$/.test(t?.source || "") || t?.type !== "Trailer") p.push("meta.trailers");
  const extras = meta.app_extras;
  if (extras !== undefined) {
    if (typeof extras !== "object" || Array.isArray(extras)) p.push("app_extras object");
    if (extras?.certification !== undefined && typeof extras.certification !== "string") p.push("app_extras.certification");
    for (const group of ["cast", "directors", "writers"]) {
      if (extras?.[group] !== undefined && !Array.isArray(extras[group])) p.push(`app_extras.${group} array`);
      for (const c of extras?.[group] || []) {
        if (!isNonEmptyString(c?.name)) p.push(`app_extras.${group}.name`);
        if (c?.photo !== undefined && !isHttps(c.photo)) p.push(`app_extras.${group}.photo`);
        if (c?.character !== undefined && !isNonEmptyString(c.character)) p.push(`app_extras.${group}.character`);
        if (c?.tmdbId !== undefined && !(Number.isInteger(c.tmdbId) && c.tmdbId > 0)) p.push(`app_extras.${group}.tmdbId`);
      }
    }
    if (extras?.lastAirDate !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(extras.lastAirDate)) p.push("app_extras.lastAirDate");
    if (extras?.seasonPosters !== undefined) {
      for (const [k, v] of Object.entries(extras.seasonPosters)) if (!/^\d+$/.test(k) || !isHttps(v)) p.push("app_extras.seasonPosters");
    }
  }
  if (type === "series") {
    if (!Array.isArray(meta.videos)) p.push("series videos array");
    const vids = new Set();
    for (const [i, v] of (meta.videos || []).entries()) {
      const where = `videos[${i}]`;
      if (!Number.isInteger(v.season) || v.season < 0) p.push(`${where}.season`);
      if (!Number.isInteger(v.episode) || v.episode < 1) p.push(`${where}.episode`);
      if (v.id !== `${id}:${v.season}:${v.episode}`) p.push(`${where}.id ${v.id}`);
      if (vids.has(v.id)) p.push(`${where} duplicate ${v.id}`);
      vids.add(v.id);
      if (!isNonEmptyString(v.title)) p.push(`${where}.title`);
      if (v.thumbnail !== undefined && !isHttps(v.thumbnail)) p.push(`${where}.thumbnail`);
      if (v.runtime !== undefined && !Number.isInteger(v.runtime)) p.push(`${where}.runtime`);
    }
  } else if (meta.videos !== undefined) {
    p.push("movie must not have videos");
  }
  return p;
}
