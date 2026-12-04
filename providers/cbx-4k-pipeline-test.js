/*
 * CinemaBox 4K Nuvio Enhanced plugin pipeline.
 * Strict admission gate: metadata must explicitly identify 2160p or >=3840x2160.
 * Titles and filenames are deliberately NOT accepted as resolution evidence.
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

  // Only structured quality fields count. A filename/title containing "2160p"
  // is not reliable evidence of the actual stream resolution.
  var quality = textValue(stream.quality || stream.resolutionLabel || stream.resolution);
  return /^(?:2160p|2160\s*p|4k|uhd|3840\s*[x×]\s*2160)$/i.test(quality);
}

function isAllowed2160Stream(stream) {
  if (!hasExplicit2160Evidence(stream)) return false;
  if (typeof stream.url !== 'string' || !/^https:\/\//i.test(stream.url.trim())) return false;

  var quality = textValue(stream.quality || stream.resolutionLabel || '');
  if (/(?:480|720|1080|1440)\s*p/i.test(quality)) return false;
  if (/8k|7680\s*[x×]\s*4320/i.test(quality)) return false;

  var dims = readDimensions(stream);
  if (dims && (dims.width >= 7680 || dims.height >= 4320)) return false;
  return true;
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
    accepted.push({
      name: textValue(stream.name) || 'CBX-4K',
      title: textValue(stream.title) || '2160p',
      url: url,
      quality: '2160p',
      size: stream.size,
      language: stream.language,
      provider: stream.provider || 'CinemaBox 4K',
      headers: stream.headers
    });
  });
  return accepted;
}

function getStreams(tmdbId, mediaType, season, episode) {
  console.log('[CBX-4K] pipeline test invoked', mediaType, tmdbId, season, episode);
  // Intentionally empty until a real, permitted provider adapter is integrated.
  return Promise.resolve([]);
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    getStreams: getStreams,
    hasExplicit2160Evidence: hasExplicit2160Evidence,
    isAllowed2160Stream: isAllowed2160Stream,
    filter2160p: filter2160p
  };
}
