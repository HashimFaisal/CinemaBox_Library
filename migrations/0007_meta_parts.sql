-- Meta store, 3.8.1 (src/metastore.js), as AIOMetadata's cold store
-- (addon/lib/metaColdStore): every title page is kept in parts, each
-- compressed on its own (lz4 above 2 KB, records.js packRecord):
--   meta_store.data  the page without the parts below
--   meta_parts       "extras" (app_extras: cast, directors, writers...),
--                    "links" (people, genres...), "videos" (episodes)
-- tier: frozen | stable | partial | hot (how long the page is kept).
-- bytes: stored size of the page and its parts; read_at: last time a page was
-- answered (at most once a day), so the least recently read titles are removed
-- first once the store passes its size budget (META_STORE.maxBytes).

ALTER TABLE meta_store ADD COLUMN tier TEXT NOT NULL DEFAULT 'hot';
ALTER TABLE meta_store ADD COLUMN bytes INTEGER NOT NULL DEFAULT 0;
ALTER TABLE meta_store ADD COLUMN read_at INTEGER NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS meta_store_read ON meta_store (read_at);
CREATE INDEX IF NOT EXISTS meta_store_expires ON meta_store (expires_at);

CREATE TABLE IF NOT EXISTS meta_parts (
  type  TEXT    NOT NULL,
  cbx   INTEGER NOT NULL,
  part  TEXT    NOT NULL,
  data  TEXT    NOT NULL,
  PRIMARY KEY (type, cbx, part)
);
