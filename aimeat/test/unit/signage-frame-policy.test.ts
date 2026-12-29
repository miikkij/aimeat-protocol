/**
 * @file test/unit/signage-frame-policy.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The policy of the node's own pages lets them frame the signage screen the operator named
 *   (site.signage_url), its exact origin and nothing more (server-bootstrap/static-files.ts). That the
 *   screen is then seen on the front page is test/browser/pages.spec.ts.
 * @usage cd aimeat && pnpm exec vitest run test/unit/signage-frame-policy.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { loadConfig } from '../../src/config.js';
import { setupStaticFiles } from '../../src/server-bootstrap/static-files.js';

const { config } = loadConfig();
let server: Server;

beforeAll(async () => {
  const app = express();
  setupStaticFiles(app, config);
  await new Promise<void>(done => { server = app.listen(0, '127.0.0.1', () => done()); });
});
afterAll(() => new Promise<void>(done => { server.close(() => done()); }));

/** The page's policy while the operator's setting is `signage`: the frame sources, and the names of the directives. */
async function policyWith(signage: string): Promise<{ frames: string[]; directives: string[] }> {
  config.siteLinks.signage = signage;
  const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/spa.html`);
  const parts = (res.headers.get('content-security-policy') ?? '').split(';').map(d => d.trim().split(/\s+/));
  return { frames: parts.find(d => d[0] === 'frame-src')?.slice(1) ?? [], directives: parts.map(d => d[0]!) };
}

describe('the frame policy of the node\'s pages', () => {
  it('names the origin of the signage screen while it is set, and nothing when it is empty', async () => {
    const none = await policyWith('');
    expect(none.frames).toContain("'self'");
    const set = await policyWith('https://signage.example.test/screen?id=1');
    expect(set.frames).toEqual([...none.frames, 'https://signage.example.test']);
    expect((await policyWith('')).frames).toEqual(none.frames);
  });

  it('takes no address that is not a plain web origin', async () => {
    const none = await policyWith('');
    for (const address of ['not an address', 'javascript:alert(1)', 'data:text/html,x', 'https://*.example.test/', 'https://a.test;script-src/', 'https://a.test,b/']) {
      expect(await policyWith(address), address).toEqual(none);
    }
  });
});
