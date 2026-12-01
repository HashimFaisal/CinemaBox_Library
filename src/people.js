// Person records (actor / director / writer pages) from TMDB.
// Identity is the TMDB person id (stable): two people with the same name are
// two different ids and never merged. Works in the filmography are linked to
// CinemaBox titles only through the verified cross-reference written by the
// identity registry (registry.js); unknown works are shown without a link.
//
// Nationality and current residence are not published by TMDB, so they are
// returned as null (shown as unavailable) instead of being derived from the
// place of birth.

import { ENRICH } from "./config.js";
import { tmdbImage } from "./tmdb.js";

export const personKey = (id) => `p1:${id}`;

const DEPARTMENTS_AR = {
  Acting: "تمثيل",
  Directing: "إخراج",
  Writing: "كتابة",
  Production: "إنتاج",
  Sound: "صوت",
  Camera: "تصوير",
  Editing: "مونتاج",
  Art: "تصميم فني",
  "Costume & Make-Up": "أزياء ومكياج",
  Crew: "طاقم",
  "Visual Effects": "مؤثرات بصرية",
  Lighting: "إضاءة",
  Creator: "صناعة الأعمال",
};

const str = (v) => (typeof v === "string" && v.trim() ? v.trim() : null);

// Age in full years at `now` (or at death).
export function ageAt(birthday, deathday = null, now = new Date()) {
  const b = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(birthday || ""));
  if (!b) return null;
  const end = deathday && /^\d{4}-\d{2}-\d{2}$/.test(deathday) ? new Date(`${deathday}T00:00:00Z`) : now;
  let age = end.getUTCFullYear() - Number(b[1]);
  const m = end.getUTCMonth() + 1;
  if (m < Number(b[2]) || (m === Number(b[2]) && end.getUTCDate() < Number(b[3]))) age--;
  return age >= 0 && age < 130 ? age : null;
}

// "Bradford, West Yorkshire, England, UK" -> { city: "Bradford", country: "UK" }
export function splitPlace(place) {
  const s = str(place);
  if (!s) return null;
  const parts = s.split(/\s*,\s*|\s*،\s*/).filter(Boolean);
  return { full: s, city: parts.length > 1 ? parts[0] : null, country: parts.length ? parts[parts.length - 1] : null };
}

function englishBio(person) {
  const list = person?.translations?.translations;
  const en = Array.isArray(list) ? list.find((t) => t?.iso_639_1 === "en") : null;
  return str(en?.data?.biography);
}

const yearOf = (d) => {
  const m = /^(\d{4})/.exec(String(d || ""));
  return m ? Number(m[1]) : null;
};

// One filmography row per work (a person may have several roles in one work).
function filmography(credits) {
  const rows = new Map();
  const add = (c, role, isCast) => {
    if (!Number.isInteger(c?.id) || (c.media_type !== "movie" && c.media_type !== "tv")) return;
    const key = `${c.media_type}:${c.id}`;
    const date = str(c.release_date) || str(c.first_air_date);
    const row = rows.get(key) || {
      kind: c.media_type,
      tmdbId: c.id,
      type: c.media_type === "movie" ? "movie" : "series",
      title: str(c.title) || str(c.name),
      originalTitle: str(c.original_title) || str(c.original_name),
      year: yearOf(date),
      date,
      poster: tmdbImage(c.poster_path, "w185"),
      rating: Number(c.vote_average) > 0 && Number(c.vote_count) > 0 ? Math.round(c.vote_average * 10) / 10 : null,
      votes: Number(c.vote_count) > 0 ? Number(c.vote_count) : null,
      characters: [],
      jobs: [],
      episodes: null,
      popularity: Number(c.popularity) || 0,
    };
    if (isCast && role && !row.characters.includes(role)) row.characters.push(role);
    if (!isCast && role && !row.jobs.includes(role)) row.jobs.push(role);
    if (Number(c.episode_count) > 0) row.episodes = (row.episodes || 0) + Number(c.episode_count);
    rows.set(key, row);
  };
  for (const c of Array.isArray(credits?.cast) ? credits.cast : []) add(c, str(c.character), true);
  for (const c of Array.isArray(credits?.crew) ? credits.crew : []) add(c, str(c.job), false);
  return [...rows.values()].sort((a, b) => (b.date || "").localeCompare(a.date || "") || b.popularity - a.popularity);
}

