# CinemaBox Library

A Nuvio catalog backed by the CinemaBox API.

## Native CinemaBox home shelves

The manifest restores the ten native home sections that were previously removed:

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

These shelves are resolved against the current CinemaBox `/api/v4/home` response by section title rather than relying on hard-coded numeric section IDs. Each shelf follows CinemaBox's own section pagination endpoint and Nuvio's returned-item `skip` value.

## Additional catalogs

The manifest also retains 28 additional feeds:
- 2026 movie/series releases (latest feeds are already covered by the native shelves above).
- Most-viewed movies and series.
- Horror movies and series.
- Verified native collection feeds: Netflix series, HBO series, Marvel movies and Disney movies.
- Thriller, adventure, sci-fi, fantasy, crime, war, mystery, suspense and magic, each split into movie and series feeds.

Six platform feeds that have no verified CinemaBox collection ID are no longer advertised as empty catalogs. Every extra parameter is optional so it does not prevent a shelf from appearing on the Nuvio home screen.

## Metadata and paging

- CinemaBox detail records are checked for title and media type.
- IMDb IDs are matched by exact normalized title when CinemaBox does not supply a valid IMDb ID.
- Release years prefer CinemaBox detail dates.
- Shelf paging preserves the upstream cursor and tracks the number of valid results returned to Nuvio.
- Upstream catalog failures return a non-cacheable HTTP error instead of a misleading successful empty catalog response.
- No playback URLs are published; playback remains the responsibility of the separate CinemaBox2 add-on.

## Deployment and validation

Manifest: `https://cinemabox-library.pages.dev/manifest.json`

The repository CI runs JavaScript syntax checks and Node tests. The tests use controlled CinemaBox/Cinemeta fixtures; they validate routing and mapping behavior but do not substitute for a live API check or a final in-app Nuvio check.
