# GitHub Static Library Experiment

This prototype lives only on `experiment/github-static-library`. It does not change `main`, Cloudflare settings, production deployments, or the existing addon.

## What is included

- The manifest exposes the **25 primary home sections** defined by `HOME_CATALOGS` in `src/config.js`, reusing the same section IDs, labels, types, CinemaBox category/genre filters, and collection IDs as the main addon.
- Sections include trending, recently added, latest movies/series, Arabic, Ramadan, Turkish, Asian, foreign, Indian, genre/popular, anime, animation, cartoon, Marvel, Top 250, documentaries, and TV programs.
- Mixed rows retain each result's actual `movie` or `series` type and preserve the main addon's alternating/ranked behavior.
- The sync writes one catalog JSON per section and includes section-only titles in the metadata queue, so published cards can resolve to static metadata.
- Movie and series metadata reuse the existing CinemaBox client and Stremio/Nuvio mappers. Series metadata includes season and episode video entries.

## Static limits

- This is a periodic snapshot, not a live API. List sections are capped at the first three upstream pages per sync; collections are capped at six pages.
- Search, live pagination/skip, Discover option selection, year filters, row genre filters, and personalized home-row configuration are not implemented by the static files. Those remain in the primary Cloudflare addon.
- Streams are not snapshotted; playback still requires the existing on-demand stream addon.
- Raw GitHub hosting, CORS/MIME behavior, Nuvio route resolution, image delivery, and playback must be tested in Nuvio before considering a user-facing switch.

## Workflow

GitHub Actions processes the inventory, home sections, and metadata in resumable batches. The static branch is the only sync target. The draft PR must remain unmerged until all acceptance checks pass.

## Safety

- No changes to `main`.
- No Cloudflare configuration, secrets, bindings, or production deployment changes.
- No production deployment is triggered by this branch or draft PR.
