/**
 * @file test/unit/unfurl-kept-size.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What one link preview keeps of the page it read (routes/unfurl.ts, security review
 *   portion 64, F-d6abdf5d1a): the texts have a length, the page's own text is not kept alive by them,
 *   and an address has a limit. An ordinary page's preview is as before.
 * @usage cd aimeat && pnpm exec vitest run test/unit/unfurl-kept-size.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 64).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import { once } from 'node:events';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { parseMeta, unfurlRouter } from '../../src/routes/unfurl.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';

const PAGE = 'https://example.com/page';
const meta = (p: string, content: string) => `<meta property="${p}" content="${content}">`;

let http: Server;
let base: string;
beforeAll(async () => {
  const config = { ...loadConfig({}).config, nodeId: 'aimeat-test-unfurl' } as AimeatConfig;
  const app = express();
  app.use((req, _res, next) => {
    req.auth = { sub: 'alice', owner: 'alice', node: config.nodeId, roles: ['owner'], scopes: ['*'] } as unknown as NonNullable<typeof req.auth>;
    next();
  });
  app.use(unfurlRouter(config));
  http = app.listen(0, '127.0.0.1');
  await once(http, 'listening');
  base = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
});
afterAll(async () => { http.closeAllConnections(); await new Promise(resolve => http.close(resolve)); });

describe('the texts of a preview', () => {
  it('are cut to a length', () => {
    const long = 'word '.repeat(30_000);
    const p = parseMeta(meta('og:title', long) + meta('og:site_name', 'x'.repeat(20_000)) + meta('og:image', `/${'i'.repeat(20_000)}.png`), PAGE, PAGE);
    expect(p.title!.length).toBeLessThan(600);
    expect(p.title!.startsWith('word word')).toBe(true);
    expect(p.siteName!.length).toBeLessThan(400);
    // A cut address opens nothing, so the preview has no picture.
    expect(p.image).toBeNull();
    expect(parseMeta(meta('og:description', long), PAGE, PAGE).description!.length).toBeLessThan(2100);
    expect(parseMeta(`<title>${long}</title>`, PAGE, PAGE).title!.length).toBeLessThan(600);
  });

  it('of an ordinary page are as they were', () => {
    const description = 'A long and ordinary description of a page. '.repeat(10).trim();
    const html = `<title>Fallback</title>${meta('og:title', 'Hello &amp; Welcome')}${meta('og:description', description)}${meta('og:image', '/a.png?x=1&amp;y=2')}${meta('og:site_name', 'Example')}`;
    expect(parseMeta(html, PAGE, PAGE)).toEqual({ url: PAGE, resolvedUrl: PAGE, title: 'Hello & Welcome', description, image: 'https://example.com/a.png?x=1&y=2', siteName: 'Example' });
    expect(parseMeta('<p>nothing</p>', PAGE, PAGE)).toEqual({ url: PAGE, resolvedUrl: PAGE, title: null, description: null, image: null, siteName: 'example.com' });
  });

  it('do not hold the page they came from in memory', () => {
    setFlagsFromString('--expose_gc');
    const gc = runInNewContext('gc') as () => void;
    const kept: unknown[] = [];
    gc();
    const before = process.memoryUsage().heapUsed;
    for (let i = 0; i < 200; i++) {
      // A page as the route reads it: one decoded string of its own.
      const page = Buffer.from(`${meta('og:title', `An ordinary title of page ${i}`)}${meta('og:description', `An ordinary description of page ${i}`)}${'x'.repeat(500_000)}`).toString('utf8');
      kept.push(parseMeta(page, `${PAGE}/${i}`, `${PAGE}/${i}`));
    }
    gc();
    expect((process.memoryUsage().heapUsed - before) / 1e6).toBeLessThan(20);
    expect(kept).toHaveLength(200);
  });
});

describe('the address asked for', () => {
  const ask = async (url: string) => {
    const res = await fetch(`${base}/v1/unfurl?url=${encodeURIComponent(url)}`);
    return { status: res.status, body: await res.json() as { error?: { code: string; message: string } } };
  };
  it('has a limit, which the refusal says', async () => {
    const r = await ask(`https://169.254.169.254/${'x'.repeat(5000)}`);
    expect([r.status, r.body.error?.code]).toEqual([400, 'INVALID_URL']);
    expect(r.body.error?.message).toMatch(/4096/);
  });
  it('may be as long as a signed or a tracked link is', async () => {
    // The address itself is one the node never fetches, so the answer is the fetch guard's.
    const r = await ask(`https://169.254.169.254/${'x'.repeat(3500)}`);
    expect([r.status, r.body.error?.code]).toEqual([422, 'UNFURL_FAILED']);
  });
});
