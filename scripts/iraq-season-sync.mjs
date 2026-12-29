#!/usr/bin/env node
// Iraqi season sync (3.34.0).
//
// CinemaBox lists the seasons of a series only to Iraqi networks; the addon
// runs on Cloudflare, outside Iraq, where CinemaBox shows only the current
// season. A season uploaded long after the first one gets an id far from the
// first season's id (القبيحة: season 1 = 23578, season 2 = 24870), so the
// addon cannot find it by itself. This script runs on a computer or phone on an
// Iraqi network, reads CinemaBox's own season list of EVERY series, and sends
// to the addon only the lists it does not already have. The addon verifies
// every season id with CinemaBox before storing it (src/seasons.js
// reportSeasons) and keeps it in the shared Upstash season ledger.
//
// Usage (Node.js 18 or newer):
//   node scripts/iraq-season-sync.mjs              every series
//   node scripts/iraq-season-sync.mjs --wanted     only series opened in an app
//                                                  whose list is not confirmed yet
//   options: --concurrency=6  --limit=N  --addon=https://YOUR-VERCEL-DOMAIN
//
// Run it once a day (Windows Task Scheduler, cron, Termux on Android): see
// README "مزامنة المواسم من العراق". Nothing about the user is sent: only
// CinemaBox series ids and season ids.

const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const m = /^--([^=]+)(?:=(.*))?$/.exec(a);
    return m ? [m[1], m[2] ?? true] : [a, true];
  }),
);
const ADDON = String(args.addon || process.env.CBX_ADDON_URL || "").replace(/\/+$/, "");
const BASES = ["https://cinema.albox.co/api/v4", "https://pucinema.albox.co/api/v4"];
const HEADERS = { Accept: "application/json", "Accept-Language": "ar", "User-Agent": "okhttp/4.12.0" };
const CONCURRENCY = Math.max(1, Math.min(12, Number(args.concurrency) || 6));
const LIMIT = Number(args.limit) > 0 ? Number(args.limit) : Infinity;
// A series with several seasons on every network: when CinemaBox lists its
// seasons here, this device is on an Iraqi network.
const CHECK_SHOW = 21315; // Breaking Bad, 5 seasons
const REPORT_TRIES = 6;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getJson(url, { headers = HEADERS, tries = 3, timeout = 20000 } = {}) {
  let last;
  for (let i = 0; i < tries; i++) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeout);
    try {
      const res = await fetch(url, { headers, signal: ctl.signal });
      if (res.status === 400 || res.status === 404) return null;
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch (err) {
      last = err;
      await sleep(800 * (i + 1));
    } finally {
      clearTimeout(timer);
    }
  }
  throw last;
}

async function cinemabox(path) {
  let last;
  for (const base of BASES) {
    try {
      return await getJson(`${base}/${path}`);
    } catch (err) {
      last = err;
    }
  }
  throw last;
}

// Season ids CinemaBox lists in the details (seasonPoster cards).
export function seasonCards(details) {
  const ids = [];
  for (const section of Array.isArray(details?.sections) ? details.sections : []) {
    for (const card of Array.isArray(section?.data) ? section.data : []) {
      const isSeason = String(card?.card_type || "").toLowerCase() === "seasonposter" || String(card?.type || "").toUpperCase() === "SEASON";
      const id = Number(card?.id);
      if (isSeason && Number.isInteger(id) && id > 0 && !ids.includes(id)) ids.push(id);
    }
  }
  return ids;
}

// The season list of a series as CinemaBox shows it in Iraq. A series
// without season cards has one season: its current one.
export function iraqiList(details) {
  const cards = seasonCards(details);
  if (cards.length) return cards;
  const current = Number(details?.post_info?.current_season_id);
  return Number.isInteger(current) && current > 0 ? [current] : [];
}

async function allSeries() {
  const ids = [];
  const seen = new Set();
  for (let page = 1; page <= 200; page++) {
    const data = await cinemabox(`search?type=SERIES&page_size=1000&page_number=${page}`);
    const results = Array.isArray(data?.results) ? data.results : [];
    if (!results.length) break;
    for (const r of results) {
      const id = Number(r?.id);
      if (String(r?.type).toUpperCase() === "SERIES" && Number.isInteger(id) && id > 0 && !seen.has(id)) {
        seen.add(id);
        ids.push(id);
      }
    }
  }
  return ids;
}

