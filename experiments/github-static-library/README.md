# GitHub Static Library Experiment

This experiment is isolated on experiment/github-static-library. It does not change main, Cloudflare settings, production deployments, or the existing addon.

## Goal
Test whether pre-generated Stremio-compatible JSON can serve stable CinemaBox Library data without a request passing through Cloudflare Pages Functions.

## Proposed layout
static-library/manifest.json
static-library/catalog/movie/popular.json
static-library/catalog/movie/latest.json
static-library/catalog/series/popular.json
static-library/catalog/series/latest.json
static-library/meta/movie/cbx_ID.json
static-library/meta/series/cbx_ID.json
static-library/search/index.json
static-library/sync-manifest.json

## How it would work
A scheduled GitHub Actions job fetches CinemaBox API data, normalizes it using existing mapping rules, writes JSON files, validates them, and publishes only changed files to a static host (GitHub Pages or another static CDN). Nuvio reads catalog and meta JSON directly from that static host.

## Important protocol limitation
Static hosting serves files; it does not execute query logic. Arbitrary Stremio search requests (?search=...), dynamic pagination, and user-specific configuration cannot be implemented by static JSON files alone. They need either client-side search over a downloaded index (only if Nuvio supports it), or a small dynamic search endpoint. The prototype must test Nuvio compatibility for catalog pagination, search, and metadata IDs before claiming a full replacement.

## Cache and update model
- GitHub Actions is the writer; Nuvio clients are read-only.
- Fetch upstream data incrementally where possible; do not refetch every title on every run.
- Publish immutable/versioned data files first, then atomically update a small manifest/index pointer.
- Keep old data available during publication to avoid broken references.
- Use static-host/CDN HTTP caching; do not route reads through a Worker.
- Avoid one Git commit per title. Batch changed JSON files into one sync commit.
- Do not store API secrets or user-specific data in the repository.

## Acceptance tests
1. A static manifest opens in Nuvio.
2. Catalog rows and paging behave correctly without duplicate or missing titles.
3. Metadata opens by CinemaBox ID and preserves seasons and episodes.
4. Search behavior is measured separately; do not claim parity unless tested in Nuvio.
5. A sample update publishes only changed files and does not trigger the production deploy workflow.
6. Compare request counts, response sizes, and time-to-first-catalog against the current library.

## Safety boundaries
- No changes to main.
- No Cloudflare configuration, secrets, bindings, or production deployment changes.
- No edits to the existing production workflows in this experiment.
- This branch is a prototype only; do not merge until all acceptance tests pass.