# CinemaBox Library

A minimal Nuvio catalog backed by the CinemaBox API.

## Catalog sections

The manifest exposes only the main CinemaBox home-feed shelves:

- Latest Movies
- Latest Series
- Featured Movies
- Trending Series
- Movies Must See
- Shows You Must Watch
- Anime
- Top Anime
- TV Shows
- Cartoon

The catalog also retains the two core Movies and Series catalogs for in-app search. Extra curated shelves (release-year, horror, Arabic-only, country popularity, streaming platforms, and studios) have been removed.

Home shelves are matched against the live CinemaBox `/home` response and its `Discover.sections` data. The catalog does not invent replacement sections when CinemaBox does not return a matching shelf. Movie and series items carry their release year from CinemaBox detail data when available, falling back to matched IMDb metadata; each fetched shelf page is ordered newest-to-oldest, with undated items last.

## Nuvio compatibility

- Catalog items are verified against CinemaBox detail records and mapped to exact-title IMDb metadata.\n- Release years prefer CinemaBox detail dates, fall back to IMDb metadata, and each returned native shelf page is sorted newest-to-oldest.
- Native shelf pagination follows Nuvio's returned-item `skip` value and preserves the CinemaBox source cursor.
- Search catalogs support `search`, `genre`, and `skip` extras.
- Shelf catalogs support `genre` and `skip` extras.
- Responses use JSON, CORS, and HTTP caching.
- No playback URLs are published; playback remains the responsibility of the separate CinemaBox2 add-on.

## Deployment

The project uses Cloudflare Pages Functions. The deployed manifest is:

`https://cinemabox-library.pages.dev/manifest.json`

## Validation limits

Automated tests validate protocol behavior and mocked CinemaBox responses. They do not prove that every shelf is populated in the live CinemaBox API or that every item plays in Nuvio. Final shelf visibility should be checked in the Nuvio app after deployment.
