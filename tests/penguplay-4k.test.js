const test = require('node:test');
const assert = require('node:assert/strict');
const plugin = require('../providers/penguplay-4k.js');

function response(payload, ok = true) {
  return {
    ok,
    status: ok ? 200 : 503,
    json: async () => payload
  };
}

test('settings exposes a private personal-manifest field', async () => {
  const fields = await plugin.onSettings();
  assert.equal(fields.length, 1);
  assert.equal(fields[0].key, 'penguManifestUrl');
  assert.equal(fields[0].type, 'text');
});

test('rejects streams without an explicit 2160p label', () => {
  const result = plugin.filterPenguStreams([
    { url: 'https://cdn.example/a.m3u8', title: '2160p' },
    { url: 'https://cdn.example/b.m3u8', title: '4K' },
    { url: 'https://cdn.example/name-only.m3u8', name: 'PenguPlay 2160p' },
    { url: 'https://cdn.example/c.m3u8', title: '1080p' },
    { url: 'http://cdn.example/d.m3u8', title: '2160p' },
    { url: 'https://cdn.example/e.m3u8', title: '2160p 8K' }
  ]);
  assert.equal(result.length, 1);
  assert.equal(result[0].url, 'https://cdn.example/a.m3u8');
  assert.equal(result[0].quality, '2160p');
});

test('maps TMDB movie ID to IMDb and queries the personal PenguPlay stream endpoint', async () => {
  const oldFetch = global.fetch;
  global.SCRAPER_SETTINGS = { penguManifestUrl: 'https://pengu.uk/private-path/manifest.json' };
  global.TMDB_API_KEY = 'test-tmdb-key';
  const requested = [];
  global.fetch = async (url) => {
    requested.push(String(url));
    if (String(url).includes('/external_ids?')) return response({ imdb_id: 'tt1234567' });
    return response({
      streams: [
        { name: 'Pengu source', title: '2160p WEB-DL', url: 'https://cdn.example/movie.m3u8' },
        { name: 'Pengu source', title: '1080p', url: 'https://cdn.example/lower.mp4' }
      ]
    });
  };
  try {
    const streams = await plugin.getStreams('550', 'movie');
    assert.equal(streams.length, 1);
    assert.equal(streams[0].quality, '2160p');
    assert.ok(requested[0].includes('/movie/550/external_ids'));
    assert.ok(requested[1].includes('/stream/movie/tt1234567.json'));
    assert.ok(requested[1].includes('/private-path/stream/movie/tt1234567.json'));
  } finally {
    global.fetch = oldFetch;
    delete global.SCRAPER_SETTINGS;
    delete global.TMDB_API_KEY;
  }
});

test('uses season and episode in the series endpoint', async () => {
  const oldFetch = global.fetch;
  global.SCRAPER_SETTINGS = { penguManifestUrl: 'https://pengu.uk/private-path/manifest.json' };
  global.TMDB_API_KEY = 'test-tmdb-key';
  const requested = [];
  global.fetch = async (url) => {
    requested.push(String(url));
    if (String(url).includes('/external_ids?')) return response({ imdb_id: 'tt7654321' });
    return response({ streams: [] });
  };
  try {
    await plugin.getStreams('1399', 'tv', 2, 7);
    assert.ok(requested[1].includes('/stream/series/tt7654321:2:7.json'));
  } finally {
    global.fetch = oldFetch;
    delete global.SCRAPER_SETTINGS;
    delete global.TMDB_API_KEY;
  }
});

test('fails soft when the personal URL is missing or malformed', async () => {
  const oldFetch = global.fetch;
  let called = false;
  global.SCRAPER_SETTINGS = { penguManifestUrl: 'https://example.com/manifest.json' };
  global.TMDB_API_KEY = 'test-tmdb-key';
  global.fetch = async () => { called = true; return response({}); };
  try {
    assert.deepEqual(await plugin.getStreams('550', 'movie'), []);
    assert.equal(called, false);
  } finally {
    global.fetch = oldFetch;
    delete global.SCRAPER_SETTINGS;
    delete global.TMDB_API_KEY;
  }
});
