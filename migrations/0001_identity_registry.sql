-- Identity registry of CinemaBox Library (src/registry.js).
--
-- titles: one row per CinemaBox title. The external ids its verified link
--         points to (imdb / tmdb), whether it is a dubbed copy, and the
--         evidence of the link. status: 'linked' | 'none'.
-- claims: which CinemaBox title owns an external id. One owner per id
--         (primary key). scheme: 'imdb' | 'tmdb:movie' | 'tmdb:tv'.
--
-- The universal id a title is published under is derived on read from both
-- tables (a title publishes an id only while it owns it), so the two can never
-- disagree the way separate store keys could.

CREATE TABLE IF NOT EXISTS titles (
  type        TEXT    NOT NULL CHECK (type IN ('movie', 'series')),
  cbx         INTEGER NOT NULL CHECK (cbx > 0),
  status      TEXT    NOT NULL CHECK (status IN ('linked', 'none')),
  imdb        TEXT,
  tmdb        INTEGER,
  dubbed      INTEGER NOT NULL DEFAULT 0,
  method      TEXT,
  reason      TEXT,
  evidence    TEXT,
  source      TEXT    NOT NULL DEFAULT 'enrich',
  updated_at  TEXT    NOT NULL,
  PRIMARY KEY (type, cbx)
);

CREATE INDEX IF NOT EXISTS titles_imdb ON titles (imdb) WHERE imdb IS NOT NULL;
CREATE INDEX IF NOT EXISTS titles_tmdb ON titles (type, tmdb) WHERE tmdb IS NOT NULL;

CREATE TABLE IF NOT EXISTS claims (
  scheme      TEXT    NOT NULL CHECK (scheme IN ('imdb', 'tmdb:movie', 'tmdb:tv')),
  ext         TEXT    NOT NULL,
  type        TEXT    NOT NULL CHECK (type IN ('movie', 'series')),
  cbx         INTEGER NOT NULL,
  dubbed      INTEGER NOT NULL DEFAULT 0,
  updated_at  TEXT    NOT NULL,
  PRIMARY KEY (scheme, ext)
);

CREATE INDEX IF NOT EXISTS claims_owner ON claims (type, cbx);

-- Registry state (e.g. 'migrated' = '1' once the KV data was imported).
CREATE TABLE IF NOT EXISTS registry_state (
  k TEXT PRIMARY KEY,
  v TEXT NOT NULL
);
