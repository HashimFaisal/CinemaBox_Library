# PenguPlay Plugin Compatibility — Nuvio Enhanced

This isolated branch contains a **plugin-format compatibility shell** for the PenguPlay project. It is separate from the CinemaBox metadata addon.

## Scope of this stage

- Validate that Nuvio Enhanced can discover the manifest and load the JavaScript module.
- Validate the expected `getStreams(tmdbId, mediaType, season, episode)` runtime contract.
- Validate the Nuvio plugin subtitle-track object shape and preserve subtitle tracks through the 2160p filter.
- Keep runtime behavior offline and deterministic; the shell intentionally returns an empty result.
- Keep the existing 2160p validation helpers available for offline unit tests only.

This stage does not connect to external stream or subtitle endpoints or retrieve playable media URLs. It is a packaging/runtime compatibility check, not a completed live-source conversion.

## Subtitle contract

Nuvio Enhanced reads subtitle tracks from the `subtitles` array attached to each stream result. A provider should return a stream in this shape:

```javascript
{
  title: 'Movie 2160p',
  url: 'https://media.example/movie.mkv',
  quality: '2160p',
  subtitles: [
    {
      url: 'https://subs.example/movie.ar.srt',
      language: 'ar',
      name: 'Arabic'
    }
  ]
}
```

The plugin normalizes subtitle URLs to HTTPS, removes duplicate URLs, and preserves `language`, optional `name`, and optional request `headers`. Supported subtitle retrieval must still be connected to a real provider before tracks can appear during playback.

## Install for compatibility testing

Add this manifest URL in Nuvio Enhanced's Plugins settings:

`https://raw.githubusercontent.com/HashimFaisal/CinemaBox_Library/cinemabox-4k-plugins/manifest.json`

Refresh the repository and enable **PenguPlay Plugin Shell**. It should load as a plugin, but it will not return playable streams.

## Runtime contract

The module exports:

`getStreams(tmdbId, mediaType, season, episode)`

The current shell resolves to an empty array intentionally. This makes it possible to test plugin discovery and runtime loading without connecting a stream provider.

## Branch isolation

All work stays on `cinemabox-4k-plugins`. The default `main` branch and deployed CinemaBox Library metadata addon are not changed.
