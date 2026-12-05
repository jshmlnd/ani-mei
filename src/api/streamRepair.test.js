import test from 'node:test';
import assert from 'node:assert/strict';
import { repairProxiedUrl, repairSegmentUrl } from './streamRepair.js';

test('keeps a live repaired manifest when its cached segment host is dead', async () => {
  const candidate = 'https://worker/api/proxy/m3u8?url=https%3A%2F%2Fhealthy.example%2Fmaster.m3u8';
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    if (String(url).startsWith('https://megaplay.buzz/lib/check_domain.json')) {
      return Response.json({ fallback: 'healthy.example' });
    }
    if (String(url) === candidate && options?.method === 'HEAD') {
      return new Response(null, { status: 200 });
    }
    throw new Error(`Unexpected fetch: ${url}`);
  };
  try {
    const result = await repairProxiedUrl({
      probeUrl: 'https://worker/api/proxy/m3u8?token=dead',
      probe: async () => false,
      rebuild: () => candidate,
    });
    assert.equal(result, candidate);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('rewrites a dead tokenized segment onto the repaired manifest host', () => {
  const segment = 'https://aniko-backend.rk18109ry.workers.dev/api/proxy/ts?token=Mi8oLS1lT04LAAxQHEkbAAYdCR8GDgYUHF0AGgZYGTQyMThxPQJXBlEGBAQDX15TXAhUWgtIF0YSTENGRxo5Yj5pajpPUVFUUAcFUFhbUw8KXV0KFhJLFRVNFUQeYm84O2g9BQBNEAECS1ZFD1tGGlxDDkFfGAMT';
  const manifest = 'https://aniko-backend.rk18109ry.workers.dev/api/proxy/m3u8?url=https%3A%2F%2Fwlzr8.lootbeforehomework.site%2Fanime%2Fbb6d2babd7797d94d8f4a8600bc9b44e%2F0374bc7029df03efc9fa8c3f84df6bea%2Fmaster.m3u8';
  const expected = 'https://aniko-backend.rk18109ry.workers.dev/api/proxy/ts?token=Mi8oLS1lT04VDx4XXkkEBgUfDggIAAIUGhwZEAEYCjF1LzQqOk8ADAoJAEkFCl8OWQ4MDAtHRktEEExCE0A8bz1laG9QAwFaBlFSAkdZWVxYDw1YQENLFxJFRRIeOWI6PGY8UwdaVwADUAUNCEUYCQpDXl0XQ14CRFsWSXQxLDo';

  assert.equal(repairSegmentUrl(segment, manifest), expected);
  assert.equal(repairSegmentUrl(segment, 'https://worker/api/proxy/m3u8?token=unrepaired'), segment);
});
