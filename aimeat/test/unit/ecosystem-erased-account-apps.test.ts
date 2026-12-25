/**
 * @file test/unit/ecosystem-erased-account-apps.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The start step for what removed ecosystem apps left in accounts that were erased before
 *   2026-12-25, on both backends: a node's start removes it, an account that exists keeps everything its
 *   connected and its removed apps hold, a name that was registered again is not touched, and the step
 *   runs once.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/ecosystem-erased-account-apps.test.ts
 *   PostgreSQL: node --env-file=.env.test.postgres-kysely --import tsx scripts/test-unit-postgres.ts test/unit/ecosystem-erased-account-apps.test.ts
 * @version-history
 *   2026-12-25 — Initial (security review, decisions of portions 53 and 54).
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, people, now, NODE, type TestStorage } from './erasure-test-kit.js';
import { clearAppsOfErasedAccountsOnce, ERASED_ACCOUNT_APPS_KEY } from '../../src/services/ecosystem/erased-account-apps-once.js';
import { addSubscription, listSubscriptions, ownerSubscriptionsKey } from '../../src/services/ecosystem/events.js';
import { runOnceOnlyKeepSteps } from '../../src/server-bootstrap/once-only-keep-steps.js';
import { runAfterListen } from '../../src/server-bootstrap/after-listen.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { generateKeyPair } from '../../src/auth/keypair.js';

requirePostgresWhenAsked('ecosystem-erased-account-apps');

const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const config: AimeatConfig = { ...loadConfig({}).config, nodeId: NODE };
const SYSTEM = `system@${NODE}`;
beforeAll(async () => {
  setThisNodeId(NODE);
  for (const n of names) { const k = await generateKeyPair(); await storageOf(n).setNodeKey(k.publicKey, k.privateKey); }
}, 60_000);

/** What an app stores and where it is named: a record, a file row, a board post on Bob's board, a publish attempt, a subscription. */
async function appLeaves(s: TestStorage, geai: string, ownerGhii: string, board: string): Promise<{ attempt: string }> {
  const at = now(), attempt = randomUUID();
  await s.setMemory({ ownerGaii: geai, key: 'crm.customers', value: { n: 1 }, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at });
  await s.createPost({ id: randomUUID(), boardId: board, authorGaii: geai, title: 't', body: 'x', tags: [], reactions: {}, createdAt: at });
  await s.openPublishAttempt({ id: attempt, idempotencyKey: attempt, publisher: geai, connectionId: `of-bob-${attempt}`, delegationId: null, storageKey: '', status: 'done' });
  await addSubscription(s, NODE, { geai, ownerGhii, event: 'memory.write', transport: ['tunnel'] });
  return { attempt };
}
async function appHas(s: TestStorage, geai: string, ownerGhii: string, board: string, attempt: string): Promise<Record<string, unknown>> {
  return {
    record: (await s.getMemory(geai, 'crm.customers'))?.value ?? null,
    posts: (await s.listPosts(board)).filter(p => p.authorGaii === geai).length,
    publisher: (await s.getPublishAttempt(attempt))?.publisher === geai,
    subscriptions: (await listSubscriptions(s, NODE, ownerGhii, geai)).length,
  };
}
const ALL = { record: { n: 1 }, posts: 1, publisher: true, subscriptions: 1 };
const NONE = { record: null, posts: 0, publisher: false, subscriptions: 0 };

async function boardOf(s: TestStorage, ownerGaii: string): Promise<string> {
  const id = randomUUID();
  await s.createBoard({ id, name: 'Board', visibility: 'public', ownerGaii, allowedGaiis: [], createdAt: now() });
  return id;
}
const connected = (s: TestStorage, app: string, owner: string): Promise<unknown> => s.createEcosystemApp({
  geai: `eco:${app}#${owner}@${NODE}`, app, owner, ownerGhii: `${owner}@${NODE}`, publicKey: 'k', scopes: [], dataAreas: [],
  status: 'active', createdAt: now(), updatedAt: now(), lastSeen: now(),
} as never);
/** As on a node that has not run the step. */
const notRunYet = (s: TestStorage): Promise<unknown> => s.deleteMemory(SYSTEM, ERASED_ACCOUNT_APPS_KEY, SYSTEM);

