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
   - `snapshot/catalogs.json` and `snapshot/catalogs/<id>.json`: first-page
     catalog payloads mapped to Stremio/Nuvio meta-card shape, split by movie
     and series, retaining CinemaBox section order.
   - `current.json` also carries the normalized catalogs; `delta.json`
     carries changed raw sections and changed normalized catalogs so the
     device cache can update both in one version transition.
4. The build uses a staging directory and atomic rename. Invalid/incomplete
   source data fails the build before replacing the previous local output.
5. GitHub Pages distributes the generated static files. There is no request
   handler, private backend, database, Worker, D1, R2 or KV in this pipeline.

## Request budget

The scheduled snapshot build makes one upstream `home` request (with a
bounded fallback/retry only if the first host fails). It does not fetch every
title's details or every pagination page. Extra pages and title details must
remain lazy/on-demand in the consuming application.

## Catalog and image compatibility

The snapshot adapter reuses the existing `toCatalogItems` mapper and keeps
the same `cbx_<id>` identifiers, title/year/genre/rating fields, and movie /
series types. Static catalog artwork is emitted as direct CinemaBox image
URLs; this path does not add the old image-proxy URL. It does not rewrite or
replace the existing live addon responses.

These are first-page cards from the CinemaBox `home` response only. They are
not the complete paginated catalog index and do not include title detail
records, cast, seasons, or episodes. Search and full metadata therefore remain
unimplemented in the static snapshot contract. It must not be published as a
replacement addon until those routes have a verified implementation.

## Device cache boundary

A library repository cannot write to a mobile app's private storage. The
consumer supplies a persistent `storage.get(key)` / `storage.set(key, value)`
adapter. `src/snapshot-client.js` stores both raw sections and normalized
catalog cards, applies only a version-matching delta to both collections, and
falls back to the full snapshot when versions do not match. When offline it
returns the last complete local snapshot. Wiring that adapter into a particular
mobile app remains a separate consumer-side integration.

## Commands

- `npm run check`
- `npm test`
- `npm run snapshot:build`

No production deployment is triggered from this architecture branch.
