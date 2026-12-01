// Fake CinemaBox / TMDB / OMDb upstreams for the metadata tests (TMDB API v3
// and OMDb response formats).
import { readFileSync } from "node:fs";
import { normalizeName } from "../src/linker.js";

const fixture = (name) => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8"));
const ms = (iso) => String(Date.parse(`${iso}T00:00:00Z`));
const castSection = (names) => ({
  section_type: "cast",
  data: names.map((title, i) => ({ id: 9000 + i, title, card_type: "cast", type: "ACTOR", style: { image: "" } })),
});
const episodes = (n, seasonId) =>
  Array.from({ length: n }, (_, i) => ({ id: seasonId * 100 + i + 1, episode_number: i + 1, title: `episode ${i + 1}.mp4`, length: 2700 }));

// ---------------------------------------------------------------- CinemaBox
const CBX = {
  3413: { post_info: { id: 3413, type: "MOVIE", title: "Avengers: Endgame", release_date: ms("2019-04-24"), length: 10872, description: "وصف سينمابوكس", image: "https://online02.albox.co/shows/endgame.jpg", rating: { imdb: 8.4 } }, sections: [castSection(["Robert Downey Jr.", "Chris Evans", "Mark Ruffalo"])] },
  21315: {
    post_info: { id: 21315, type: "SERIES", title: "Breaking Bad", release_date: ms("2008-01-20"), current_season_id: 7002, season_number: 2, description: "وصف" },
    sections: [
      { section_type: "seasons", data: [{ id: 7001, title: "Season 1", card_type: "season", type: "SEASON", season_number: 1, style: {} }, { id: 7002, title: "Season 2", card_type: "season", type: "SEASON", season_number: 2, style: {} }] },
      castSection(["Bryan Cranston", "Aaron Paul"]),
    ],
  },
  5101: { post_info: { id: 5101, type: "MOVIE", title: "The Quiet Road", release_date: ms("2015-03-01"), length: 5400 }, sections: [castSection(["John Smith", "Anna Lee"])] },
  5102: { post_info: { id: 5102, type: "MOVIE", title: "Harbor Lights", release_date: ms("2003-06-01"), length: 6000 }, sections: [castSection(["John Smith", "Paul King"])] },
  // Turkish series as CinemaBox lists it: "Original-Arabic", an Arabic-only
  // copy and a dubbed copy of the same work (TMDB 250001 / tt48685065).
  43276: { post_info: { id: 43276, type: "SERIES", title: "Çiçekçi Kız-بائعة الزهور", release_date: ms("2024-09-10"), description: "وصف" }, sections: [castSection(["Hilal Altınbilek", "Ahmet Tansu Taşanlar"])] },
  43322: { post_info: { id: 43322, type: "SERIES", title: "بائعة الزهور", release_date: ms("2024-09-10"), description: "وصف" }, sections: [castSection(["Hilal Altınbilek", "Ahmet Tansu Taşanlar"])] },
  43350: { post_info: { id: 43350, type: "SERIES", title: "بائعة الزهور مدبلج", release_date: ms("2024-09-10"), description: "وصف" }, sections: [castSection(["Hilal Altınbilek", "Ahmet Tansu Taşanlar"])] },
  // "English - Original" movie title.
  43500: { post_info: { id: 43500, type: "MOVIE", title: "Mr Dread - Dehset Bey", release_date: ms("2024-03-01"), length: 6000 }, sections: [castSection(["Ali Atay", "Nesrin Cavadzade"])] },
};

