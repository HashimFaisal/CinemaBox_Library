// Verified season ledger (3.34.0). Upstash Redis is the production store; the D1 adapter remains for tests.
//
// The permanent, global list of the season ids of every series. Every row was
// verified with CinemaBox (/shows/dynamic/{show}?season_id={id} answers with
// that season only when it belongs to the show), so the ledger never holds a
// guessed season. Rows are never expired: a season found once stays listed.
//
// Sources, strongest first:
//   iraq     CinemaBox's own season list, read on an Iraqi network (the only
//            networks CinemaBox lists seasons to) by the CinemaBox plugin or by
//            scripts/iraq-season-sync.mjs, then verified id by id here.
//   current  the current season CinemaBox names in the series details.
//   probe    found by probing the ids around a known season id.
// A series whose list was confirmed from Iraq (series_season_lists.iraq_at)
// is complete: its page lists exactly CinemaBox's seasons.
//
// Without D1 (tests, local runs) createSeasonLedger returns null and the
// callers keep the previous store keys.

// Series per knownMany call.
export const KNOWN_MAX = 500;

const RANK = { probe: 1, current: 2, iraq: 3 };
const now = () => Math.floor(Date.now() / 1000);

const SAVE_SQL =
  "INSERT INTO series_seasons (season_id, cbx, number, poster, source, verified_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6) " +
  "ON CONFLICT (season_id) DO UPDATE SET cbx = excluded.cbx, number = excluded.number, " +
  "poster = CASE WHEN excluded.poster <> '' THEN excluded.poster ELSE series_seasons.poster END, " +
  "source = CASE WHEN (CASE excluded.source WHEN 'iraq' THEN 3 WHEN 'current' THEN 2 ELSE 1 END) >= " +
  "(CASE series_seasons.source WHEN 'iraq' THEN 3 WHEN 'current' THEN 2 ELSE 1 END) OR excluded.cbx <> series_seasons.cbx " +
  "THEN excluded.source ELSE series_seasons.source END, verified_at = excluded.verified_at";

const LIST_SQL = (column) =>
  `INSERT INTO series_season_lists (cbx, ${column}) VALUES (?1, ?2) ON CONFLICT (cbx) DO UPDATE SET ${column} = excluded.${column}`;

function cleanSeason(season, source) {
  const id = Number(season?.id);
  const number = Number(season?.number);
  if (!Number.isInteger(id) || id <= 0 || !Number.isInteger(number) || number < 0) return null;
  return { id, number, poster: typeof season.poster === "string" ? season.poster : "", source: RANK[season.source] ? season.source : source };
}

