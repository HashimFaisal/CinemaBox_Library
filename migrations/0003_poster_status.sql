-- IMDb poster availability (src/posters.js): whether the BTTTR poster source
-- (config.js IMDB_POSTER_TEMPLATE) serves its own image for an IMDb id.
-- ok: 1 = image, 0 = no image (BTTTR redirects or answers 404). checked_at:
-- unix seconds; results are checked again after POSTER_CHECK.okTtl/missingTtl.
-- Titles whose poster is missing keep the library poster instead of an empty card.

CREATE TABLE IF NOT EXISTS poster_status (
  imdb        TEXT    PRIMARY KEY,
  ok          INTEGER NOT NULL CHECK (ok IN (0, 1)),
  checked_at  INTEGER NOT NULL
);
