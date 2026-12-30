# CinemaBox Catalog for Nuvio

This folder contains a standalone catalog provider for Nuvio's GitHub-hosted Plugin system.

## Install manifest

`https://raw.githubusercontent.com/HashimFaisal/CinemaBox_Library/feature/nuvio-catalog-plugin/nuvio-plugin/manifest.json`

Add that URL from Nuvio's **Plugins** screen.

## Provider contract

- `getCatalog({ catalogId, type, skip })` returns `{ metas: [...] }`.
- `getMeta({ id, type, catalogId })` returns `{ meta: {...} }`.

The provider requests CinemaBox API hosts directly from the app. GitHub only hosts the manifest and JavaScript provider; no Cloudflare Worker or separate catalog server is used.

Playback is intentionally separate and remains the responsibility of the CinemaBox playback/scraper plugin.
