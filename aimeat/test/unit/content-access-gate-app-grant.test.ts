/**
 * @file test/unit/content-access-gate-app-grant.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The apex app read with an opening grant on a signed-in-only node
 *   (middleware/content-access-gate.ts grantedAppRead). Without app origins, POST .../open answers
 *   /v1/apps/:owner/:filename?mode=inline&access=<grant>, and a browser tab with no session goes
 *   there. The gate passes it to the route only when the grant verifies for that app; every other
 *   request to the same address keeps the redirect to the open page or the 401.
 * @usage cd aimeat && pnpm exec vitest run test/unit/content-access-gate-app-grant.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-11 — Initial: the open page looped on a node without app origins.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import type { Request, Response } from 'express';
import { initNodeKeys } from '../../src/auth/jwt.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { generateAppAccessToken, generatePageAccessToken } from '../../src/services/app/access-token.js';
import { contentAccessGate } from '../../src/middleware/content-access-gate.js';
import type { AimeatConfig } from '../../src/config.js';

const NODE = 'aimeat-local-001-dev';
const FILE = 'gated-demo.html';
const BROWSER = 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8';
const gate = contentAccessGate({ contentAccess: 'signed-in', nodeId: NODE } as unknown as AimeatConfig);

/** What the gate did: passed the request on, redirected it, or answered it with a status. */
type Outcome = { next: true } | { redirect: string; cacheControl?: string } | { status: number; code?: string };

async function run(path: string, query: Record<string, unknown>, opts: { method?: string; accept?: string } = {}): Promise<Outcome> {
  const headers: Record<string, string> = { accept: opts.accept ?? BROWSER };
  const req = { method: opts.method ?? 'GET', path, query, headers, originalUrl: path } as unknown as Request;
  const set: Record<string, string> = {};
  let outcome: Outcome | null = null;
  let status = 200;
  const res = {
    setHeader: (k: string, v: string) => { set[k.toLowerCase()] = v; },
    redirect: (_code: number, url: string) => { outcome = { redirect: url, cacheControl: set['cache-control'] }; },
    status: (s: number) => { status = s; return res; },
    json: (body: { error?: { code?: string } }) => { outcome = { status, code: body?.error?.code }; },
  } as unknown as Response;
  await gate(req, res, () => { outcome = { next: true }; });
  if (!outcome) throw new Error('the gate neither answered nor passed the request on');
  return outcome;
}

const appPath = `/v1/apps/alice/${FILE}`;
const openPage = `/v1/app-open?app=${encodeURIComponent(`alice/${FILE}`)}`;

beforeAll(async () => {
  const kp = await generateKeyPair();
  await initNodeKeys(kp.publicKey, kp.privateKey);
});

describe('the apex app read with an opening grant, on a signed-in-only node', () => {
  it('passes a browser carrying a grant for this app to the route, inline and in the isolated frame', async () => {
    const grant = await generateAppAccessToken({ sub: `alice@${NODE}`, filename: FILE });
    expect(await run(appPath, { mode: 'inline', access: grant })).toEqual({ next: true });
    expect(await run(appPath, { mode: 'frame', access: grant })).toEqual({ next: true });
    expect(await run(appPath, { mode: 'inline', access: grant }, { method: 'HEAD' })).toEqual({ next: true });
  });

  it('passes an API caller carrying the grant too: the route decides what it gets', async () => {
    const grant = await generateAppAccessToken({ sub: 'alice', filename: FILE });
    expect(await run(appPath, { mode: 'inline', access: grant }, { accept: 'application/json' })).toEqual({ next: true });
  });

  it('keeps the redirect to the open page for a browser without a grant', async () => {
    expect(await run(appPath, { mode: 'inline' })).toEqual({ redirect: openPage, cacheControl: 'no-store' });
    expect(await run(appPath, { mode: 'inline', access: '' })).toEqual({ redirect: openPage, cacheControl: 'no-store' });
  });

  it('keeps the redirect for a grant that does not verify for this app: forged, expired, another app, another owner, another kind', async () => {
    const expired = await generateAppAccessToken({ sub: 'alice', filename: FILE }, -30);
    const otherApp = await generateAppAccessToken({ sub: 'alice', filename: 'other-app.html' });
    const otherOwner = await generateAppAccessToken({ sub: 'bob', filename: FILE });
    const pageGrant = await generatePageAccessToken({ kind: 'portfolio', owner: 'alice' });
    const valid = await generateAppAccessToken({ sub: 'alice', filename: FILE });
    for (const access of ['forged', expired, otherApp, otherOwner, pageGrant, [valid, valid]]) {
      expect(await run(appPath, { mode: 'inline', access })).toEqual({ redirect: openPage, cacheControl: 'no-store' });
    }
  });

  it('keeps the 401 for an API caller with a forged grant, and for the app\'s sub-routes and writes with a valid one', async () => {
    const valid = await generateAppAccessToken({ sub: 'alice', filename: FILE });
    expect(await run(appPath, { mode: 'inline', access: 'forged' }, { accept: 'application/json' })).toEqual({ status: 401, code: 'SIGN_IN_REQUIRED' });
    expect(await run(`${appPath}/versions`, { access: valid })).toEqual({ status: 401, code: 'SIGN_IN_REQUIRED' });
    expect(await run(appPath, { access: valid }, { method: 'POST' })).toEqual({ status: 401, code: 'SIGN_IN_REQUIRED' });
  });
});
