-- Season ledger (src/seasonledger.js, 3.34.0): every season id of every
-- CinemaBox series, verified with CinemaBox, kept in D1 for good.
--
-- Why: CinemaBox lists the seasons of a series only to Iraqi networks. Until
-- 3.33 the season lists sent from Iraq were kept in KV (1000 writes a day on
-- the free plan, writes past it silently lost) and in the edge cache of one
-- data center, and both expired after 30 days. A season found once could
-- disappear again, and a season uploaded long after the first one (its id far
-- from the first season's id) was never found by the addon itself.
--
-- series_seasons: one row per season id. A season id belongs to exactly one
--   series (CinemaBox: /shows/dynamic/{show}?season_id={id} answers with that
--   season only for its own series), so season_id is unique.
--   source: 'current' (the series' current season), 'probe' (found around a
--   known season id), 'iraq' (listed by CinemaBox in Iraq).
-- series_season_lists: per series, when CinemaBox's own complete season list
--   (Iraq) was last confirmed, and when the addon last probed it.
-- Times in unix seconds.

CREATE TABLE IF NOT EXISTS series_seasons (
  season_id    INTEGER PRIMARY KEY CHECK (season_id > 0),
  cbx          INTEGER NOT NULL CHECK (cbx > 0),
  number       INTEGER NOT NULL CHECK (number >= 0),
  poster       TEXT    NOT NULL DEFAULT '',
  source       TEXT    NOT NULL CHECK (source IN ('current', 'probe', 'iraq')),
  verified_at  INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS series_seasons_show ON series_seasons (cbx);

CREATE TABLE IF NOT EXISTS series_season_lists (
  cbx          INTEGER PRIMARY KEY CHECK (cbx > 0),
  iraq_at      INTEGER,
  iraq_count   INTEGER,
  probe_at     INTEGER,
  opened_at    INTEGER
);

CREATE INDEX IF NOT EXISTS series_season_lists_wanted ON series_season_lists (iraq_at, opened_at);
