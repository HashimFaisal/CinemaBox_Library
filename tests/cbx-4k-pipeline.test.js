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

test('rejects a bare 4K label without dimensions', () => {\n  assert.equal(gate.isAllowed2160Stream({ url: 'https://media.example/stream.mp4', quality: '4K' }), false);\n});\n\ntest('does not trust a 2160p label in a title or filename', () => {
  assert.equal(gate.isAllowed2160Stream({
    url: 'https://media.example/stream.mp4',
    title: 'Movie 2160p',
    filename: 'Movie.2160p.mkv'
  }), false);
});

test('rejects conflicting lower-quality metadata', () => {
  assert.equal(gate.isAllowed2160Stream({
    url: 'https://media.example/stream.mp4',
    quality: '1080p',
    title: 'Movie 2160p'
  }), false);
});

test('rejects insecure URLs and 8K streams', () => {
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
