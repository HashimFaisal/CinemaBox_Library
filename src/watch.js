// Where to watch and official pages (3.27.0), from the same TMDB details
// request (append_to_response watch/providers; JustWatch data), kept in the
// record. New titles have them at once, stored ones when their TMDB record is
// refreshed (no version bump, no rebuild):
//
// - Where to watch in the Gulf (JustWatch / Reelgood): "أين تشاهده في
//   السعودية: Netflix، شاهد VIP · للإيجار: Apple TV".
// - Local cinema release (IMDb release info): "العرض في صالات السعودية: 2008-07-17".
// - Official site and Wikipedia (Arabic when it has the article, through
//   Wikidata), as page links.

export const WATCH_REGIONS = ["SA", "AE"];
const REGION_AR = { SA: "السعودية", AE: "الإمارات" };
export const WATCH_MAX = 6;

const PROVIDER_AR = {
  "Shahid VIP": "شاهد VIP",
  Shahid: "شاهد",
  "Amazon Prime Video": "Prime Video",
  "Amazon Video": "Amazon",
  "Apple TV Plus": "Apple TV+",
  "Apple TV": "Apple TV",
  "Disney Plus": "Disney+",
  "OSN+": "OSN+",
  "OSN Plus": "OSN+",
  "STARZ ON": "STARZ ON",
  "Google Play Movies": "Google Play",
  "YouTube Premium": "YouTube Premium",
  "Netflix basic with Ads": null, // the same service as Netflix
  "Netflix Standard with Ads": null,
};
const providerName = (n) => {
  const name = String(n || "").trim();
  if (!name) return null;
  return Object.prototype.hasOwnProperty.call(PROVIDER_AR, name) ? PROVIDER_AR[name] : name;
};
const names = (list) => {
  const out = [];
  for (const p of [...(Array.isArray(list) ? list : [])].sort((a, b) => (a?.display_priority ?? 99) - (b?.display_priority ?? 99))) {
    const n = providerName(p?.provider_name);
    if (n && !out.includes(n)) out.push(n);
  }
  return out.slice(0, WATCH_MAX);
};

// TMDB details -> { region, stream, free, rent, buy, link } | null (first region with any).
export function watchProviders(details) {
  const results = details?.["watch/providers"]?.results;
  if (!results || typeof results !== "object") return null;
  for (const region of WATCH_REGIONS) {
    const r = results[region];
    if (!r) continue;
    const stream = names(r.flatrate);
    const free = names([...(r.free || []), ...(r.ads || [])]);
    const rent = names(r.rent);
    const buy = names(r.buy).filter((n) => !rent.includes(n));
    if (stream.length || free.length || rent.length || buy.length) {
      return { region, stream, free, rent, buy, link: /^https:\/\/www\.themoviedb\.org\//.test(String(r.link || "")) ? r.link : null };
    }
  }
  return null;
}

export function watchLine(w) {
  if (!w) return "";
  const parts = [];
  if (w.stream.length) parts.push(w.stream.join("، "));
  if (w.free.length) parts.push(`مجاناً: ${w.free.join("، ")}`);
  if (w.rent.length) parts.push(`للإيجار: ${w.rent.join("، ")}`);
  if (w.buy.length) parts.push(`للشراء: ${w.buy.join("، ")}`);
  return `أين تشاهده في ${REGION_AR[w.region] || w.region}: ${parts.join(" · ")} (بيانات JustWatch)`;
}

// Theatrical release in the Gulf (movies): release_dates type 3 (or 2).
export function localRelease(details) {
  for (const region of WATCH_REGIONS) {
    const r = (details?.release_dates?.results || []).find((x) => x?.iso_3166_1 === region);
    const d = (r?.release_dates || []).filter((x) => [2, 3].includes(Number(x?.type))).map((x) => String(x.release_date || "").slice(0, 10)).filter((x) => /^\d{4}-\d{2}-\d{2}$/.test(x)).sort()[0];
    if (d) return { region, date: d };
  }
  return null;
}
export const localReleaseLine = (l) => (l ? `العرض في صالات ${REGION_AR[l.region] || l.region}: ${l.date}` : "");

// Official site and Wikidata id.
export function officialPages(details) {
  const homepage = /^https?:\/\/[^\s]+$/.test(String(details?.homepage || "").trim()) ? String(details.homepage).trim() : null;
  const wikidata = /^Q\d+$/.test(String(details?.external_ids?.wikidata_id || "")) ? details.external_ids.wikidata_id : null;
  return homepage || wikidata ? { homepage, wikidata } : null;
}

export const OFFICIAL_CATEGORY = "روابط رسمية";
export function officialLinks(pages, watch) {
  const links = [];
  if (pages?.homepage) links.push({ name: "الموقع الرسمي", category: OFFICIAL_CATEGORY, url: pages.homepage });
  if (pages?.wikidata) {
    // Arabic Wikipedia when it has the article, else the English one.
    links.push({ name: "ويكيبيديا", category: OFFICIAL_CATEGORY, url: `https://www.wikidata.org/wiki/Special:GoToLinkedPage/arwiki/${pages.wikidata}` });
    links.push({ name: "Wikipedia (English)", category: OFFICIAL_CATEGORY, url: `https://www.wikidata.org/wiki/Special:GoToLinkedPage/enwiki/${pages.wikidata}` });
  }
  if (watch?.link) links.push({ name: "أين تشاهده (JustWatch)", category: OFFICIAL_CATEGORY, url: watch.link });
  return links;
}
