# CinemaBox 4K Plugins — Nuvio Enhanced

This is an isolated plugin repository on branch `cinemabox-4k-plugins`. The default `main` branch and the deployed CinemaBox Library metadata addon are unchanged.

## Target app

Built against the plugin system present in **Nuvio Enhanced** (the `luqmanfadlli/NuvioMobile-Enhanced` repository, branch `enhanced`). The Enhanced source contains:
- `PluginManifestParser` with a manifest containing `name`, `version`, and non-empty `scrapers`.
- `PluginRuntime.executePlugin`, which loads scraper JavaScript and calls `module.exports.getStreams(tmdbId, mediaType, season, episode)`.
- `PluginRepository.addRepository` and a Plugins settings screen for installing a manifest URL.
- Android Full plugin runtime implementation.

## Install

In Nuvio Enhanced, open **Settings → Content & Discovery → Plugins**, then add:

`https://raw.githubusercontent.com/HashimFaisal/CinemaBox_Library/cinemabox-4k-plugins/manifest.json`

Refresh the repository and enable **CBX-4K Pipeline Test**.

## Current validation state

- Manifest follows the actual Enhanced `PluginManifest` model: `name`, `version`, `description`, `author`, `scrapers[]`.
- Scraper uses the Enhanced fields `id`, `name`, `version`, `filename`, `supportedTypes`, `enabled`, and `formats`.
- Runtime entry point is `module.exports.getStreams(tmdbId, mediaType, season, episode)`.
- The test provider intentionally returns an empty array. It validates installation and invocation only; it is not a live source provider.
- The 2160p gate accepts only structured `2160p` / `3840x2160` metadata or explicit 3840×2160 dimensions. It does not trust titles or filenames, and rejects bare “4K” labels, lower resolutions, 8K, insecure URLs, and duplicate URLs.
- Automated Node.js tests cover the admission gate; the current suite passes 7/7 cases.

## PenguPlay migration

The public PenguPlay manifest/configuration reveals provider names and settings, not the local JavaScript implementation of each resolver. A real provider adapter must be migrated from the authorized implementation or built against a documented provider API. No PenguPlay login token, cookie, or private manifest URL belongs in this public repository.
