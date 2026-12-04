const test = require('node:test');
const assert = require('node:assert/strict');
const gate = require('../providers/cbx-4k-pipeline-test.js');

test('accepts an explicit structured 2160p quality label', () => {
  assert.equal(gate.isAllowed2160Stream({
    url: 'https://media.example/stream.m3u8', quality: '2160p'
  }), true);
});

test('accepts explicit 3840x2160 dimensions', () => {
  assert.equal(gate.isAllowed2160Stream({
    url: 'https://media.example/stream.mp4', width: 3840, height: 2160
  }), true);
});

test('accepts dimensions nested under resolution', () => {
  assert.equal(gate.isAllowed2160Stream({
    url: 'https://media.example/stream.mp4',
    resolution: { width: 3840, height: 2160 }
  }), true);
});

test('rejects a bare 4K label without dimensions', () => {
  assert.equal(gate.isAllowed2160Stream({
    url: 'https://media.example/stream.mp4', quality: '4K'
  }), false);
});

test('does not trust a 2160p label in a title or filename', () => {
  assert.equal(gate.isAllowed2160Stream({
    url: 'https://media.example/stream.mp4',
    title: 'Movie 2160p',
    filename: 'Movie.2160p.mkv'
  }), false);
});

test('rejects conflicting lower-quality metadata', () => {
  assert.equal(gate.isAllowed2160Stream({
    url: 'https://media.example/stream.mp4',
    quality: '2160p',
    width: 1920,
    height: 1080
  }), false);
});

test('rejects lower quality, insecure URLs, and 8K', () => {
  assert.equal(gate.isAllowed2160Stream({
    url: 'https://media.example/stream.mp4', quality: '1080p'
  }), false);
  assert.equal(gate.isAllowed2160Stream({
    url: 'http://media.example/stream.mp4', quality: '2160p'
  }), false);
  assert.equal(gate.isAllowed2160Stream({
    url: 'https://media.example/stream.mkv', quality: '8K'
  }), false);
});

test('deduplicates accepted URLs', () => {
  const result = gate.filter2160p([
    { url: 'https://media.example/a.m3u8', quality: '2160p' },
    { url: 'https://media.example/a.m3u8', quality: '2160p' }
  ]);
  assert.equal(result.length, 1);
  assert.equal(result[0].quality, '2160p');
});

test('normalizes Arabic subtitle tracks and rejects unsafe or duplicate URLs', () => {
  const result = gate.normalizeSubtitleTracks([
    { url: 'https://subs.example/movie.ar.srt', lang: 'ar', name: 'العربية' },
    { url: 'https://subs.example/movie.ar.srt', language: 'ar' },
    { url: 'http://subs.example/movie.en.srt', language: 'en' },
    { url: '', language: 'en' }
  ]);
  assert.deepEqual(result, [{
    url: 'https://subs.example/movie.ar.srt',
    language: 'ar',
    name: 'العربية'
  }]);
});

test('keeps subtitle tracks attached when filtering valid 2160p streams', () => {
  const result = gate.filter2160p([{
    url: 'https://media.example/movie.mkv',
    quality: '2160p',
    subtitles: [
      { url: 'https://subs.example/movie.ar.srt', language: 'ar', name: 'Arabic' },
      { url: 'https://subs.example/movie.en.vtt', language: 'en' }
    ]
  }]);
  assert.equal(result.length, 1);
  assert.deepEqual(result[0].subtitles, [
    { url: 'https://subs.example/movie.ar.srt', language: 'ar', name: 'Arabic' },
    { url: 'https://subs.example/movie.en.vtt', language: 'en' }
  ]);
});

test('omits subtitles when a stream has no valid subtitle tracks', () => {
  const result = gate.filter2160p([{
    url: 'https://media.example/movie.mkv',
    quality: '2160p',
    subtitles: [{ url: 'http://subs.example/movie.ar.srt', language: 'ar' }]
  }]);
  assert.equal(result.length, 1);
  assert.equal(Object.hasOwn(result[0], 'subtitles'), false);
});

test('Nuvio runtime contract always resolves an array without network access', async () => {
  for (const mediaType of ['movie', 'tv']) {
    const result = await gate.getStreams('12345', mediaType, 1, 2);
    assert.deepEqual(result, []);
    assert.equal(Array.isArray(result), true);
  }
});

test('runtime contract tolerates missing optional episode arguments', async () => {
  assert.deepEqual(await gate.getStreams('12345', 'movie'), []);
});
