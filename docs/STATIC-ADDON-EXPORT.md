# Static Nuvio addon export

This export runs the existing CinemaBox addon logic at build time and writes
ordinary Nuvio protocol JSON files. At runtime, GitHub Pages only serves those
files; there is no request handler, Worker, D1, R2, KV, private server, or
per-user backend.

## Build

```sh
npm ci
npm run check
npm test
npm run static:addon:build
```

Output is written to `public/static-addon/`:

- `manifest.json`: Nuvio addon manifest.
- `catalog/{type}/{id}.json` and finite extra variants: catalog pages.
- `catalog/{type}/{id}/skip=N.json`: subsequent pages, using Nuvio's skip
  offset (the number of items already returned).
- `meta/{type}/{id}.json`: full metadata, including cast and series videos,
  seasons and episodes.
- `library-index.json`: route hashes, counts and the snapshot version.
- `delta.json`: changed routes and removed routes since the previous local
  output index, when one is available.

The builder reuses `createAddon().handle()`, so it uses the library's existing
CinemaBox API client, mapping, catalog rules, detail resolution, cast handling,
and season/episode logic. It builds in a staging directory and only replaces
the previous output after every requested route passes validation. A partial
catalog page or incomplete metadata response fails the build.

## Device caching and updates

Each catalog page and metadata page is an independent static URL. Nuvio's own
HTTP client can cache successful GET responses on the device according to the
static host's HTTP cache headers. Reopening a title or row therefore requests
only the individual resources that are missing or expired, rather than
rebuilding the whole library.

The build creates a route-level delta for auditing and incremental publishing.
Nuvio does not consume this custom `delta.json`; its device cache is the
runtime cache. GitHub Pages does not let this repository set arbitrary
per-route response headers, so the exact device cache lifetime is determined
by the headers GitHub Pages sends, not by this builder.

## Deliberate protocol limitation: dynamic search

Nuvio sends arbitrary search terms in a catalog URL, for example
`/catalog/movie/classics/search=some%20words.json`. GitHub Pages serves files
and does not execute server-side request logic. It cannot turn an arbitrary
search term into a CinemaBox API request or filter a catalog at request time.

Therefore the static manifest removes search extras and search-only catalogs
instead of advertising routes that will return 404. All finite, predeclared
catalog variants can be generated, but arbitrary search is not supported by
this static-only export. Restoring live arbitrary search requires a dynamic
HTTP endpoint or a change in the Nuvio app; neither is introduced here.

## Safety boundary

This is a build pipeline, not a production release. The static output must be
built and inspected before any Pages deployment. The existing production
library is not changed by running this command or the build-only workflow.

## Direct provider catalogs and build limits

Streaming-provider rows in this static build do not depend on generated
`public/pv` files or a D1 identity registry. The build queries TMDB's provider
catalogs and bridges candidate titles back to CinemaBox using the addon's
existing exact-title and near-year matching. It scans the same bounded
25-page source window used by the former provider-data builder, continues past
candidate pages that contain no CinemaBox match, reuses each TMDB source page
for both halves of pagination, and shares the discovered results between the
movie and series variants. Both the home provider rows and the provider Discover catalog use the same 20-item page size as the live API bridge. A failed provider lookup remains
a retryable build error; it is not silently published as an empty service row.

Catalog plans are processed with low concurrency, while title metadata uses a
separate bounded concurrency setting
(`CBX_STATIC_META_CONCURRENCY`, default 6). This avoids serial detail requests
without sending an unbounded burst to CinemaBox.
Transient metadata responses, CinemaBox timeouts, and rate limits are retried with bounded backoff; permanent invalid IDs fail immediately. The builder publishes only after a full metadata response is verified.

Normal pushes run syntax and unit tests. The expensive live API build runs only
when manually dispatched or when a commit message contains `[live-build]`.