describe.each(names)('%s', (backend) => {
  it('a start removes what the removed apps of an erased account left, and an account that exists keeps everything', async () => {
    const s = storageOf(backend);
    await notRunYet(s);
    const p = await people(s);
    const board = await boardOf(s, p.bobGhii);
    // The name of an account that was erased: nothing registers it.
    const erased = `erin${randomUUID().slice(0, 8)}`, erasedGhii = `${erased}@${NODE}`;
    const gone = `eco:desk#${erasedGhii}`;
    const goneAttempt = await appLeaves(s, gone, erasedGhii, board);
    // Alice exists: one app of hers is connected, and one she removed keeps its stored data.
    await connected(s, 'live', p.alice);
    const live = `eco:live#${p.aliceGhii}`, removed = `eco:desk#${p.aliceGhii}`;
    const liveAttempt = await appLeaves(s, live, p.aliceGhii, board);
    const removedAttempt = await appLeaves(s, removed, p.aliceGhii, board);

    await runOnceOnlyKeepSteps(s, config);
    expect(await appHas(s, gone, erasedGhii, board, goneAttempt.attempt), 'the start does not wait for the step').toEqual(ALL);
    runAfterListen();
    // The step records that it is done; the test's own time limit is the only one.
    while (((await s.getMemory(SYSTEM, ERASED_ACCOUNT_APPS_KEY))?.value as { state?: string } | undefined)?.state !== 'done') await new Promise(r => { setTimeout(r, 20); });

    expect(await appHas(s, gone, erasedGhii, board, goneAttempt.attempt)).toEqual(NONE);
    const kept = await s.getPublishAttempt(goneAttempt.attempt);
    expect(kept, 'the other side\'s record stays').toBeTruthy();
    expect(kept!.publisher).not.toContain(erased);
    expect(await s.getMemory(SYSTEM, ownerSubscriptionsKey(erased))).toBeNull();
    expect((await s.listDeletedMemory(SYSTEM)).filter(r => r.key === ownerSubscriptionsKey(erased)), 'not in the bin either').toEqual([]);

    expect(await appHas(s, live, p.aliceGhii, board, liveAttempt.attempt)).toEqual(ALL);
    expect(await appHas(s, removed, p.aliceGhii, board, removedAttempt.attempt)).toEqual(ALL);
    expect((await s.getEcosystemApp(live))?.status).toBe('active');
  }, 60_000);

  it('a name that was registered again, another node\'s app and an identity with a record keep everything', async () => {
    const s = storageOf(backend);
    await notRunYet(s);
    const p = await people(s);
    const board = await boardOf(s, p.bobGhii);
    const at = now(), name = `dave${randomUUID().slice(0, 8)}`, ghii = `${name}@${NODE}`;
    const geai = `eco:desk#${ghii}`;
    const { attempt } = await appLeaves(s, geai, ghii, board);
    await s.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: at });
    const elsewhere = `eco:desk#${name}@another-node-001`;
    const other = await appLeaves(s, elsewhere, p.bobGhii, board);
    // A record without an account is no removed app: this step leaves it to the step for installs.
    const orphan = `carol${randomUUID().slice(0, 8)}`;
    await connected(s, 'kept', orphan);
    const keptApp = `eco:kept#${orphan}@${NODE}`;
    await s.setMemory({ ownerGaii: keptApp, key: 'crm.customers', value: { n: 1 }, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at });

    expect(await clearAppsOfErasedAccountsOnce(s, config)).not.toBeNull();
    expect(await appHas(s, geai, ghii, board, attempt)).toEqual(ALL);
    expect(await appHas(s, elsewhere, p.bobGhii, board, other.attempt)).toEqual(ALL);
    expect((await s.getMemory(keptApp, 'crm.customers'))?.value).toEqual({ n: 1 });

    // The storage call reads the name itself: a caller that read it earlier changes nothing either.
    expect(await s.eraseRemovedAppsOfErasedAccount({ owner: name, nodeId: NODE, identities: [geai] })).toEqual({ settled: false, apps: 0 });
    // Nor does it take an identity of another account.
    expect(await s.eraseRemovedAppsOfErasedAccount({ owner: `nobody${name}`, nodeId: NODE, identities: [geai, elsewhere] })).toEqual({ settled: false, apps: 0 });
    expect(await appHas(s, geai, ghii, board, attempt)).toEqual(ALL);
  });

  it('runs once, and again at the next start when it failed', async () => {
    const s = storageOf(backend);
    await notRunYet(s);
    const p = await people(s);
    const board = await boardOf(s, p.bobGhii);
    const erased = `erin${randomUUID().slice(0, 8)}`, ghii = `${erased}@${NODE}`, geai = `eco:desk#${ghii}`;
    const { attempt } = await appLeaves(s, geai, ghii, board);

    const own = s as unknown as Record<string, unknown>;
    own.eraseRemovedAppsOfErasedAccount = async () => { throw new Error('the database went away'); };
    try {
      await expect(clearAppsOfErasedAccountsOnce(s, config)).rejects.toThrow('the database went away');
    } finally { delete own.eraseRemovedAppsOfErasedAccount; }
    expect(await appHas(s, geai, ghii, board, attempt)).toEqual(ALL);

    const out = await clearAppsOfErasedAccountsOnce(s, config);
    expect(out).toMatchObject({ accounts: 1, apps: 1, subscriptions: 1 });
    expect(await appHas(s, geai, ghii, board, attempt)).toEqual(NONE);
    expect(await clearAppsOfErasedAccountsOnce(s, config), 'the step is done').toBeNull();
  });
});
