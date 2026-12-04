/*
 * Offline Nuvio Enhanced plugin compatibility and 2160p admission tests.
 * This module deliberately performs no network requests and returns no playable
 * media. The quality gate is for deterministic local test fixtures only.
 */
function textValue(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function readDimensions(stream) {
  if (!stream || typeof stream !== 'object') return null;
  var resolution = stream.resolution && typeof stream.resolution === 'object'
    ? stream.resolution : {};
  var width = Number(stream.width || resolution.width || 0);
  var height = Number(stream.height || resolution.height || 0);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null;
  return { width: width, height: height };
}

function hasExplicit2160Evidence(stream) {
  if (!stream || typeof stream !== 'object') return false;
  var dims = readDimensions(stream);
  if (dims && dims.width >= 3840 && dims.height >= 2160) return true;
  var quality = textValue(stream.quality || stream.resolutionLabel || stream.resolution);
  return /^(?:2160p|2160 p|3840[ x×]2160)$/i.test(quality);
}

function isAllowed2160Stream(stream) {
  if (!hasExplicit2160Evidence(stream)) return false;
  if (typeof stream.url !== 'string' || !stream.url.trim().toLowerCase().startsWith('https://')) return false;

  var quality = textValue(stream.quality || stream.resolutionLabel || '');
  if (/(?:480|720|1080|1440) p/i.test(quality)) return false;
  if (/8k|7680[ x×]4320/i.test(quality)) return false;

  var dims = readDimensions(stream);
  if (dims) {
    if (dims.width < 3840 || dims.height < 2160) return false;
    if (dims.width >= 7680 || dims.height >= 4320) return false;
  }
  return true;
}

function normalizeSubtitleTracks(subtitles) {
  if (!Array.isArray(subtitles)) return [];
  var seen = Object.create(null);
  var normalized = [];
  subtitles.forEach(function (subtitle) {
    if (!subtitle || typeof subtitle !== 'object') return;
    var url = textValue(subtitle.url);
    if (!url.toLowerCase().startsWith('https://') || seen[url]) return;
    var language = textValue(subtitle.language || subtitle.lang || subtitle.languageCode) || 'Unknown';
    var name = textValue(subtitle.name || subtitle.label);
    var headers = {};
    if (subtitle.headers && typeof subtitle.headers === 'object' && !Array.isArray(subtitle.headers)) {
      Object.keys(subtitle.headers).forEach(function (key) {
        var value = textValue(subtitle.headers[key]);
        if (key && value) headers[key] = value;
      });
    }
    var track = { url: url, language: language };
    if (name) track.name = name;
    if (Object.keys(headers).length) track.headers = headers;
    seen[url] = true;
    normalized.push(track);
  });
  return normalized;
}

function filter2160p(streams) {
  if (!Array.isArray(streams)) return [];
  var seen = Object.create(null);
  var accepted = [];
  streams.forEach(function (stream) {
    if (!isAllowed2160Stream(stream)) return;
    var url = stream.url.trim();
    if (seen[url]) return;
    seen[url] = true;
    var result = {
      name: textValue(stream.name) || 'CBX-4K',
      title: textValue(stream.title) || '2160p',
      url: url,
      quality: '2160p',
      size: stream.size,
      language: stream.language,
      provider: stream.provider || 'CinemaBox 4K',
      headers: stream.headers
    };
    var subtitles = normalizeSubtitleTracks(stream.subtitles);
    if (subtitles.length) result.subtitles = subtitles;
    accepted.push(result);
  });
  return accepted;
}

function getStreams(tmdbId, mediaType, season, episode) {
  // Nuvio Enhanced runtime signature; offline shell intentionally returns no streams.
  void tmdbId;
  void mediaType;
  void season;
  void episode;
  return Promise.resolve([]);
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    getStreams: getStreams,
    hasExplicit2160Evidence: hasExplicit2160Evidence,
    isAllowed2160Stream: isAllowed2160Stream,
    normalizeSubtitleTracks: normalizeSubtitleTracks,
    filter2160p: filter2160p
  };
}
