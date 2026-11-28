# CinemaBox Library

Independent Nuvio catalog backed by the public CinemaBox API.

## Curated catalogs

- 2026 movies and series, plus separate 2026 horror catalogs.
- Arabic-language series, filtered by upstream language/original-language metadata.
- Streaming-platform productions: Netflix, Apple TV+, Amazon Prime Video, Disney+, HBO, Paramount+ and Hulu. Movie and series feeds are separate internally because Nuvio catalogs are typed.
- Major studio movie catalogs: Warner Bros., Universal Pictures, Sony Pictures, Lionsgate, 20th Century Studios and MGM.
- **الأكثر رواجاً في العراق 🇮🇶** is reserved for a genuinely Iraq-specific popularity feed. The current CinemaBox API home response exposes global collections, not regional viewing counts, so this catalog intentionally returns an empty list rather than mislabel global popularity as Iraqi.

## Nuvio protocol compatibility

- Every catalog declares Nuvio's `genre` filter with explicit options and a `skip` paging extra; search catalogs also accept `search`.
- Native CinemaBox shelves keep a cursor and buffered valid IMDb results between pages, so Nuvio's `skip` value follows the number of results actually returned rather than assuming every page contains 20.
- Catalog and search responses return genre names as strings, as required by Nuvio's catalog item schema.
- Genre filters are applied to verified CinemaBox detail metadata. Unsupported language/region personalization is not advertised as available.
- Search paging state is isolated by content type, query, and selected genre.

## Data accuracy and implementation

- CinemaBox `/api/v4/home` sections are resolved by their live section titles (not undocumented numeric IDs); each candidate is checked against its detail record and media type.
- Year and horror catalogs require 2026 release metadata and an explicit horror genre. Home shelves tolerate upstream section-ID changes as long as their section titles remain recognizable.
- Platform and studio catalogs require a matching production/network/studio/distributor field in upstream metadata. Merely mentioning a service in a title or synopsis is not enough.
- Only exact normalized title matches from Cinemeta supply IMDb IDs when CinemaBox does not provide a valid IMDb ID.
- No playback URLs are published. Playback remains the responsibility of the separate CinemaBox2 add-on.
- Movie and series search catalogs support Nuvio search and pagination extras.
- CORS, JSON responses, and HTTP caching are included.

## Remaining source limitations

- CinemaBox does not currently expose reliable Iraq-specific popularity metrics or a user-selectable regional ranking API. The Iraq trending shelf remains intentionally empty.
- CinemaBox's public home API does not provide the same full language/region configuration surface as the official TMDB-powered Nuvio catalog. The addon only exposes filters that can be backed by source metadata.

## Important coverage limitation

Curated results can only include titles present in CinemaBox's current home collections and carrying the metadata needed for the relevant filter. This is not a complete industry-wide database or a claim that every qualifying title is indexed. Regional Iraq ranking remains disabled until a trustworthy Iraq-specific metric is exposed by the source.

## Deployment

This project uses Cloudflare Pages Functions. Pages Functions have working Cache API support on pages.dev, which is required for keeping verified catalog paging state between Nuvio requests.

1. Add CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID as repository Actions secrets.
2. Run the Deploy CinemaBox Library Worker workflow manually, or install dependencies and run npm run deploy locally after authenticating Wrangler.
3. Install the resulting https://cinemabox-library.pages.dev/manifest.json URL in Nuvio.

## Validation limits

A catalog entry means CinemaBox returned the title and its detail record confirmed the same ID and media type, the relevant metadata filter passed, and an exact-title Cinemeta match supplied an IMDb ID. This proves catalog presence, not guaranteed playback on every account or network.
