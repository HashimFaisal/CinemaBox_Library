-- Enrichment records (src/records.js): the TMDB / OMDb record of every
-- CinemaBox title (enrich.js buildRecord: cast, directors, writers and
-- producers with their TMDB person ids and photos, companies, networks...),
-- kept in D1 so every data center reads the same record: a title linked by the
-- backfill opens enriched on its first open, in any country. KV (1000 writes
-- per day on the free plan) is no longer written for these records.
-- data: gzip + base64 of the record JSON. expires_at: unix seconds.

CREATE TABLE IF NOT EXISTS enrich_records (
  type        TEXT    NOT NULL CHECK (type IN ('movie', 'series')),
  cbx         INTEGER NOT NULL CHECK (cbx > 0),
  v           INTEGER NOT NULL,
  none        INTEGER NOT NULL DEFAULT 0,
  data        TEXT    NOT NULL,
  updated_at  INTEGER NOT NULL,
  expires_at  INTEGER NOT NULL,
  PRIMARY KEY (type, cbx)
);
