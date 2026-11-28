# CinemaBox Library

Independent Nuvio catalog backed by the public CinemaBox API.

## Implementation

- CinemaBox search results are the source of truth for catalog membership.
- Each candidate is checked against its CinemaBox detail record and media type.
- Exact normalized title and compatible release year are required to match Cinemeta.
- Only IMDb IDs (tt...) are published; CinemaBox numeric IDs are never exposed as Nuvio IDs.
- No playback URLs are published. Playback remains the responsibility of the separate CinemaBox2 add-on.
- Movie and series catalogs support Nuvio search and pagination extras.
- Verified IMDb matches are accumulated in the Pages edge cache so Nuvio skip values count returned catalog entries, not raw CinemaBox rows.
- CORS, JSON responses, and HTTP caching are included.

## Deployment

This project uses Cloudflare Pages Functions. Pages Functions have working Cache API support on pages.dev, which is required for keeping verified catalog paging state between Nuvio requests.

1. Add CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID as repository Actions secrets.
2. Run the Deploy CinemaBox Library Worker workflow manually, or install dependencies and run npm run deploy locally after authenticating Wrangler.
3. Install the resulting https://cinemabox-library.pages.dev/manifest.json URL in Nuvio.

## Validation limits

A catalog entry means that CinemaBox returned the title and its detail record confirmed the same ID and media type, and that an exact-title Cinemeta match supplied an IMDb ID. This proves catalog presence, not guaranteed playback on every account or network. The catalog does not copy or redistribute media files.
