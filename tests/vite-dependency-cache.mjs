import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { createServer } from 'vite';

test('a returning client revalidates the model-viewer entry and can load its chunks', async (t) => {
  const cacheDir = await mkdtemp(resolve('node_modules/.vite-dep-test-'));
  t.after(() => rm(cacheDir, { recursive: true, force: true }));
  const server = await createServer({
    cacheDir,
    server: { host: '127.0.0.1', port: 0, hmr: false, watch: null },
  });
  try {
    await server.listen();
    const base = server.resolvedUrls.local[0];
    const source = await (await fetch(new URL('/src/render-quality.js', base))).text();
    const entry = source.match(/"([^"]*model-viewer-base__js\.js\?v=[^"]+)"/)?.[1];
    assert.ok(entry, 'expected a versioned model-viewer dependency');
    const response = await fetch(new URL(entry, base), {
      headers: { 'If-None-Match': '"previous-generation"' },
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-cache');
    const chunks = [...(await response.text()).matchAll(/"([^"]*\/chunk-[\w-]+\.js\?v=[^"]+)"/g)];
    assert.ok(chunks.length > 0);
    for (const [, chunk] of chunks) {
      const result = await fetch(new URL(chunk, base), { method: 'HEAD' });
      assert.equal(result.status, 200, chunk);
    }
    const unchanged = await fetch(new URL(entry, base), {
      headers: { 'If-None-Match': response.headers.get('etag') },
    });
    assert.equal(unchanged.status, 304);
  } finally {
    await server.close();
  }
});
