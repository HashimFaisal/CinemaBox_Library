-- Global copy of the catalog indexes (src/ixglobal.js, 3.6.0).
-- The index of a list (catindex.js) used to live in the edge cache of one data
-- center only: the first visit of a row in another data center (or after the
-- edge cache dropped it) rebuilt the whole list, up to 25 seconds. Complete
-- builds are now also kept here, and a data center without the index reads it
-- from D1 instead of rebuilding it. The deploy workflow prepares every index
-- after each deploy (scripts/warm-indexes.mjs).
-- One row for the header of a list ("{v}:{type}:{key}:head") and one per
-- segment ("{v}:{type}:{key}:seg:{n}"), written together in one batch.
-- data: gzip + base64 of the JSON. built: build time (ms). expires_at: unix s.

CREATE TABLE IF NOT EXISTS catalog_index (
  k           TEXT    PRIMARY KEY,
  list        TEXT    NOT NULL,
  built       INTEGER NOT NULL,
  data        TEXT    NOT NULL,
  expires_at  INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS catalog_index_list ON catalog_index (list);
