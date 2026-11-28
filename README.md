# CinemaBox Library

A Nuvio catalog backed by the CinemaBox API.

## Curated shelves

The feature branch exposes separate Nuvio catalog feeds for movies and series where the Nuvio protocol requires a single content type per catalog:

- Latest movies and latest series.
- Movies 2026 and series 2026 (exact year checked from CinemaBox detail release dates; not the API's relative year filter).
- Most-viewed movies and most-viewed series (CinemaBox `sort=views`).
- Horror movies and horror series (CinemaBox genre filter plus detail genre verification).
- Platform shelves use verified CinemaBox collection feeds rather than guessed company/provider metadata: Marvel movies (`collection_id=6`), HBO series (`32`), Disney movies (`25`), and Netflix series (`27`). The IDs and sample content were confirmed against the live `/home` response and `/shows/collections/{id}/more` endpoint. Each item is split using its actual `MOVIE` or `SERIES` type and verified again against its detail record. Apple TV, HBO movies, Netflix movies, Marvel series, and Disney series remain listed but intentionally return empty until a matching native collection is verified.
- Thriller, adventure, sci-fi, fantasy, crime, war, mystery, suspense, and magic, each split into movie and series feeds. Genre membership is verified against `post_info.genres`. For Magic, CinemaBox's search genre filter is bypassed and the Cartoon category is scanned because the confirmed example "انا وميا" is categorized as Cartoon while its detail genres include `Magic`. Suspense is also verified from detail metadata rather than assumed to be a supported search filter.

## Data and ordering

- Source category IDs: Movies `18`, Series `20`, Cartoon `39`.
- Release-year labels come from CinemaBox `post_info.release_date` (falling back to source year / matched metadata).
- Release shelves request CinemaBox `sort=release_date`; most-viewed shelves request `sort=views`.
- Every curated result is checked against its CinemaBox detail record before being mapped to IMDb metadata.
- Search and native-section pagination state is isolated per shelf.
- No playback URLs are published; playback remains the responsibility of the separate CinemaBox2 add-on.

## Deployment and validation

The deployed manifest is:

`https://cinemabox-library.pages.dev/manifest.json`

The CI workflow runs JavaScript syntax checks and the repository's Node test suite before deployment. Native provider section names and live API coverage still require confirmation against the live CinemaBox response and Nuvio after deployment. No production deploy or merge is performed by this feature branch.
