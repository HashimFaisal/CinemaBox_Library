# Snapshot + Delta + Device Cache (architecture branch)

This branch introduces the first independent data-publication layer for the
CinemaBox Library.

## Data flow

1. A scheduled GitHub Actions job calls the CinemaBox API directly.
2. `scripts/build-snapshot.mjs` reads the `home` response exactly once.
3. It writes:
   - `snapshot/current.json`: complete latest home snapshot.
   - `snapshot/sections/<id>.json`: one file per shelf.
   - `snapshot/delta.json`: changed/new shelves and removed shelf IDs.
   - `snapshot/manifest.json`: version, hashes, counts and file index.
4. The build uses a staging directory and atomic rename. Invalid/incomplete
   source data fails the build before replacing the previous local output.
5. GitHub Pages distributes the generated static files. There is no request
   handler, private backend, database, Worker, D1, R2 or KV in this pipeline.

## Request budget

The scheduled snapshot build makes one upstream `home` request (with a
bounded fallback/retry only if the first host fails). It does not fetch every
title's details or every pagination page. Extra pages and title details must
remain lazy/on-demand in the consuming application.

## Device cache boundary

A library repository cannot write to a mobile app's private storage. The
consumer must persist `current.json` and its version locally, apply
`delta.json` when `delta.from` matches its saved version, and fall back to
the full snapshot if versions do not match. This repository publishes the
versioned data contract; app-side IndexedDB/SQLite integration is a separate
consumer-side change and must not be falsely represented as completed here.

## Commands

- `npm run check`
- `npm test`
- `npm run snapshot:build`

No production deployment is triggered from this architecture branch.
