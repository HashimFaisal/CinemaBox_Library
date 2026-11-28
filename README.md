# CinemaBox Library

A Nuvio catalog backed by the CinemaBox API.

## Curated shelves

The feature branch exposes separate Nuvio catalog feeds for movies and series where the Nuvio protocol requires a single content type per catalog:

- Latest movies and latest series.
- Movies 2026 and series 2026 (exact year checked from CinemaBox detail release dates; not the API's relative year filter).
- Most-viewed movies and most-viewed series (CinemaBox `sort=views`).
- Horror movies and horror series (CinemaBox genre filter plus detail genre verification).
- Apple TV, Netflix, HBO, Marvel, and Disney, each split into movies and series. These shelves match only explicit provider/company metadata returned by CinemaBox detail records; they remain empty rather than guessing when the source does not expose a matching company field.
- Thriller, adventure, sci-fi, fantasy, crime, war, mystery, suspense, and magic, each split into movie and series feeds. Genre membership is verified against `post_info.genres`. For Magic, CinemaBox's search genre filter is bypassed and the Cartoon category is scanned because the confirmed example "انا وميا" is categorized as Cartoon while its detail genres include `Magic`. Suspense is also verified from detail metadata rather than assumed to be a supported search filter.

## Data and ordering

- Source category IDs: Movies `18`, Series `20`, Cartoon `39`.
- Release-year labels come from CinemaBox `post_info.release_date` (falling back to source year / matched metadata).
- Release shelves request CinemaBox `sort=release_date`; most-viewed shelves request `sort=views`.
- Every curated result is checked against its CinemaBox detail record before being mapped to IMDb metadata.
- Search pagination state is isolated per shelf, so one catalog cannot reuse another shelf's cursor.
- No playback URLs are published; playback remains the responsibility of the separate CinemaBox2 add-on.

## Deployment and validation

The deployed manifest is:

`https://cinemabox-library.pages.dev/manifest.json`

The CI workflow runs JavaScript syntax checks and the repository's Node test suite before deployment. Live API metadata coverage, provider-company field availability, and visibility in Nuvio still require post-deploy checks; the code intentionally does not invent missing company classifications.
