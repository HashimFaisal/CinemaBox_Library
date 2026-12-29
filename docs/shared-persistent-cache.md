# Shared persistent metadata cache

The addon can use a shared Upstash Redis REST store when the Vercel project has
these environment variables configured:

- `UPSTASH_REDIS_REST_URL`
- `UPSTASH_REDIS_REST_TOKEN`

Connect an Upstash Redis database to the Vercel project through the Marketplace
integration. Do not commit credentials or put them in the public manifest.

When configured, every function instance reads and writes the same KV records.
A small per-instance memory front cache reduces repeated Redis reads. Metadata
pages are indexed under their canonical CinemaBox ID (`cbx_N`) so requests
made with CinemaBox, IMDb, or TMDB identifiers can reuse the same page.

Metadata retention is based on `metaRecord.keep` (up to the existing 180-day
policy for settled records); freshness remains independent, so stale pages can
be served while a refresh is triggered. Redis TTL expires the record after its
retention deadline. The Vercel CDN remains an additional response cache.

Without both Upstash variables, local/test environments use memory only. This
fallback is not shared or durable. The project must not be described as using
persistent shared storage until the integration is connected and a live
cross-instance read-after-write test passes.