async function pool(items, n, fn) {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        await fn(items[i], i);
      }
    }),
  );
}

async function report(show, ids) {
  // The addon verifies a limited number of ids per call: repeat until none
  // is pending.
  for (let i = 0; i < REPORT_TRIES; i++) {
    const res = await getJson(`${ADDON}/_cbx/report/${show}/${ids.join(",")}.json`, { headers: { Accept: "application/json" }, tries: 2, timeout: 60000 }).catch(() => null);
    if (res && res.pending === 0) return res;
    await sleep(1500 * (i + 1));
  }
  return null;
}

async function main() {
  if (!ADDON) throw new Error("Set CBX_ADDON_URL or pass --addon=https://YOUR-VERCEL-DOMAIN");
  const check = await cinemabox(`shows/shows/dynamic/${CHECK_SHOW}`).catch(() => null);
  if (seasonCards(check).length < 2) {
    console.error("هذا الجهاز ليس على شبكة عراقية (سينما بوكس لا تعرض قائمة المواسم هنا). شغّل السكربت على جهاز متصل بالإنترنت داخل العراق.");
    console.error("This device is not on an Iraqi network: CinemaBox does not list seasons here.");
    process.exit(2);
  }

  const wanted = await getJson(`${ADDON}/_cbx/seasons/wanted.json?limit=1000`, { headers: { Accept: "application/json" } }).catch(() => null);
  const wantedIds = Array.isArray(wanted?.ids) ? wanted.ids : [];
  let shows = args.wanted ? wantedIds : [...new Set([...wantedIds, ...(await allSeries())])];
  shows = shows.slice(0, LIMIT);
  console.log(`المسلسلات: ${shows.length} (منها ${wantedIds.length} فُتحت في التطبيق ولم تُؤكَّد بعد)`);

  // What the addon already knows, 500 series per request.
  const known = {};
  for (let i = 0; i < shows.length; i += 500) {
    const part = shows.slice(i, i + 500);
    const res = await getJson(`${ADDON}/_cbx/seasons/known/${part.join(",")}.json`, { headers: { Accept: "application/json" } }).catch(() => null);
    Object.assign(known, res?.shows || {});
  }

  const stats = { read: 0, unchanged: 0, reported: 0, added: 0, rejected: 0, failed: 0, unreadable: 0 };
  const failed = [];
  const started = Date.now();
  await pool(shows, CONCURRENCY, async (show, i) => {
    const details = await cinemabox(`shows/shows/dynamic/${show}`).catch(() => null);
    if (!details?.post_info) {
      stats.unreadable++;
      return;
    }
    stats.read++;
    const ids = iraqiList(details).slice(0, 100);
    if (!ids.length) return;
    const k = known[show];
    if (k?.reported && ids.every((id) => k.ids.includes(id))) {
      stats.unchanged++;
    } else {
      const res = await report(show, ids);
      if (!res) {
        stats.failed++;
        failed.push(show);
      } else {
        stats.reported++;
        stats.added += res.added || 0;
        stats.rejected += res.rejected || 0;
      }
    }
    if ((i + 1) % 500 === 0) {
      const min = ((Date.now() - started) / 60000).toFixed(1);
      console.log(`… ${i + 1}/${shows.length} (${min} دقيقة) مواسم جديدة: ${stats.added}`);
    }
  });

  console.log("— النتيجة —");
  console.log(`قُرئ: ${stats.read} | بلا تغيير: ${stats.unchanged} | أُرسل: ${stats.reported} | مواسم أُضيفت: ${stats.added} | مرفوض بعد التحقق: ${stats.rejected} | فشل الإرسال: ${stats.failed} | تعذرت قراءته: ${stats.unreadable}`);
  if (failed.length) console.log(`أعد التشغيل لاحقاً لهذه المسلسلات: ${failed.slice(0, 50).join(",")}${failed.length > 50 ? " …" : ""}`);
  process.exit(stats.failed ? 1 : 0);
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith("iraq-season-sync.mjs")) {
  main().catch((err) => {
    console.error("خطأ:", err?.message || err);
    process.exit(1);
  });
}
