# GitHub Static Library Experiment

This prototype lives only on `experiment/github-static-library`; it does not change `main`, Cloudflare settings, production deployments, or the existing addon.

## Current prototype
- `scripts/build-static-library.mjs` fetches the latest 30 movies and 30 series from the CinemaBox API.
- It reuses the existing CinemaBox client and Stremio mappers.
- It writes a static manifest, two catalog JSON files, and one metadata JSON file per title.
- Series metadata includes season and episode video entries from the CinemaBox season-player endpoint.
- `test/static-library.test.mjs` covers catalog IDs, movie metadata, series seasons, and episode numbering.
- `.github/workflows/static-library-sync.yml` runs syntax checks and the full test suite, then generates a snapshot. It is isolated from the production deploy workflow.

## Static URL shape
Once the generated files exist, the manifest is intended to be read from:

`https://raw.githubusercontent.com/HashimFaisal/CinemaBox_Library/experiment/github-static-library/static-library/manifest.json`

The add-on then resolves static paths under `static-library/`, for example `catalog/movie/static-latest-movies.json` and `meta/series/cbx_ID.json`. Raw GitHub hosting, CORS, MIME handling, and Nuvio path resolution still require real-device verification.

## Known limits
- This is a first snapshot: 30 latest movies and 30 latest series only.
- Search, dynamic pagination, personalized configuration, and the full set of existing catalog categories are not included yet.
- The prototype is not a production replacement until Nuvio successfully opens the manifest, catalog pages, movie metadata, series episodes, and search behavior.
- GitHub is the sync source and static file host here; it is not being used as a live database or per-user write API.

## Safety
- No changes to `main`.
- No Cloudflare configuration, secrets, bindings, or production deployment changes.
- No production deployment is triggered by this branch or draft PR.
- Keep this PR draft and do not merge until all acceptance tests pass.