/**
 * @file test/unit/static-file-raw-address.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A static file asked for with an address that is no URL is answered like any other
 *   file (server-bootstrap/static-files.ts). The cache header is chosen in a callback outside
 *   Express's error handling, so an exception there would end the process and not the request. The
 *   request is written to the socket as it is, because every HTTP client corrects such an address.
 * @usage cd aimeat && pnpm exec vitest run test/unit/static-file-raw-address.test.ts
 * @version-history
 *   2026-12-26 — Initial.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { connect, type AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import { readFileSync } from 'node:fs';
import { loadConfig } from '../../src/config.js';
import { setupStaticFiles } from '../../src/server-bootstrap/static-files.js';
import { assetTag } from '../../src/utils/asset-version.js';

let server: Server;

beforeAll(async () => {
  const app = express();
  setupStaticFiles(app, loadConfig().config);
  await new Promise<void>(done => { server = app.listen(0, '127.0.0.1', () => done()); });
});
afterAll(() => new Promise<void>(done => { server.close(() => done()); }));

/** The answer's head for a request target sent exactly as written. */
function ask(target: string): Promise<string> {
  return new Promise((resolve, reject) => {
    let answer = '';
    const socket = connect((server.address() as AddressInfo).port, '127.0.0.1', () => {
      socket.write(`GET ${target} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n`);
    });
    socket.setTimeout(4000, () => { socket.destroy(); reject(new Error('no answer')); });
    socket.on('data', part => { answer += part.toString('latin1'); });
    socket.on('error', reject);
    socket.on('close', () => resolve(answer.split('\r\n\r\n')[0]!.toLowerCase()));
  });
}

describe('a static file under an address that is no URL', () => {
  it('is answered, without the long cache', async () => {
    const head = await ask('//[/%2e%2e/js/api.js?v=x');
    expect(head).toMatch(/^http\/1\.1 (200|4\d\d) /);
    expect(head).not.toContain('immutable');
  });

  it('keeps no long cache for a second spelling of a file address', async () => {
    const tag = assetTag(readFileSync(new URL('../../public/js/api.js', import.meta.url)));
    expect(await ask(`/js//api.js?v=${tag}`)).toContain('cache-control: no-cache');
  });

  it('leaves the ordinary addresses as they are', async () => {
    const tag = assetTag(readFileSync(new URL('../../public/js/api.js', import.meta.url)));
    expect(await ask('/js/api.js')).toContain('cache-control: no-cache');
    expect(await ask(`/js/api.js?v=${tag}`)).toContain('cache-control: public, max-age=31536000, immutable');
  });
});
