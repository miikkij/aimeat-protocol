/**
 * @file test/unit/app-scope-allowance-remove-race.test.ts
 * @description removeScopeAllowanceFor against real SQLite, with a grant holder who narrows their own
 *   grant while the owner removes a kept word: the word leaves the grant and the holder's narrowing
 *   stays (security review portion 25, F-ebd7207191). The race is driven by a storage wrapper that runs
 *   the holder's write right after the removal read the grants.
 * @usage pnpm exec vitest run test/unit/app-scope-allowance-remove-race.test.ts
 * @version-history
 *   2026-12-17 — Initial. Red on the old code: storage:write, which the holder had removed, was back on
 *     the grant.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { AimeatConfig } from '../../src/config.js';
import { removeScopeAllowanceFor } from '../../src/services/app/scope-allowance.js';
import { writeAppScopeAllowance, APP_SCOPE_ALLOWANCE_SPEC } from '../../src/services/app-record/scope-allowance-store.js';

const stores: SqliteStorage[] = [];
afterEach(() => { for (const s of stores.splice(0)) s.close(); });
const N = 'node-test';
const ALICE = `alice@${N}`;
const FILE = 'guest.html';
const config = { nodeId: N, baseUrl: 'http://localhost:40319' } as unknown as AimeatConfig;
const caller = { sub: ALICE, owner: 'alice', roles: ['owner'], scopes: [] as string[] };
const WIDE = ['memory:read', 'memory:write', 'storage:read', 'storage:write', 'ext:invoke'];

async function setup() {
  const storage = new SqliteStorage(':memory:'); stores.push(storage);
  const at = new Date().toISOString();
  await storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk', roles: ['owner'], createdAt: at } as never);
  await storage.createApp({
    ownerGaii: ALICE, ownerName: 'alice', filename: FILE, versionNumber: 1, manifest: { name: 'Guest', description: 'd' } as never,
    mimeType: 'text/html', size: 4, data: Buffer.from('page'), createdAt: at,
  });
  await writeAppScopeAllowance(storage, { spec: APP_SCOPE_ALLOWANCE_SPEC, appId: `alice/${FILE}`, words: ['ext:invoke'], removed: [], evidence: [], at });
  await storage.createAppGrant({
    grantId: 'g-carol', app: `alice/${FILE}`, appName: FILE, appOrigin: 'https://x.node.test', owner: 'carol', gaii: `carol@${N}`,
    scopes: WIDE, refreshTokenHash: null, createdAt: at, lastUsedAt: null, revoked: false,
  } as never);
  return storage;
}

describe('removing a kept word while a holder narrows their grant (F-ebd7207191)', () => {
  it('keeps the holder\'s narrowing', async () => {
    const storage = await setup();
    const real = storage.listAppGrants.bind(storage);
    let done = false;
    storage.listAppGrants = (async (...args: Parameters<typeof real>) => {
      const rows = await real(...args);
      // carol takes storage:write off her own grant after the removal read the grants.
      if (!done) { done = true; await storage.updateAppGrant('g-carol', { scopes: WIDE.filter(s => s !== 'storage:write') }); }
      return rows;
    }) as typeof storage.listAppGrants;
    const out = await removeScopeAllowanceFor(storage, config, caller, { owner: 'me', filename: FILE }, ['ext:invoke']);
    expect(out.ok).toBe(true);
    expect((await storage.getAppGrant('g-carol'))!.scopes).toEqual(['memory:read', 'memory:write', 'storage:read']);
  });

  it('use kept: without a race the word leaves the grant and nothing else does', async () => {
    const storage = await setup();
    const out = await removeScopeAllowanceFor(storage, config, caller, { owner: 'me', filename: FILE }, ['ext:invoke']);
    expect(out.ok && out.data.grants_changed).toBe(1);
    expect((await storage.getAppGrant('g-carol'))!.scopes).toEqual(['memory:read', 'memory:write', 'storage:read', 'storage:write']);
  });
});