function createStoreSeasonLedger(store) {
  if (!store || typeof store.get !== "function" || typeof store.put !== "function") return null;
  const keyOf = (cbx) => `season-ledger:${Number(cbx)}`;
  const idsKey = "season-ledger:series";
  const read = async (cbx) => (await store.get(keyOf(cbx))) || { seasons: [], iraqAt: null, iraqCount: null, probeAt: null, openedAt: null };
  async function update(cbx, change) {
    const show = Number(cbx);
    if (!Number.isInteger(show) || show <= 0) return null;
    const lock = `season-ledger:lock:${show}`;
    let acquired = false;
    if (typeof store.putIfAbsent === "function") {
      for (let i = 0; i < 20 && !acquired; i++) {
        acquired = await store.putIfAbsent(lock, Date.now(), 15);
        if (!acquired) await new Promise((resolve) => setTimeout(resolve, 25));
      }
    } else acquired = true;
    if (!acquired) return null;
    try {
      const current = await read(show);
      const next = change({ ...current, seasons: [...(current.seasons || [])] });
      await store.put(keyOf(show), next);
      if (typeof store.addToSet === "function") await store.addToSet(idsKey, show);
      return next;
    } finally {
      if (acquired && typeof store.delete === "function") await store.delete(lock).catch(() => {});
    }
  }
  return {
    async get(cbx) {
      const row = await read(cbx);
      return { seasons: (row.seasons || []).map((s) => ({ ...s })), iraqAt: row.iraqAt || null, iraqCount: row.iraqCount ?? null, probeAt: row.probeAt || null };
    },
    async save(cbx, seasons, source = "probe") {
      const rows = (Array.isArray(seasons) ? seasons : []).map((s) => cleanSeason(s, source)).filter(Boolean);
      if (!rows.length) return 0;
      await update(cbx, (row) => {
        const byId = new Map((row.seasons || []).map((s) => [Number(s.id), s]));
        for (const season of rows) {
          const old = byId.get(season.id);
          const chosenSource = old && RANK[old.source] > RANK[season.source] ? old.source : season.source;
          byId.set(season.id, {
            id: season.id, number: season.number,
            poster: season.poster || old?.poster || "",
            source: chosenSource,
          });
        }
        row.seasons = [...byId.values()].sort((a, b) => a.number - b.number || a.id - b.id);
        return row;
      });
      return rows.length;
    },
    async confirmIraq(cbx, count) {
      await update(cbx, (row) => ({ ...row, iraqAt: now(), iraqCount: Number(count) || 0 }));
    },
    async probed(cbx) { await update(cbx, (row) => ({ ...row, probeAt: now() })); },
    async opened(cbx) { await update(cbx, (row) => ({ ...row, openedAt: now() })); },
    async wanted(limit = 200) {
      const ids = typeof store.getSet === "function" ? await store.getSet(idsKey) : [];
      const rows = await Promise.all(ids.map(async (id) => ({ id: Number(id), row: await read(id) })));
      return rows.filter(({ row }) => row.openedAt && (!row.iraqAt || row.iraqAt < row.openedAt - 86400))
        .sort((a, b) => Number(b.row.openedAt) - Number(a.row.openedAt))
        .slice(0, Math.max(1, Math.min(1000, Number(limit) || 200))).map(({ id }) => id);
    },
    async knownMany(list) {
      const shows = [...new Set((Array.isArray(list) ? list : []).map(Number).filter((n) => Number.isInteger(n) && n > 0))].slice(0, KNOWN_MAX);
      const rows = await Promise.all(shows.map(async (cbx) => [cbx, await read(cbx)]));
      return Object.fromEntries(rows.map(([cbx, row]) => [cbx, { ids: (row.seasons || []).map((s) => Number(s.id)), reported: Boolean(row.iraqAt) }]));
    },
    async status() {
      const ids = typeof store.getSet === "function" ? await store.getSet(idsKey) : [];
      const rows = await Promise.all(ids.map((id) => read(id)));
      const bySource = {};
      let iraq = 0, wanted = 0, lastIraq = 0;
      for (const row of rows) {
        for (const season of row.seasons || []) {
          const source = season.source || "probe";
          const item = bySource[source] || (bySource[source] = { seasons: 0, series: 0 });
          item.seasons++;
        }
        if (row.seasons?.length) {
          const sourceShows = new Set((row.seasons || []).map((s) => s.source || "probe"));
          for (const source of sourceShows) bySource[source].series++;
        }
        if (row.iraqAt) { iraq++; lastIraq = Math.max(lastIraq, row.iraqAt); }
        if (row.openedAt && (!row.iraqAt || row.iraqAt < row.openedAt - 86400)) wanted++;
      }
      return { seasons: bySource, seriesConfirmedFromIraq: iraq, seriesWaitingForIraq: wanted, lastIraqSync: lastIraq ? new Date(lastIraq * 1000).toISOString() : null };
    },
  };
}

