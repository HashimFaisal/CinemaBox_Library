import { mkdir, writeFile } from "node:fs/promises";

const hosts = [
  { name: "pucinema", base: "https://pucinema.albox.co/api/v4" },
  { name: "cinema", base: "https://cinema.albox.co/api/v4" }
];
const series = [
  { id: "17950", title: "الدبور", expectedSeasonIds: ["6138", "6139"] },
  { id: "17714", title: "عبور", knownSeasonIds: ["5848"] }
];
const profiles = [
  {
    name: "current-worker",
    headers: {
      accept: "application/json",
      "accept-language": "ar",
      "user-agent": "CinemaBox-Library/0.1",
      "device-id": "cinemabox-library",
      "device-model": "Android",
      "device-os-version": "16",
      "device-store": "googleplay",
      "app-version": "4.6.12",
      "x-hide-sensitive-content": "true",
      "x-local-before": "false"
    }
  },
  {
    name: "reference-provider",
    headers: {
      "accept-language": "ar",
      "device-id": Math.random().toString(16).slice(2, 18).padEnd(16, "0"),
      "device-model": "Xiaomi 23043RP34G",
      "device-os-version": "14",
      "device-store": "googleplay",
      "app-version": "4.6.12",
      "x-hide-sensitive-content": "true",
      "x-local-before": "true",
      "x-isp-id": "1",
      "user-agent": "Dalvik/2.1.0 (Linux; U; Android 14; 23043RP34G Build/UKQ1.240624.001)"
    }
  }
];

