/**
 * The page fetcher's behaviour against a real HTTP server.
 *
 * The server is on loopback, which the fetcher refuses by default — so this file
 * mocks the config to allow private hosts, exactly as local development does.
 * The refusals themselves are tested with the real default in `preview.test.ts`.
 */

import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { gzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type * as EnvModule from '../../src/config/env.js';

vi.mock('../../src/config/env.js', async (importOriginal) => {
  const actual = await importOriginal<typeof EnvModule>();
  return { ...actual, env: { ...actual.env, SSRF_ALLOW_PRIVATE_HOSTS: true } };
});

const { fetchHtml } = await import('../../src/utils/safeFetch.js');

let server: Server;
let origin: string;

beforeAll(async () => {
  server = createServer((req, res) => {
    switch (req.url) {
      case '/page':
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end('<html><head><title>Hello</title></head><body>x</body></html>');
        return;
      case '/gzip':
        res.writeHead(200, { 'content-type': 'text/html', 'content-encoding': 'gzip' });
        res.end(gzipSync('<head><title>Compressed</title></head>'));
        return;
      case '/latin1':
        res.writeHead(200, { 'content-type': 'text/html; charset=iso-8859-1' });
        res.end(Buffer.from('<head><title>Café</title></head>', 'latin1'));
        return;
      case '/json':
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('{"title":"nope"}');
        return;
      case '/missing':
        res.writeHead(404, { 'content-type': 'text/html' });
        res.end('<title>Not found</title>');
        return;
      case '/redirect':
        res.writeHead(302, { location: '/page' });
        res.end();
        return;
      case '/loop':
        res.writeHead(302, { location: '/loop' });
        res.end();
        return;
      case '/huge':
        // A head that never closes, far larger than the cap.
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end(`<head><title>Big</title>${'x'.repeat(2_000_000)}`);
        return;
      case '/slow':
        res.writeHead(200, { 'content-type': 'text/html' });
        res.write('<head>');
        // Never finishes.
        return;
      default:
        res.writeHead(500);
        res.end();
    }
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
});

afterAll(() => {
  server.closeAllConnections();
  server.close();
});

describe('fetchHtml', () => {
  it('returns the page HTML', async () => {
    const page = await fetchHtml(`${origin}/page`);
    expect(page?.html).toContain('<title>Hello</title>');
  });

  it('follows redirects and reports the final URL', async () => {
    const page = await fetchHtml(`${origin}/redirect`);
    expect(page?.url).toBe(`${origin}/page`);
  });

  it('gives up after too many redirects', async () => {
    expect(await fetchHtml(`${origin}/loop`)).toBeNull();
  });

  it('decompresses gzip', async () => {
    expect((await fetchHtml(`${origin}/gzip`))?.html).toContain('Compressed');
  });

  it('honours the declared charset', async () => {
    expect((await fetchHtml(`${origin}/latin1`))?.html).toContain('Café');
  });

  it('ignores non-HTML responses and error statuses', async () => {
    expect(await fetchHtml(`${origin}/json`)).toBeNull();
    expect(await fetchHtml(`${origin}/missing`)).toBeNull();
  });

  it('stops reading at the byte cap', async () => {
    const page = await fetchHtml(`${origin}/huge`, { maxBytes: 4096 });
    expect(page?.html.length).toBeLessThanOrEqual(4096);
    expect(page?.html).toContain('<title>Big</title>');
  });

  it('enforces the total time budget', async () => {
    await expect(fetchHtml(`${origin}/slow`, { timeoutMs: 300 })).rejects.toThrow();
  });
});
