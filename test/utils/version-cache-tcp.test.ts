import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import axios from 'axios';
import NodeCache from 'node-cache';
import { test } from 'vitest';

import { createWaWebVersionResolver } from '../../src/utils/waWebVersionResolver';

test('a failed HTTP fetch must never store a socket or headers in the version cache', async () => {
  const server = createServer((_, res) => res.writeHead(429).end());
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const addr = server.address();
  assert(addr && typeof addr === 'object');
  const data = new NodeCache();
  try {
    const resolve = createWaWebVersionResolver({
      getCache: () => ({
        async set(key: string, val: unknown) { data.set(key, val); },
        async get(key: string) { return data.get(key); },
        async hGet() {},
        async hSet() {},
      }),
      embeddedVersion: [2, 1, 1],
      fetchSw: () => axios.get('http://127.0.0.1:' + addr.port, { proxy: false }),
      fetchFallback: async () => ({ version: [2, 3000, 1], isLatest: true }),
      logger: { info() {} },
    });
    assert.equal((await resolve({})).source, 'fallback');
    assert.deepEqual(data.get('baileys_fallback_version'), {
      version: [2, 3000, 1], isLatest: false, isEmbedded: false,
    });
  } finally {
    data.close();
    server.closeAllConnections();
    server.close();
  }
});
