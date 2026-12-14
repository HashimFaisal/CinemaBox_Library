-- Card store (src/cardstore.js, 3.38.0): the card of every CinemaBox title
-- (cardFromDetails: title, year, images, genres, rating), kept in D1 for good.
--
-- Why: a catalog page needs the details of each of its titles. They were kept
-- only in the edge cache of one data center (3 days), so a page not yet read
-- in that data center waited for up to 50 CinemaBox details reads (3-7 s each)
-- and took 13-19 s, often answered short or empty. Nuvio stops paging a
-- section after a failed or empty page, so deep titles never showed.
-- With this table a card read once (any data center, index build, backfill)
-- answers every page at once; an old card is answered and refreshed after.
--
-- data: JSON of the card ({"gone":true} for a title CinemaBox removed).
-- fetched_at: unix seconds of the CinemaBox read.

CREATE TABLE IF NOT EXISTS card_store (
  cbx         INTEGER PRIMARY KEY CHECK (cbx > 0),
  data        TEXT    NOT NULL,
  fetched_at  INTEGER NOT NULL
);