export function fakeCinemaBox(extra = {}) {
  const calls = [];
  const routes = {
    "shows/shows/dynamic/43365": () => fixture("details_movie_43365.json"),
    "shows/seasons/player/7001": () => ({ episodes: episodes(7, 7001) }),
    "shows/seasons/player/7002": () => ({ episodes: episodes(10, 7002) }),
    ...extra,
  };
  const fetchImpl = async (url) => {
    const path = String(url).replace(/^https:\/\/[^/]+\/api\/v4\//, "");
    calls.push(path);
    let route = routes[path];
    const m = /^shows\/shows\/dynamic\/(\d+)(?:\?.*)?$/.exec(path);
    if (!route && m && CBX[m[1]]) route = () => structuredClone(CBX[m[1]]);
    if (!route && m && routes[`shows/shows/dynamic/${m[1]}`]) route = routes[`shows/shows/dynamic/${m[1]}`];
    if (!route && path.startsWith("search?")) {
      const q = new URLSearchParams(path.slice(7)).get("q");
      route = () => ({ pagination: { current_page: 1, total_pages: 1 }, results: Object.values(CBX).filter((d) => d.post_info.title === q).map((d) => ({ id: d.post_info.id, type: d.post_info.type, title: d.post_info.title })) });
    }
    if (!route) return new Response(JSON.stringify({ message: "error" }), { status: 400 });
    return new Response(JSON.stringify(route()), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  return { fetchImpl, calls };
}

// ---------------------------------------------------------------- TMDB / OMDb
const person = (id, name, extra = {}) => ({ id, name, profile_path: `/p${id}.jpg`, ...extra });
const MOVIES = {
  299534: {
    id: 299534, title: "المنتقمون: نهاية اللعبة", original_title: "Avengers: Endgame", release_date: "2019-04-24", runtime: 181, status: "Released",
    budget: 356000000, revenue: 2799439100, vote_average: 8.237, vote_count: 26000, original_language: "en", overview: "نبذة",
    poster_path: "/endgame.jpg", backdrop_path: "/endgame_b.jpg", genres: [{ id: 28, name: "حركة" }],
    production_countries: [{ iso_3166_1: "US" }], spoken_languages: [{ iso_639_1: "en" }], production_companies: [{ id: 420, name: "Marvel Studios", origin_country: "US" }],
    external_ids: { imdb_id: "tt4154796" },
    translations: { translations: [{ iso_639_1: "en", data: { title: "Avengers: Endgame" } }, { iso_639_1: "ar", data: { title: "المنتقمون: نهاية اللعبة" } }] },
    credits: {
      cast: [person(3223, "Robert Downey Jr.", { character: "Tony Stark / Iron Man", order: 0 }), person(16828, "Chris Evans", { character: "Steve Rogers / Captain America", order: 1 }), person(103, "Mark Ruffalo", { character: "Bruce Banner / Hulk", order: 2 })],
      crew: [person(19271, "Anthony Russo", { job: "Director" }), person(19272, "Joe Russo", { job: "Director" }), person(1, "Christopher Markus", { job: "Screenplay" }), person(10850, "Kevin Feige", { job: "Producer" })],
    },
  },
  // Same English title, other year (fan film): must never be linked.
  888001: { id: 888001, title: "Avengers: Endgame", original_title: "Avengers: Endgame", release_date: "2012-01-01", runtime: 20, credits: { cast: [], crew: [] }, external_ids: { imdb_id: "tt0000001" } },
  1100001: {
    id: 1100001, title: "الكلاب السبعة", original_title: "الكلاب السبعة", release_date: "2026-05-27", runtime: 123, status: "Released", budget: 0, revenue: 0,
    vote_average: 0, vote_count: 0, original_language: "ar", production_countries: [{ iso_3166_1: "SA" }], credits: { cast: [], crew: [] }, external_ids: { imdb_id: null },
  },
  6101: { id: 6101, title: "The Quiet Road", original_title: "The Quiet Road", release_date: "2015-03-01", runtime: 90, credits: { cast: [person(7001, "John Smith", { character: "Sheriff", order: 0 }), person(7101, "Anna Lee", { character: "Mary", order: 1 })], crew: [] }, external_ids: { imdb_id: "tt9000001" } },
  777001: {
    id: 777001, title: "Mr. Dread", original_title: "Dehşet Bey", release_date: "2024-03-01", runtime: 100, original_language: "tr",
    credits: { cast: [person(8001, "Ali Atay", { character: "Bey", order: 0 }), person(8002, "Nesrin Cavadzade", { character: "Leyla", order: 1 })], crew: [] },
    external_ids: { imdb_id: "tt30000001" },
  },
  // Another "Homecoming"-style trap: only one part of the pair matches.
  777002: { id: 777002, title: "Mr Dread", original_title: "Mr Dread", release_date: "2024-01-01", runtime: 90, original_language: "en", credits: { cast: [person(8001, "Ali Atay", { order: 0 })], crew: [] }, external_ids: { imdb_id: "tt30000002" } },
  6102: { id: 6102, title: "Harbor Lights", original_title: "Harbor Lights", release_date: "2003-06-01", runtime: 100, credits: { cast: [person(7002, "John Smith", { character: "Captain", order: 0 }), person(7102, "Paul King", { character: "Sailor", order: 1 })], crew: [] }, external_ids: { imdb_id: "tt9000002" } },
};
const TV = {
  1396: {
    id: 1396, name: "بريكنج باد", original_name: "Breaking Bad", first_air_date: "2008-01-20", last_air_date: "2013-09-29", status: "Ended", in_production: false,
    number_of_seasons: 5, number_of_episodes: 62, vote_average: 8.9, vote_count: 15000, original_language: "en", origin_country: ["US"], episode_run_time: [47],
    networks: [{ id: 174, name: "AMC" }], created_by: [person(66633, "Vince Gilligan")], external_ids: { imdb_id: "tt0903747" },
    translations: { translations: [{ iso_639_1: "en", data: { name: "Breaking Bad" } }] },
    seasons: [{ season_number: 0, name: "Specials", episode_count: 9 }, ...[7, 13, 13, 13, 16].map((n, i) => ({ season_number: i + 1, name: `الموسم ${i + 1}`, episode_count: n, air_date: `${2008 + i}-01-20` }))],
    aggregate_credits: {
      cast: [person(17419, "برايان كرانستون", { original_name: "Bryan Cranston", order: 0, total_episode_count: 62, roles: [{ character: "Walter White", episode_count: 62 }] }), person(84497, "آرون بول", { original_name: "Aaron Paul", order: 1, total_episode_count: 62, roles: [{ character: "Jesse Pinkman", episode_count: 62 }] })],
      crew: [person(66633, "Vince Gilligan", { jobs: [{ job: "Executive Producer", episode_count: 62 }, { job: "Writer", episode_count: 26 }] }), person(29924, "Michelle MacLaren", { jobs: [{ job: "Director", episode_count: 11 }] })],
    },
  },
};
TV[250001] = {
  id: 250001, name: "بائعة الزهور", original_name: "Çiçekçi Kız", first_air_date: "2024-09-10", status: "Returning Series", in_production: true,
  number_of_seasons: 1, number_of_episodes: 30, original_language: "tr", origin_country: ["TR"], external_ids: { imdb_id: "tt48685065" },
  translations: { translations: [] },
  seasons: [{ season_number: 1, name: "الموسم 1", episode_count: 3, air_date: "2024-09-10" }],
  aggregate_credits: {
    cast: [person(9101, "Hilal Altınbilek", { order: 0, total_episode_count: 30, roles: [{ character: "Gül", episode_count: 30 }] }), person(9102, "Ahmet Tansu Taşanlar", { order: 1, total_episode_count: 30, roles: [{ character: "Kerem", episode_count: 30 }] })],
    crew: [],
  },
};
const SEASONS = { "250001/1": 3, "1396/1": 7, "1396/2": 13, "1396/3": 13, "1396/4": 13, "1396/5": 16 };

const manyCredits = Array.from({ length: 140 }, (_, i) =>
  i % 3 === 0
    ? { id: 50000 + i, media_type: "tv", name: `Show ${i}`, first_air_date: `${1990 + (i % 30)}-02-01`, character: `Role ${i}`, vote_average: 7, vote_count: 10, episode_count: 3 }
    : { id: 60000 + i, media_type: "movie", title: `Movie ${i}`, release_date: `${1985 + (i % 35)}-05-01`, character: `Role ${i}`, vote_average: 6.5, vote_count: 100 },
);
const PEOPLE = {
  17419: {
    id: 17419, name: "Bryan Cranston", also_known_as: ["برايان كرانستون"], birthday: "1956-03-07", deathday: null, place_of_birth: "Hollywood, California, USA",
    biography: "", gender: 2, known_for_department: "Acting", profile_path: "/bc.jpg", external_ids: { imdb_id: "nm0186505" },
    translations: { translations: [{ iso_639_1: "en", data: { biography: "Bryan Lee Cranston is an American actor." } }] },
    combined_credits: { cast: [{ id: 1396, media_type: "tv", name: "بريكنج باد", first_air_date: "2008-01-20", character: "Walter White", vote_average: 8.9, vote_count: 15000, episode_count: 62, poster_path: "/bb.jpg" }, ...manyCredits], crew: [{ id: 1396, media_type: "tv", name: "بريكنج باد", first_air_date: "2008-01-20", job: "Producer" }] },
  },
  7001: { id: 7001, name: "John Smith", birthday: null, place_of_birth: null, biography: "", known_for_department: "Acting", translations: { translations: [] }, combined_credits: { cast: [{ id: 6101, media_type: "movie", title: "The Quiet Road", release_date: "2015-03-01", character: "Sheriff" }], crew: [] } },
  7002: { id: 7002, name: "John Smith", birthday: "1940-01-01", deathday: "2010-01-01", place_of_birth: "Leeds, England, UK", biography: "سيرة قصيرة.", known_for_department: "Acting", translations: { translations: [] }, combined_credits: { cast: [{ id: 6102, media_type: "movie", title: "Harbor Lights", release_date: "2003-06-01", character: "Captain" }], crew: [] } },
};
export const OMDB = { tt4154796: { Response: "True", imdbRating: "8.4", imdbVotes: "1,312,000", BoxOffice: "$858,373,000", Awards: "Nominated for 1 Oscar. 70 wins & 133 nominations total" } };

export function fakeSources({ fail = null } = {}) {
  const calls = [];
  const fetchImpl = async (url, { signal } = {}) => {
    const u = new URL(String(url));
    calls.push(`${u.host}${u.pathname}`);
    if (fail === "hang" || (fail === "hang-tmdb" && u.host === "api.themoviedb.org")) {
      return new Promise((_, reject) => signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" }))));
    }
    if (fail === "500" && u.host === "api.themoviedb.org") return new Response("err", { status: 500 });
    if (fail === "omdb" && u.host === "www.omdbapi.com") return new Response("err", { status: 503 });
    const ok = (v) => new Response(JSON.stringify(v), { status: 200, headers: { "Content-Type": "application/json" } });
    if (u.host === "www.omdbapi.com") return ok(OMDB[u.searchParams.get("i")] || { Response: "False", Error: "Incorrect IMDb ID." });
    const p = u.pathname.replace(/^\/3\//, "");
    let m;
    if ((m = /^search\/(movie|tv)$/.exec(p))) {
      const q = normalizeName(u.searchParams.get("query"));
      const pool = m[1] === "movie" ? Object.values(MOVIES) : Object.values(TV);
      return ok({ results: pool.filter((r) => [r.title, r.original_title, r.name, r.original_name].some((t) => normalizeName(t) === q)).map(({ credits, aggregate_credits, ...r }) => r) });
    }
    if ((m = /^movie\/(\d+)$/.exec(p))) return MOVIES[m[1]] ? ok(MOVIES[m[1]]) : new Response("{}", { status: 404 });
    if ((m = /^tv\/(\d+)\/season\/(\d+)$/.exec(p))) {
      const n = SEASONS[`${m[1]}/${m[2]}`];
      return n ? ok({ episodes: Array.from({ length: n }, (_, i) => ({ id: i, episode_number: i + 1, name: `S${m[2]} Title ${i + 1}`, air_date: `${2007 + Number(m[2])}-02-${String(i + 1).padStart(2, "0")}` })) }) : new Response("{}", { status: 404 });
    }
    if ((m = /^tv\/(\d+)$/.exec(p))) return TV[m[1]] ? ok(TV[m[1]]) : new Response("{}", { status: 404 });
    if ((m = /^person\/(\d+)$/.exec(p))) return PEOPLE[m[1]] ? ok(PEOPLE[m[1]]) : new Response("{}", { status: 404 });
    if ((m = /^find\/(tt\d+)$/.exec(p))) {
      const movie = Object.values(MOVIES).find((x) => x.external_ids?.imdb_id === m[1]);
      return ok({ movie_results: movie ? [{ id: movie.id, title: movie.original_title, original_title: movie.original_title, release_date: movie.release_date }] : [], tv_results: [] });
    }
    return new Response("{}", { status: 404 });
  };
  return { fetchImpl, calls };
}

