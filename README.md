# CinemaBox Library

Independent Nuvio catalog backed by the public CinemaBox API.

## Implementation

- CinemaBox search results are the source of truth for catalog membership.
- Each candidate is checked against its CinemaBox detail record and media type.
- Exact normalized title and compatible release year are required to match Cinemeta.
- Only IMDb IDs (tt...) are published; CinemaBox numeric IDs are never exposed as Nuvio IDs.
- No playback URLs are published. Playback remains the responsibility of the separate CinemaBox2 add-on.
- Movie and series catalogs support Nuvio search and pagination extras.
- Verified IMDb matches are accumulated in edge cache so Nuvio skip values count returned catalog entries, not raw CinemaBox rows.
- CORS, JSON responses, and edge caching are included.

## Deployment

Dynamic Nuvio search and paging require a request handler; GitHub Pages alone cannot process arbitrary search routes. This repository contains a Cloudflare Worker.

1. Install dependencies with npm install.
2. Authenticate with npx wrangler login.
3. Deploy with npm run deploy.
4. Alternatively, add CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID as repository Actions secrets, then run the Deploy CinemaBox Library Worker workflow manually.
5. Install the deployed /manifest.json URL in Nuvio.

## Validation limits

A catalog entry means that CinemaBox returned the title and its detail record confirmed the same ID and media type, and that an exact-title Cinemeta match supplied an IMDb ID. This proves catalog presence, not guaranteed playback on every account or network. The catalog does not copy or redistribute media files.
