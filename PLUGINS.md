# CinemaBox 4K Plugins — Nuvio Enhanced

This is an isolated plugin repository on branch `cinemabox-4k-plugins`. The default `main` branch and the deployed CinemaBox Library metadata addon are unchanged.

## Target app

Built against the plugin system present in **Nuvio Enhanced** (the `luqmanfadlli/NuvioMobile-Enhanced` repository, branch `enhanced`). The Enhanced source contains:
- `PluginManifestParser` with a manifest containing `name`, `version`, and non-empty `scrapers`.
- `PluginRuntime.executePlugin`, which calls `module.exports.getStreams(tmdbId, mediaType, season, episode)`.
- The optional `module.exports.onSettings()` hook for per-plugin settings.
- A QuickJS fetch bridge and the `TMDB_API_KEY` value exposed to plugin scripts.

## Install

In Nuvio Enhanced, open **Settings → Content & Discovery → Plugins**, then add:

`https://raw.githubusercontent.com/HashimFaisal/CinemaBox_Library/cinemabox-4k-plugins/manifest.json` (currently v0.4.2)

Refresh the repository and enable **PenguPlay 4K**. Open that plugin's settings and paste your own PenguPlay personal manifest URL there. Do not post that URL in issues, chats, or source code; it is not stored in this public repository.

## PenguPlay 4K bridge

- Uses the user's configured PenguPlay Stremio-compatible manifest path and its standard `/stream/{movie|series}/{id}.json` endpoint.
- Maps the Nuvio TMDB ID to an IMDb ID through TMDB `external_ids`, using the TMDB API key already configured in Nuvio.
- For series, includes the selected season and episode in the stream ID.
- Keeps only HTTPS streams with an explicit `2160p` or `3840x2160` label. It rejects ambiguous bare `4K`, lower resolutions, 8K, non-HTTPS links, and duplicate URLs.
- The adapter does not perform login, harvest tokens, or bypass PenguPlay's human-verification flow. It uses the personal manifest URL the user already obtained through the normal PenguPlay process.
- The personal manifest URL is read from the plugin's settings at runtime. It is not embedded in the repository or written to logs.

## Validation status

- The PenguPlay bridge's offline mocked tests pass **5/5**: settings schema, strict quality filtering, movie ID mapping and endpoint construction, series season/episode routing, and fail-soft behavior.
- These are offline tests; a live response from the user's personal PenguPlay endpoint has not been verified. Availability of actual 2160p streams depends on the selected PenguPlay sources and the title.
- The install manifest now lists only `PenguPlay 4K`; the offline pipeline test remains in the repository for development but is not presented as an installable scraper.

## Runtime contract

Every scraper exports `getStreams(tmdbId, mediaType, season, episode)` and returns an array of stream objects. Nuvio Enhanced parses `url`, `title`, `name`, `quality`, `headers`, `size`, `language`, `provider`, and `type`.

## PenguPlay source separation

PenguPlay is a Stremio-protocol addon, not a Nuvio plugin repository. This bridge adapts its standard stream response into Nuvio's local plugin contract; it does not copy PenguPlay's private resolver implementation. Splitting its internal sources into separately enabled Nuvio plugins requires distinct provider identities in the returned data or separately documented source endpoints.
