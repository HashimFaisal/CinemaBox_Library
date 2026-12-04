# PenguPlay Plugin Compatibility — Nuvio Enhanced

This isolated branch contains a **plugin-format compatibility shell** for the PenguPlay project. It is separate from the CinemaBox metadata addon.

## Scope of this stage

- Validate that Nuvio Enhanced can discover the manifest and load the JavaScript module.
- Validate the expected `getStreams(tmdbId, mediaType, season, episode)` runtime contract.
- Keep runtime behavior offline and deterministic; the shell intentionally returns an empty result.
- Keep the existing 2160p validation helpers available for offline unit tests only.

This stage does not connect to external stream endpoints or retrieve playable media URLs. It is a packaging/runtime compatibility check, not a completed live-source conversion.

## Install for compatibility testing

Add this manifest URL in Nuvio Enhanced's Plugins settings:

`https://raw.githubusercontent.com/HashimFaisal/CinemaBox_Library/cinemabox-4k-plugins/manifest.json`

Refresh the repository and enable **PenguPlay Plugin Shell**. It should load as a plugin, but it will not return playable streams.

## Runtime contract

The module exports:

`getStreams(tmdbId, mediaType, season, episode)`

The current shell resolves to an empty array intentionally. This makes it possible to test plugin discovery and runtime loading without connecting a stream provider.

## Branch isolation

All work stays on `cinemabox-4k-plugins`. The default `main` branch and deployed CinemaBox Library metadata addon are not changed.
