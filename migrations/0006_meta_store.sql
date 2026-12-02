-- Global meta store (src/metastore.js, 3.8.0), the cold store of the meta
-- responses (AIOMetadata keeps one on disk next to Redis; here D1 is the
-- global layer and the edge cache of each data center the fast one).
-- A title page is built once (first open, or the scheduled sync
-- .github/workflows/meta-sync.yml) and every data center answers it from here
-- at once, across deploys; CinemaBox is only asked again to refresh it, after
-- the answer. One row per CinemaBox title.
-- public_id: the id the meta was built with (cbx_N, tt..., tmdb:N); another id
-- of the same title is answered by rewriting it (metastore.js retarget).
-- v: addon version; sources: "t" TMDB, "o" OMDb used for the build.
-- data: gzip + base64 of the meta JSON. Times in unix seconds.
-- fresh_until: answered without a refresh until then. expires_at: kept until then.

CREATE TABLE IF NOT EXISTS meta_store (
  type         TEXT    NOT NULL CHECK (type IN ('movie', 'series')),
  cbx          INTEGER NOT NULL CHECK (cbx > 0),
  public_id    TEXT    NOT NULL,
  v            TEXT    NOT NULL,
  sources      TEXT    NOT NULL,
  complete     INTEGER NOT NULL,
  data         TEXT    NOT NULL,
  built_at     INTEGER NOT NULL,
  fresh_until  INTEGER NOT NULL,
  expires_at   INTEGER NOT NULL,
  PRIMARY KEY (type, cbx)
);

CREATE INDEX IF NOT EXISTS meta_store_fresh ON meta_store (type, fresh_until);
