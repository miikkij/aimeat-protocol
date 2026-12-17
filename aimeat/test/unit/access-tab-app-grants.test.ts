/**
 * @file test/unit/access-tab-app-grants.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The Access page's list of app grants (services/db/access-tab-db-service.ts, also behind
 *   aimeat_access_list) and GET /v1/app-grants (services/app/grant-list.ts) answer the same list. The
 *   page listed a grant given to an app of an EARLIER holder of the author's name as live, while the
 *   grant list and the node treat it as absent (security review portion 24, coherence C5).
 * @usage cd aimeat && pnpm exec vitest run test/unit/access-tab-app-grants.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-17 — Initial (security review portion 24, coherence C5).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { AimeatConfig } from '../../src/config.js';
import { AccessTabService } from '../../src/services/db/access-tab-db-service.js';
import { listActiveAppGrants } from '../../src/services/app/grant-list.js';

const N = 'access-tab-test';
const config = { nodeId: N, baseUrl: 'http://localhost:40050', maxAgentScopes: ['*'], accessTtlSeconds: 3600 } as unknown as AimeatConfig;
let storage: SqliteStorage;

const day = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();

async function owner(name: string, createdAt: string): Promise<void> {
  await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt });
  await storage.createGHII({ ghii: `${name}@${N}`, username: name, nodeId: N, ownerName: name, displayName: name,
    verificationLevel: 0, totpEnabled: false, createdAt, updatedAt: createdAt });
}

async function grant(app: string, createdAt: string): Promise<void> {
  await storage.createAppGrant({
    grantId: `g-${app}`, app, appName: app.split('/')[1], appOrigin: 'https://x.node.test', owner: 'carol', gaii: `carol@${N}`,
    scopes: ['memory:read'], refreshTokenHash: null, createdAt, lastUsedAt: null, revoked: false,
  } as never);
}

beforeEach(async () => { storage = new SqliteStorage(':memory:'); await owner('carol', day(30)); });
afterEach(() => { storage.close(); });

describe('the Access page lists the app grants GET /v1/app-grants lists', () => {
  it('leaves out a grant given to an app of an earlier holder of the author\'s name (C5)', async () => {
    // carol granted alice/notes.html ten days ago; the alice who holds the name now registered yesterday.
    await grant('alice/notes.html', day(10));
    await owner('alice', day(1));
    expect((await listActiveAppGrants(storage, 'carol')).total).toBe(0);
    const page = await new AccessTabService(storage, config).overview('carol', `carol@${N}`);
    expect(page.appGrants.total).toBe(0);
    expect(page.appGrants.grants).toEqual([]);
  });

  it('lists a grant to the app of the author who holds the name, as the grant list does (use kept)', async () => {
    await owner('dave', day(20));
    await grant('dave/notes.html', day(10));
    const listed = await listActiveAppGrants(storage, 'carol');
    const page = await new AccessTabService(storage, config).overview('carol', `carol@${N}`);
    expect(listed.total).toBe(1);
    expect(page.appGrants.total).toBe(1);
    expect(page.appGrants.grants.map(g => g.grant_id)).toEqual(listed.grants.map(g => g.grant_id));
    expect(page.appGrants.grants[0]).toMatchObject({ app: 'dave/notes.html', scopes: ['memory:read'], can_spend: false });
  });
});
