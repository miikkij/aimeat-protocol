/**
 * @file test/unit/site-anonymous-reads.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A view reads with the shared anonymous identity only where the node gives it its read
 *   scopes. Outside anonymous mode POST /v1/auth/anonymous still mints a token, but it holds no scope,
 *   and the app catalogue's extensions read answered 403 on every visit to a production node. The
 *   server says the mode in window.__SITE (routes/portal-spa.ts) and the browser asks site.js
 *   anonymousReads() before it asks for the token (views/appcat/dialogs/app-io.js).
 * @version-history
 *   v1.0.1 — 2026-12-16 — Types follow the current code (check:test-types back to its baseline).
 *   v1.0.0 — 2026-11-28 — Initial.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(__dirname, '..', '..');
const read = (p: string) => readFileSync(join(root, p), 'utf-8');

async function anonymousReadsWith(site: unknown): Promise<boolean> {
  (globalThis as any).window = { __SITE: site };
  // @ts-expect-error a browser module under public/ with no declaration file
  const mod = await import('../../public/js/site.js');
  return mod.anonymousReads();
}

afterEach(() => { delete (globalThis as any).window; });

describe('anonymous reads in the browser', () => {
  it('are on only where the node says anonymous mode', async () => {
    expect(await anonymousReadsWith({ anonymous: true })).toBe(true);
    expect(await anonymousReadsWith({})).toBe(false);
    expect(await anonymousReadsWith(undefined)).toBe(false);
  });

  it('are off on a signed-in-only node, whatever the mode', async () => {
    expect(await anonymousReadsWith({ anonymous: true, contentAccess: 'signed-in' })).toBe(false);
  });

  it('the server writes the mode into window.__SITE from config.anonymousMode', () => {
    const spa = read('src/routes/portal-spa.ts');
    expect(spa).toMatch(/window\.__SITE=\$\{JSON\.stringify\(\{[^\n]*config\.anonymousMode \? \{ anonymous: true \} : \{\}/);
  });

  it('the catalogue asks for the anonymous token only through anonymousReads, and a signed-in person reads with their own session', () => {
    const io = read('public/views/appcat/dialogs/app-io.js');
    expect(io).toMatch(/if \(!anonymousReads\(\)\) return null;/);
    const tools = read('public/views/appcat/tools.js');
    expect(tools).toMatch(/getSession\(\)\?\.jwt \|\| null/);
  });
});