export function createSeasonLedger(db) {
  if (!db || typeof db.prepare !== "function") return createStoreSeasonLedger(db);
  return {
    // { seasons: [{ id, number, poster, source }], iraqAt, iraqCount, probeAt }
    async get(cbx) {
      const show = Number(cbx);
      const [rows, list] = await Promise.all([
        db.prepare("SELECT season_id, number, poster, source FROM series_seasons WHERE cbx = ?1 ORDER BY number, season_id").bind(show).all(),
        db.prepare("SELECT iraq_at, iraq_count, probe_at FROM series_season_lists WHERE cbx = ?1").bind(show).first(),
      ]);
      const seasons = (rows?.results || []).map((r) => ({ id: Number(r.season_id), number: Number(r.number), poster: r.poster || "", source: r.source }));
      return {
        seasons,
        iraqAt: list?.iraq_at ? Number(list.iraq_at) : null,
        iraqCount: list?.iraq_count != null ? Number(list.iraq_count) : null,
        probeAt: list?.probe_at ? Number(list.probe_at) : null,
      };
    },
    // Verified seasons of one series. source applies to entries without one.
    async save(cbx, seasons, source = "probe") {
      const show = Number(cbx);
      const at = now();
      const rows = (Array.isArray(seasons) ? seasons : []).map((s) => cleanSeason(s, source)).filter(Boolean);
      if (!rows.length) return 0;
      await db.batch(rows.map((s) => db.prepare(SAVE_SQL).bind(s.id, show, s.number, s.poster, s.source, at)));
      return rows.length;
    },
    // CinemaBox's complete list (Iraq) was read and every id of it verified.
    async confirmIraq(cbx, count) {
      await db.prepare(
        "INSERT INTO series_season_lists (cbx, iraq_at, iraq_count) VALUES (?1, ?2, ?3) ON CONFLICT (cbx) DO UPDATE SET iraq_at = excluded.iraq_at, iraq_count = excluded.iraq_count",
      ).bind(Number(cbx), now(), Number(count) || 0).run();
    },
    async probed(cbx) {
      await db.prepare(LIST_SQL("probe_at")).bind(Number(cbx), now()).run();
    },
    // A series page was built without a list confirmed from Iraq: the Iraqi
    // sync reads it first (wanted()).
    async opened(cbx) {
      await db.prepare(LIST_SQL("opened_at")).bind(Number(cbx), now()).run();
    },
    // Series opened in an app whose season list was never confirmed from
    // Iraq, or not since they were opened, most recent first.
    async wanted(limit = 200) {
      const rows = await db
        .prepare("SELECT cbx FROM series_season_lists WHERE opened_at IS NOT NULL AND (iraq_at IS NULL OR iraq_at < opened_at - 86400) ORDER BY opened_at DESC LIMIT ?1")
        .bind(Math.max(1, Math.min(1000, Number(limit) || 200)))
        .all();
      return (rows?.results || []).map((r) => Number(r.cbx));
    },
    // Known season ids of many series at once (the Iraqi sync compares
    // CinemaBox's lists with them and reports only the differences).
    // { [cbx]: { ids: [...], reported: bool } }
    async knownMany(list) {
      const shows = [...new Set((Array.isArray(list) ? list : []).map(Number).filter((n) => Number.isInteger(n) && n > 0))].slice(0, KNOWN_MAX);
      const out = {};
      for (const cbx of shows) out[cbx] = { ids: [], reported: false };
      for (let i = 0; i < shows.length; i += 90) {
        const part = shows.slice(i, i + 90);
        const marks = part.map((_, j) => `?${j + 1}`).join(",");
        const [rows, lists] = await Promise.all([
          db.prepare(`SELECT cbx, season_id FROM series_seasons WHERE cbx IN (${marks})`).bind(...part).all(),
          db.prepare(`SELECT cbx, iraq_at FROM series_season_lists WHERE cbx IN (${marks}) AND iraq_at IS NOT NULL`).bind(...part).all(),
        ]);
        for (const r of rows?.results || []) out[Number(r.cbx)]?.ids.push(Number(r.season_id));
        for (const r of lists?.results || []) if (out[Number(r.cbx)]) out[Number(r.cbx)].reported = true;
      }
      return out;
    },
    async status() {
      const [seasons, lists] = await Promise.all([
        db.prepare("SELECT source, COUNT(*) AS n, COUNT(DISTINCT cbx) AS shows FROM series_seasons GROUP BY source").all(),
        db.prepare(
          "SELECT COUNT(*) AS lists, SUM(CASE WHEN iraq_at IS NOT NULL THEN 1 ELSE 0 END) AS iraq, MAX(iraq_at) AS last_iraq, " +
            "SUM(CASE WHEN opened_at IS NOT NULL AND (iraq_at IS NULL OR iraq_at < opened_at - 86400) THEN 1 ELSE 0 END) AS wanted FROM series_season_lists",
        ).first(),
      ]);
      const bySource = {};
      for (const r of seasons?.results || []) bySource[r.source] = { seasons: Number(r.n), series: Number(r.shows) };
      return {
        seasons: bySource,
        seriesConfirmedFromIraq: Number(lists?.iraq || 0),
        seriesWaitingForIraq: Number(lists?.wanted || 0),
        lastIraqSync: lists?.last_iraq ? new Date(Number(lists.last_iraq) * 1000).toISOString() : null,
      };
    },
  };
}
