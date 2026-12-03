import test from 'node:test';
import assert from 'node:assert/strict';
import { isTransientError, withTransientRetry } from '../scripts/retry-transient.mjs';

test('transient upstream failures retry with bounded backoff then succeed', async () => {
  let calls = 0;
  const delays = [];
  const result = await withTransientRetry(async () => {
    calls++;
    if (calls < 3) {
      const error = new Error('upstream_http_502');
      error.status = 502;
      throw error;
    }
    return 'ok';
  }, { sleep: async (ms) => delays.push(ms) });
  assert.equal(result, 'ok');
  assert.equal(calls, 3);
  assert.deepEqual(delays, [500, 1000]);
});

test('permanent failures are not retried', async () => {
  let calls = 0;
  await assert.rejects(() => withTransientRetry(async () => {
    calls++;
    throw new Error('invalid_details_123');
  }, { sleep: async () => {} }), /invalid_details_123/);
  assert.equal(calls, 1);
});

test('timeouts and unreachable upstream errors are transient; client errors are not', () => {
  assert.equal(isTransientError(new Error('upstream_timeout')), true);
  assert.equal(isTransientError(new Error('upstream_unreachable')), true);
  const badRequest = new Error('upstream_http_400');
  badRequest.status = 400;
  assert.equal(isTransientError(badRequest), false);
});