function seasonRows(payload) {
  const sections = [
    ...(Array.isArray(payload?.sections) ? payload.sections : []),
    ...(Array.isArray(payload?.Sections) ? payload.Sections : []),
    ...(Array.isArray(payload?.data?.sections) ? payload.data.sections : []),
    ...(Array.isArray(payload?.data?.Sections) ? payload.data.Sections : [])
  ];
  const rows = [];
  for (const section of sections) {
    for (const value of [section?.data, section?.items, section?.results]) {
      if (Array.isArray(value)) rows.push(...value);
    }
  }
  const candidates = [
    ...(Array.isArray(payload?.seasons) ? payload.seasons : []),
    ...(Array.isArray(payload?.Seasons) ? payload.Seasons : []),
    ...(Array.isArray(payload?.season_list) ? payload.season_list : []),
    ...(Array.isArray(payload?.seasonList) ? payload.seasonList : []),
    ...(Array.isArray(payload?.post_info?.seasons) ? payload.post_info.seasons : []),
    ...rows.filter(row => String(row?.card_type || row?.cardType ||
      row?.item_type || row?.itemType || row?.type || "").toLowerCase().includes("season"))
  ];
  const seen = new Set();
  return candidates.filter(row => row?.id != null && !seen.has(String(row.id)) &&
    seen.add(String(row.id))).map(row => ({
      id: String(row.id),
      title: row.title || row.name || null,
      seasonNumber: row.season_number ?? row.seasonNumber ?? row.number ?? null
    }));
}
function episodeRows(payload) {
  const candidates = [
    payload?.episodes, payload?.Episodes, payload?.Episoedes, payload?.episoedes,
    payload?.data?.episodes, payload?.data?.Episodes, payload?.data?.Episoedes,
    payload?.results, payload?.data?.results, payload?.items, payload?.data
  ];
  const found = candidates.find(Array.isArray);
  return Array.isArray(found) ? found : [];
}
async function requestJson(url, profile) {
  const origin = new URL(url).origin;
  const response = await fetch(url, {
    headers: profile.headers,
    signal: AbortSignal.timeout(15000)
  });
  const body = await response.text();
  let payload = null;
  try { payload = JSON.parse(body); } catch (_) {}
  return { status: response.status, payload, bodyPreview: payload ? null : body.slice(0, 250) };
}
async function inspect(host, item, profile) {
  const url = host.base + "/shows/shows/dynamic/" + encodeURIComponent(item.id);
  try {
    const initial = await requestJson(url, profile);
    const info = initial.payload?.post_info || initial.payload?.postInfo ||
      initial.payload?.data?.post_info || null;
    const currentSeasonId = info?.current_season_id ?? info?.currentSeasonId ?? null;
    const scoped = currentSeasonId == null ? null :
      await requestJson(url + "?season_id=" + encodeURIComponent(String(currentSeasonId)), profile);
    const zeroScoped = await requestJson(url + "?season_id=0", profile);
    const alternateKnown = item.expectedSeasonIds?.[1]
      ? await requestJson(url + "?season_id=" + encodeURIComponent(String(item.expectedSeasonIds[1])), profile)
      : null;
    const initialSeasons = seasonRows(initial.payload);
    const scopedSeasons = seasonRows(scoped?.payload);
    const zeroSeasons = seasonRows(zeroScoped?.payload);
    const alternateSeasons = seasonRows(alternateKnown?.payload);
    const sectionSummary = payload => (Array.isArray(payload?.sections) ? payload.sections : [])
      .map(section => ({
        sectionType: section?.section_type || null,
        title: section?.title || null,
        rowCount: Array.isArray(section?.data) ? section.data.length : 0,
        rowTypes: [...new Set((Array.isArray(section?.data) ? section.data : [])
          .map(row => String(row?.type || row?.card_type || row?.cardType || "").toLowerCase())
          .filter(Boolean))],
        sampleRows: (Array.isArray(section?.data) ? section.data : []).slice(0, 3)
          .map(row => ({ id: row?.id ?? null, title: row?.title ?? null,
            type: row?.type ?? null, card_type: row?.card_type ?? null,
            cardType: row?.cardType ?? null }))
      }));
    const discovered = [...initialSeasons];
    for (const row of [...scopedSeasons, ...zeroSeasons, ...alternateSeasons]) {
      if (!discovered.some(value => value.id === row.id)) discovered.push(row);
    }
    const expectedIds = (item.expectedSeasonIds || []).map(String);
    const probeIds = [...new Set([
      ...discovered.map(row => row.id),
      ...(item.knownSeasonIds || []).map(String),
      ...expectedIds,
      ...(currentSeasonId == null ? [] : [String(currentSeasonId)])
    ])];
    const playerResults = await Promise.all(probeIds.map(async seasonId => {
      try {
        const player = await requestJson(host.base + "/shows/seasons/player/" + encodeURIComponent(seasonId), profile);
        const episodes = episodeRows(player.payload);
        return {
          seasonId,
          status: player.status,
          topLevelKeys: player.payload && typeof player.payload === "object"
            ? Object.keys(player.payload) : [],
          seasonHints: player.payload?.season && typeof player.payload.season === "object"
            ? player.payload.season : null,
          episodeCount: episodes.length,
          episodeFieldKeys: episodes[0] && typeof episodes[0] === "object"
            ? Object.keys(episodes[0]) : [],
          sample: episodes.slice(0, 2).map(row => ({
            title: row.title || row.name || row.episode_title || null,
            episode: row.episode_number ?? row.episodeNumber ?? row.number ?? null
          }))
        };
      } catch (error) {
        return { seasonId, error: String(error?.message || error) };
      }
    }));
    return {
      host: host.name,
      headerProfile: profile.name,
      seriesId: item.id,
      expectedTitle: item.title,
      initialStatus: initial.status,
      actualTitle: info?.title || null,
      currentSeasonId: currentSeasonId == null ? null : String(currentSeasonId),
      releaseDate: info?.release_date ?? info?.releaseDate ?? null,
      ratingValue: info?.rating?.value ?? null,
      ratingAge: info?.rating?.age ?? null,
      ratingSources: Array.isArray(info?.rating?.sources)
        ? info.rating.sources.map(source => ({
            title: source?.title || source?.name || null,
            value: source?.value ?? source?.rating ?? null
          })) : [],
      infoSeasonKeys: info ? Object.keys(info).filter(key => /season/i.test(key)) : [],
      initialSeasonIds: initialSeasons.map(row => row.id),
      scopedStatus: scoped?.status ?? null,
      scopedSeasonIds: scopedSeasons.map(row => row.id),
      zeroScopedStatus: zeroScoped.status,
      zeroScopedSeasonIds: zeroSeasons.map(row => row.id),
      alternateSeasonStatus: alternateKnown?.status ?? null,
      alternateSeasonIds: alternateSeasons.map(row => row.id),
      initialSections: sectionSummary(initial.payload),
      scopedSections: sectionSummary(scoped?.payload),
      zeroScopedSections: sectionSummary(zeroScoped.payload),
      alternateSections: sectionSummary(alternateKnown?.payload),
      discoveredSeasonIds: discovered.map(row => row.id),
      expectedSeasonIds: expectedIds.length ? expectedIds : null,
      expectedSeasonsDiscovered: expectedIds.length
        ? expectedIds.every(id => discovered.some(row => row.id === id)) : null,
      playerResults
    };
  } catch (error) {
    return { host: host.name, headerProfile: profile.name, seriesId: item.id, error: String(error?.message || error) };
  }
}
const results = await Promise.all(hosts.flatMap(host =>
  profiles.flatMap(profile => series.map(item => inspect(host, item, profile)))
));
const report = {
  checkedAt: new Date().toISOString(),
  purpose: "Read-only live audit comparing the current Worker request headers with the headers used by a public CinemaBox provider implementation. It checks dynamic series details, season-scoped details, and season episode feeds. No playback URLs are stored.",
  results
};
await mkdir("artifacts", { recursive: true });
await writeFile("artifacts/cinemabox-live-season-feed-probe.json", JSON.stringify(report, null, 2) + "\n");
for (const result of results) console.log("LIVE_SEASON_FEED=" + JSON.stringify(result));
