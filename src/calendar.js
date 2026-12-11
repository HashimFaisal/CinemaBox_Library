// Release calendar of the website (3.31.0, like Trakt's calendar): the
// episodes that air this week and the ones that just aired, by day, from the
// "new episodes" and "coming episodes" home rows and the stored TMDB records.
//
//   /api/calendar.json -> { from, to, days: [{ date, items: [entry] }] }

export const CALENDAR_ROWS = ["cbx-new-episodes", "cbx-coming-episodes"];
export const CALENDAR_PAST_DAYS = 7;
export const CALENDAR_NEXT_DAYS = 14;

const DAY = 86400000;
const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10);

// One entry per show: the next episode when it airs in the window, else the
// last aired one. Nothing for shows without a date in the window.
export function calendarEntry(meta, record, now = Date.now()) {
  if (!meta?.id || !record) return null;
  const from = isoDay(now - CALENDAR_PAST_DAYS * DAY);
  const to = isoDay(now + CALENDAR_NEXT_DAYS * DAY);
  const inWindow = (d) => typeof d === "string" && d >= from && d <= to;
  const next = record.nextEpisode;
  let ep = null;
  if (next && inWindow(next.airDate)) ep = { season: next.season ?? null, episode: next.episode ?? null, episodeName: next.name || null, date: next.airDate, upcoming: next.airDate > isoDay(now) };
  else if (inWindow(record.lastAirDate)) {
    let last = null;
    const seasons = record.episodes && typeof record.episodes === "object" ? record.episodes : {};
    for (const [season, list] of Object.entries(seasons)) {
      for (const e of Array.isArray(list) ? list : []) if (e?.airDate === record.lastAirDate) last = { season: Number(season), episode: e.e ?? null, episodeName: e.name || null, still: e.still || null };
    }
    ep = { season: last?.season ?? null, episode: last?.episode ?? null, episodeName: last?.episodeName || null, still: last?.still || null, date: record.lastAirDate, upcoming: false };
  }
  if (!ep) return null;
  const finale = Boolean(ep.upcoming === false && record.status && /ended|canceled/i.test(record.status) && ep.date === record.lastAirDate);
  const premiere = ep.episode === 1;
  return {
    id: meta.id,
    name: meta.name || record.titles?.ar || record.titles?.en || null,
    en: record.titles?.en || null,
    poster: meta.poster || null,
    background: meta.background || null,
    network: typeof record.networks?.[0] === "string" ? record.networks[0] : record.networks?.[0]?.name || null,
    ...ep,
    premiere,
    finale,
  };
}

export function calendarDays(entries, now = Date.now()) {
  const byDay = new Map();
  for (const e of entries) {
    if (!e) continue;
    if (!byDay.has(e.date)) byDay.set(e.date, []);
    if (!byDay.get(e.date).some((x) => x.id === e.id)) byDay.get(e.date).push(e);
  }
  const days = [...byDay.keys()].sort().map((date) => ({ date, items: byDay.get(date) }));
  return { from: isoDay(now - CALENDAR_PAST_DAYS * DAY), to: isoDay(now + CALENDAR_NEXT_DAYS * DAY), today: isoDay(now), days };
}
