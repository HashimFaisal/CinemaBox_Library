# CinemaBox Library

A Nuvio catalog backed by the CinemaBox API.

## Main screen: original CinemaBox shelves only

The public manifest exposes only the ten shelves resolved from CinemaBox's own `/api/v4/home` response:

- Latest Movies — أحدث الأفلام
- Latest Series — أحدث المسلسلات
- Featured Movies — أفلام مميزة
- Trending Series — مسلسلات رائجة
- Movies Must See — أفلام ننصح بها
- Shows You Must Watch — مسلسلات مختارة
- Anime — الأنمي
- Top Anime — أفضل الأنمي
- TV Shows — برامج التلفزيون
- Cartoon — الكرتون

No extra feeds created by this library are advertised as main-screen sections. Platform and genre collections such as Marvel, Netflix, and HBO are not top-level shelves. Their content/source logic remains separate from the native home-screen list.

The shelves are resolved against the current CinemaBox `/api/v4/home` response by section title, then use CinemaBox's own pagination endpoint and Nuvio's returned-item `skip` value.

Curated genre, year, and platform catalog routes remain implemented and callable by their direct catalog IDs, but are intentionally omitted from the manifest so they do not appear as extra home-screen shelves.

## Metadata and paging

- CinemaBox detail records are checked for title and media type.
- Catalog responses use direct IMDb/TMDB IDs when CinemaBox supplies them; otherwise they use a `cbx_` source ID. Full CinemaBox metadata is resolved on Nuvio's per-title meta request, avoiding bulk Cinemeta searches during shelf loading.
- Release years prefer CinemaBox detail dates.
- Shelf paging preserves the upstream cursor and tracks the number of valid results returned to Nuvio.
- Upstream catalog failures return a non-cacheable HTTP error instead of a misleading successful empty catalog response.
- No playback URLs are published; playback remains the responsibility of the separate CinemaBox2 add-on.

## Deployment and validation

Manifest: `https://cinemabox-library.pages.dev/manifest.json`

The repository CI runs JavaScript syntax checks and Node tests. The tests use controlled CinemaBox/Cinemeta fixtures; they validate routing and mapping behavior but do not substitute for a live API check or a final in-app Nuvio check.
