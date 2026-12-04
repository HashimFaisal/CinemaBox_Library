/*
 * PenguPlay 4K bridge for Nuvio Enhanced.
 *
 * Uses the user's own PenguPlay Stremio-compatible manifest URL via the
 * documented stream endpoint. No login flow, token harvesting, or challenge
 * bypass is implemented. The personal URL is stored only in Nuvio plugin
 * settings and is never logged or embedded in this repository.
 *
 * Nuvio supplies TMDB_API_KEY; TMDB external_ids maps TMDB IDs to IMDb IDs.
 */
function cleanText(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function getPersonalAddonBase() {
  var raw = cleanText(
    globalThis.SCRAPER_SETTINGS && globalThis.SCRAPER_SETTINGS.penguManifestUrl
  );
  if (!raw || !/^https:\/\/pengu\.uk\//i.test(raw)) return '';
  // Only accept the personal manifest URL shape; never log or expose its path.
  var clean = raw.split('#')[0].split('?')[0].replace(/\/+$/, '');
  if (!/\/manifest\.json$/i.test(clean)) return '';
  return clean.replace(/\/manifest\.json$/i, '');
}

function has2160Label(stream) {
  if (!stream || typeof stream !== 'object') return false;
  var quality = cleanText(stream.quality);
  var title = cleanText(stream.title);
  // Provider names are not quality metadata; trust only the stream's quality/title fields.
  var evidence = [quality, title].join(' ');
  if (/(?:^|[^0-9])(?:480|720|1080|1440)\s*p(?:[^0-9]|$)/i.test(evidence)) return false;
  if (/(?:^|[^0-9])7680\s*[x×]\s*4320(?:[^0-9]|$)|\b8k\b/i.test(evidence)) return false;
  return /(?:^|[^0-9])2160\s*p(?:[^0-9]|$)/i.test(evidence) ||
    /(?:^|[^0-9])3840\s*[x×]\s*2160(?:[^0-9]|$)/i.test(evidence);
}

function filterPenguStreams(streams) {
  if (!Array.isArray(streams)) return [];
  var seen = Object.create(null);
  var output = [];
  streams.forEach(function (stream) {
    if (!has2160Label(stream)) return;
    var url = cleanText(stream.url);
    if (!/^https:\/\//i.test(url) || seen[url]) return;
    seen[url] = true;
    output.push({
      name: cleanText(stream.name) || 'PenguPlay',
      title: cleanText(stream.title) || '2160p',
      url: url,
      quality: '2160p',
      size: stream.size,
      language: stream.language,
      provider: 'PenguPlay',
      type: stream.type,
      headers: stream.headers
    });
  });
  return output;
}

async function resolveImdbId(tmdbId, mediaType) {
  var kind = mediaType === 'movie' ? 'movie' : 'tv';
  var apiKey = cleanText(globalThis.TMDB_API_KEY);
  if (!apiKey) return '';
  var response = await fetch(
    'https://api.themoviedb.org/3/' + kind + '/' +
    encodeURIComponent(String(tmdbId)) + '/external_ids?api_key=' +
    encodeURIComponent(apiKey)
  );
  if (!response || !response.ok) return '';
  var data = await response.json();
  return data && typeof data.imdb_id === 'string' ? data.imdb_id : '';
}

async function getStreams(tmdbId, mediaType, season, episode) {
  try {
    var base = getPersonalAddonBase();
    if (!base || !tmdbId || (mediaType !== 'movie' && mediaType !== 'tv')) return [];

    var imdbId = await resolveImdbId(tmdbId, mediaType);
    if (!/^tt\d+$/i.test(imdbId)) return [];

    var routeType = mediaType === 'movie' ? 'movie' : 'series';
    var streamId = imdbId;
    if (mediaType === 'tv') {
      var s = Number(season);
      var e = Number(episode);
      if (!Number.isInteger(s) || !Number.isInteger(e) || s < 1 || e < 1) return [];
      streamId += ':' + s + ':' + e;
    }

    var endpoint = base + '/stream/' + routeType + '/' + streamId + '.json';
    var response = await fetch(endpoint, { headers: { Accept: 'application/json' } });
    if (!response || !response.ok) return [];
    var payload = await response.json();
    return filterPenguStreams(payload && payload.streams);
  } catch (error) {
    console.log('[PenguPlay-4K] request failed: ' + (error && error.message ? error.message : 'unknown error'));
    return [];
  }
}

async function onSettings() {
  return [{
    type: 'text',
    key: 'penguManifestUrl',
    label: 'PenguPlay personal manifest URL',
    placeholder: 'https://pengu.uk/.../manifest.json',
    description: 'Paste your own PenguPlay manifest URL here in Nuvio. It stays in local plugin settings; do not share it or commit it.'
  }];
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    getStreams: getStreams,
    onSettings: onSettings,
    filterPenguStreams: filterPenguStreams,
    has2160Label: has2160Label
  };
}
