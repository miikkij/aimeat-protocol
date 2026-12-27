/**
 * @file test/unit/company-address-erased.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The address of a company whose owner's account was erased (utils/company-served.ts):
 *   the row stays for the bookkeeping, and every path that answers for the address says "not found", also
 *   when the next holder of the account name publishes an app under the same file name. The address of an
 *   active company works as before: a redirect, an app and the sign-in target. The erasure is the real one
 *   (eraseOwner), and the page is asked over HTTP with a real Host header. SQLite always, PostgreSQL when
 *   DATABASE_URL is set.
 * @usage cd aimeat && pnpm exec vitest run test/unit/company-address-erased.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 79, lead 1).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { NODE, now, people, twoProviders, type People, type TestStorage } from './erasure-test-kit.js';
import { hostRequest } from '../helpers/host-request.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { subdomainMiddleware } from '../../src/middleware/subdomain.js';
import { subdomainServeRouter } from '../../src/routes/subdomains.js';
import { createCompany, setFrontPage } from '../../src/services/company/company-service.js';
import { resolveAppOriginTarget } from '../../src/services/app-address/origin-target.js';
import { companyAccessTarget } from '../../src/services/organism-join-requests/access-targets.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { isErasedPartyPseudonym } from '../../src/storage/erased-party.js';

requirePostgresWhenAsked('company-address-erased');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);

const APEX = 'node.company.test';
const config = {
  ...loadConfig().config, nodeId: NODE, baseUrl: `https://${APEX}`, appHost: `apps.${APEX}`, appOriginEnabled: true,
  coOriginEnabled: true, coHost: `co.${APEX}`, contentAccess: 'open',
} as AimeatConfig;
const SITE = 'https://alice.example/';

let server: http.Server;
let base = '';
let handler: express.Router;
beforeAll(async () => {
  const app = express();
  app.use((req, res, next) => handler(req, res, next));
  server = http.createServer(app);
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => { setThisNodeId(null); await new Promise(r => server.close(r)); });

const open = (slug: string) => hostRequest(base, '/', `${slug}.co.${APEX}`, { headers: { accept: 'text/html' } });
const signInAt = (s: TestStorage, slug: string) => resolveAppOriginTarget(config, s, `https://${slug}.co.${APEX}`);

async function publish(s: TestStorage, owner: string, words: string): Promise<void> {
  const data = Buffer.from(`<!doctype html><html><head><title>t</title></head><body>${words}</body></html>`);
  await s.createApp({
    ownerGaii: `${owner}@${NODE}`, ownerName: owner, filename: 'shop.html', versionNumber: 1,
    manifest: { name: 'shop', description: 'd', version: '1.0.0', author: owner, category: 'tool', tags: [] } as never,
    mimeType: 'text/html', size: data.length, data, createdAt: now(),
  } as never);
}
/** A company of `owner` with this front page. Answers its slug and id. */
async function company(s: TestStorage, owner: string, front: { kind: 'app' | 'redirect'; target: string }): Promise<{ slug: string; id: string }> {
  const slug = `co-${randomUUID().slice(0, 8)}`;
  const c = await createCompany(s, `${owner}@${NODE}`, { name: 'Alice Oy', slug } as never);
  await setFrontPage(s, `${owner}@${NODE}`, c.id, front);
  return { slug, id: c.id };
}
/** The next person who registers the released name. */
async function registerAgain(s: TestStorage, p: People): Promise<void> {
  await s.createOwner({ name: p.alice, displayName: 'Next', publicKey: 'pk2', roles: ['owner'], createdAt: now() });
  await s.createGHII({ ghii: p.aliceGhii, username: p.alice, nodeId: NODE, ownerName: p.alice, displayName: 'Next', verificationLevel: 0, totpEnabled: false, createdAt: now(), updatedAt: now() });
}

describe.each(names)('the address of a company (%s)', which => {
  let s: TestStorage;
  let p: People;
  beforeEach(async () => {
    setThisNodeId(NODE);
    s = storageOf(which);
    p = await people(s);
    handler = express.Router();
    handler.use(subdomainMiddleware(config));
    handler.use(subdomainServeRouter(config, s));
    handler.use((_req: express.Request, res: express.Response) => { res.status(404).type('text').send('nothing'); });
  });

  it('usage: an active company\'s address redirects, serves its app and names the app to sign in to', async () => {
    await publish(s, p.alice, 'the shop');
    const site = await company(s, p.alice, { kind: 'redirect', target: SITE });
    const shop = await company(s, p.alice, { kind: 'app', target: `${p.alice}/shop` });
    const moved = await open(site.slug);
    expect([moved.status, moved.headers.location]).toEqual([301, SITE]);
    const page = await open(shop.slug);
    expect(page.status).toBe(200);
    expect(page.body).toContain('the shop');
    expect(await signInAt(s, shop.slug)).toMatchObject({ ok: true, target: `${p.alice}/shop.html`, owner: p.alice });
    expect(await companyAccessTarget(s, shop.id)).toMatchObject({ ownerName: p.alice });
  }, 60_000);

  it('after the erasure of its owner it is not found, also when the next holder of the name publishes the same app', async () => {
    await publish(s, p.alice, 'the shop');
    const site = await company(s, p.alice, { kind: 'redirect', target: SITE });
    const shop = await company(s, p.alice, { kind: 'app', target: `${p.alice}/shop` });
    const bobs = await company(s, p.bob, { kind: 'redirect', target: 'https://bob.example/' });
    await eraseOwner(s, NODE, p.alice, { nodeId: NODE } as AimeatConfig);
    await registerAgain(s, p);
    await publish(s, p.alice, 'the next holder');

    // The row stays as an erasure leaves it, active and under the pseudonym: the read decides, so a row
    // from an earlier erasure is covered by the same rule.
    for (const c of [site, shop]) {
      const row = (await s.getCompany(c.id))!;
      expect([row.status, isErasedPartyPseudonym(row.ownerGhii)]).toEqual(['active', true]);
    }
    const unknown = await open('co-nobody-has-this');
    expect(unknown.status).toBe(404);
    for (const c of [site, shop]) {
      const res = await open(c.slug);
      expect([c.slug === site.slug ? 'redirect' : 'app', res.status, res.headers.location]).toEqual([c.slug === site.slug ? 'redirect' : 'app', 404, undefined]);
      expect(res.body).not.toContain('the next holder');
      expect(await signInAt(s, c.slug)).toEqual({ ok: false, error: 'unknown_app' });
      expect(await companyAccessTarget(s, c.id)).toBeNull();
    }
    // Another account's company is untouched.
    expect((await open(bobs.slug)).status).toBe(301);
  }, 60_000);
});
