# CinemaBox 4K Plugins (isolated branch)

This branch is an isolated Nuvio plugin repository. The default `main` branch and the deployed CinemaBox Library metadata addon are unchanged.

## Install in Nuvio

Add this repository manifest under **Settings → Content & Discovery → Plugins**:

`https://raw.githubusercontent.com/HashimFaisal/CinemaBox_Library/cinemabox-4k-plugins/manifest.json`

Refresh the repository and enable **CBX-4K Pipeline Test**.

## Current validation state

- The repository manifest uses the Nuvio `scrapers` schema.
- The provider exports `getStreams(tmdbId, mediaType, season, episode)`.
- The provider is enabled so the app can verify discovery and invocation.
- The shared filter accepts explicit 2160p / 3840×2160 evidence only.
- Bare `4K` labels, lower resolutions, 8K, insecure URLs, and duplicates are rejected.
- The test provider intentionally returns an empty array. It is an install/runtime smoke test, not a live source provider.

## PenguPlay source migration

PenguPlay's public manifest/configuration exposes provider toggles but does not contain the local implementation code for each provider. A real provider can be added as a separate JS scraper after its authorized implementation or documented API contract is available. Each adapter must return candidates through the 2160p gate. Do not store personal tokens, cookies, or private manifest URLs in this repository.
