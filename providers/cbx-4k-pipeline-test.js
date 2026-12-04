/*
 * CinemaBox 4K Nuvio plugin.
 * Install/runtime test and strict 2160p admission gate.
 * No live source adapter is faked here.
 */
function asText(value) {
  return typeof value === 'string' ? value : '';
}

function hasExplicit2160Evidence(stream) {
  if (!stream || typeof stream !== 'object') return false;
  var width = Number(stream.width || (stream.resolution && stream.resolution.width));
  var height = Number(stream.height || (stream.resolution && stream.resolution.height));
  if (Number.isFinite(width) && Number.isFinite(height)) {
    if ((width >= 3840 && height >= 2160) || (width >= 2160 && height >= 3840)) return true;
  }
  var evidence = [
    asText(stream.quality), asText(stream.title),
    asText(stream.name), asText(stream.filename)
  ].join(' ');
  return /(?:^|[^0-9])2160\s*p(?:[^0-9]|$)/i.test(evidence) ||
    /(?:^|[^0-9])(?:3840\s*[x×]\s*2160|2160\s*[x×]\s*3840)(?:[^0-9]|$)/i.test(evidence);
}

function isAllowed2160Stream(stream) {
  if (!hasExplicit2160Evidence(stream)) return false;
  if (!stream || typeof stream.url !== 'string' || !/^https:\/\//i.test(stream.url)) return false;
  var evidence = [
    asText(stream.quality), asText(stream.title),
    asText(stream.name), asText(stream.filename)
  ].join(' ');
  if (/(?:^|[^0-9])(?:480|720|1080|1440)\s*p(?:[^0-9]|$)/i.test(evidence)) return false;
  if (/(?:^|[^0-9])7680\s*[x×]\s*4320(?:[^0-9]|$)/i.test(evidence)) return false;
  return true;
}

function filter2160p(streams) {
  if (!Array.isArray(streams)) return [];
  var seen = Object.create(null);
  return streams.filter(function (stream) {
    if (!isAllowed2160Stream(stream) || seen[stream.url]) return false;
    seen[stream.url] = true;
    return true;
  }).map(function (stream) {
    return {
      name: stream.name || 'CBX-4K',
      title: stream.title || '2160p',
      url: stream.url,
      quality: '2160p',
      size: stream.size,
      headers: stream.headers
    };
  });
}

function getStreams(tmdbId, mediaType, season, episode) {
  console.log('[CBX-4K] pipeline test invoked', mediaType, tmdbId, season, episode);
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