// Builds the person page record (without age, which depends on the current date).
export function buildPerson(p, now = Date.now()) {
  const bioAr = str(p.biography);
  const bioEn = bioAr ? null : englishBio(p);
  const works = filmography(p.combined_credits);
  // Archive footage can carry dates before the person was born: ignore them.
  const born = Number(String(p.birthday || "").slice(0, 4)) || 0;
  const thisYear = new Date(now).getUTCFullYear();
  const years = works.map((w) => w.year).filter((y) => y && y >= born && y <= thisYear);
  const department = str(p.known_for_department);
  const professions = new Set();
  if (department) professions.add(department);
  for (const w of works) {
    if (w.characters.length) professions.add("Acting");
    for (const j of w.jobs) {
      if (j === "Director") professions.add("Directing");
      else if (/Writer|Screenplay|Story|Novel|Teleplay/.test(j)) professions.add("Writing");
      else if (/Producer/.test(j)) professions.add("Production");
    }
  }
  return {
    v: 2,
    id: p.id,
    name: str(p.name),
    alsoKnownAs: (Array.isArray(p.also_known_as) ? p.also_known_as : []).filter((n) => typeof n === "string" && n.trim()).slice(0, 12),
    photo: tmdbImage(p.profile_path, "h632"),
    birthday: str(p.birthday),
    deathday: str(p.deathday),
    placeOfBirth: splitPlace(p.place_of_birth),
    nationality: null,
    residence: null,
    gender: p.gender === 1 ? "أنثى" : p.gender === 2 ? "ذكر" : null,
    biography: bioAr || bioEn || null,
    biographyLanguage: bioAr ? "ar" : bioEn ? "en" : null,
    knownFor: department ? DEPARTMENTS_AR[department] || department : null,
    professions: [...professions].map((d) => DEPARTMENTS_AR[d] || d),
    activeYears: years.length ? { from: Math.min(...years), to: Math.max(...years) } : null,
    imdbId: /^nm\d+$/.test(String(p.external_ids?.imdb_id || p.imdb_id || "")) ? p.external_ids?.imdb_id || p.imdb_id : null,
    counts: { movies: works.filter((w) => w.kind === "movie").length, series: works.filter((w) => w.kind === "tv").length },
    filmography: works,
    updatedAt: new Date(now).toISOString(),
    sources: { tmdb: `https://www.themoviedb.org/person/${p.id}` },
  };
}

// Adds the CinemaBox id (cbx_N) of works present in the library and the age.
async function finalize(registry, record, now = new Date()) {
  const out = { ...record, age: ageAt(record.birthday, record.deathday, now) };
  const lookups = out.filmography.slice(0, ENRICH.personCreditLookup);
  const items = lookups.map((w) => ({ scheme: "tmdb", ext: w.tmdbId, type: w.kind === "movie" ? "movie" : "series" }));
  let refs = [];
  if (registry && items.length) {
    refs = registry.resolveMany
      ? await registry.resolveMany(items).catch(() => [])
      : await Promise.all(items.map((it) => registry.resolve(it.scheme, it.ext, it.type).catch(() => null)));
  }
  out.filmography = out.filmography.map((w, i) => {
    const ref = i < refs.length ? refs[i] : null;
    return ref?.cbx ? { ...w, cbxId: `cbx_${ref.cbx}` } : w;
  });
  out.inLibrary = out.filmography.filter((w) => w.cbxId).length;
  return out;
}

// Returns the person record or null (unknown id). Throws TmdbError when TMDB
// fails and nothing is stored.
export async function resolvePerson({ tmdb, store, registry = null, id, now = new Date() }) {
  const key = personKey(id);
  let record = null;
  try {
    record = await store.get(key);
  } catch {
    record = null;
  }
  if (!record || record.v !== 2) {
    const p = await tmdb.person(id);
    if (!p || !Number.isInteger(p.id)) return null;
    record = buildPerson(p, now.getTime());
    await store.put(key, record, ENRICH.ttl.person);
  }
  return finalize(registry, record, now);
}
