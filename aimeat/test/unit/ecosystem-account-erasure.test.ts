/**
 * @file test/unit/ecosystem-account-erasure.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What an account deletion leaves of the person's ecosystem apps and outside accounts, on
 *   both backends: what a removed app wrote on a board and where it is named as a creator, the record
 *   of which app a delegation was bound to, and an event subscription made while the deletion runs.
 * @usage cd aimeat && DATABASE_URL=postgresql://… pnpm exec vitest run test/unit/ecosystem-account-erasure.test.ts
 *   Without DATABASE_URL the file checks SQLite only.
 * @version-history
 *   2026-12-25 — Initial (security review portion 54, change-prover).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, people, now, NODE, type TestStorage } from './erasure-test-kit.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { bindDelegationApp } from '../../src/services/connections/delegation-binding.js';
import { addSubscription, eraseSubscriptionsOf, listSubscriptions, ownerSubscriptionsKey } from '../../src/services/ecosystem/events.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { generateKeyPair } from '../../src/auth/keypair.js';

requirePostgresWhenAsked('ecosystem-account-erasure');

const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const config: AimeatConfig = { ...loadConfig({}).config, nodeId: NODE };
const SYSTEM = `system@${NODE}`;
let second: TestStorage | null = null;
beforeAll(async () => {
  setThisNodeId(NODE);
  for (const n of names) { const k = await generateKeyPair(); await storageOf(n).setNodeKey(k.publicKey, k.privateKey); }
  if (process.env.DATABASE_URL) second = await createStorage({ provider: 'postgres-kysely', sqlitePath: ':memory:', dbUrl: process.env.DATABASE_URL }) as TestStorage;
}, 60_000);
afterAll(async () => { await second?.close(); });

const pause = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

describe.each(names)('%s', (backend) => {
  it('what a removed app wrote on a board goes with the account, as a connected app\'s does', async () => {
    const s = storageOf(backend);
    const p = await people(s);
    const live = `eco:live#${p.aliceGhii}`, gone = `eco:gone#${p.aliceGhii}`, bobs = `eco:gone#${p.bobGhii}`;
    await s.createEcosystemApp({
      geai: live, app: 'live', owner: p.alice, ownerGhii: p.aliceGhii, publicKey: 'k', scopes: [], dataAreas: [],
      status: 'active', createdAt: now(), updatedAt: now(), lastSeen: now(),
    } as never);
    const board = randomUUID();
    await s.createBoard({ id: board, name: 'Bob', visibility: 'public', ownerGaii: p.bobGhii, allowedGaiis: [], createdAt: now() });
    for (const author of [live, gone, bobs]) {
      await s.createPost({ id: randomUUID(), boardId: board, authorGaii: author, title: 't', body: 'x', tags: [], reactions: {}, createdAt: now() });
    }
    const out = await eraseOwner(s, NODE, p.alice, config);
    expect(out.nameReservedFor, 'no step failed').toBeUndefined();
    expect((await s.listPosts(board)).map(r => r.authorGaii)).toEqual([bobs]);
  });

  it('a record that names a removed app as its publisher keeps no name of the account', async () => {
    const s = storageOf(backend);
    const p = await people(s);
    const gone = `eco:gone#${p.aliceGhii}`, id = randomUUID();
    await s.openPublishAttempt({ id, idempotencyKey: id, publisher: gone, connectionId: `of-bob-${id}`, delegationId: null, storageKey: '', status: 'done' });
    await eraseOwner(s, NODE, p.alice, config);
    const kept = await s.getPublishAttempt(id);
    expect(kept, 'the other side\'s record stays').toBeTruthy();
    expect(kept!.publisher).not.toContain(p.alice);
  });

  it('the record of which app a channel was given to is gone, and not only in the bin', async () => {
    const s = storageOf(backend);
    const p = await people(s);
    const connection = randomUUID(), delegation = randomUUID(), at = now();
    await s.createConnection({
      id: connection, principal: p.aliceGhii, mode: 'shared', provider: 'fake', instance: null, accountLabel: 'a', externalId: connection,
      credential: 'iv:tag:ct', credentialShape: 'oauth2', scopes: [], expiresAt: null, status: 'active', lastOkAt: null, lastError: null,
      providerClientId: null, createdAt: at, updatedAt: at,
    });
    await s.upsertDelegation({ id: delegation, connectionId: connection, appId: `clip${delegation}.html`, action: 'publish-post', fixed: {}, perUserLimit: null, moderation: 'auto', enabled: true, createdAt: at, updatedAt: at });
    await bindDelegationApp(s, NODE, delegation, `${p.alice}/clip.html`, 'created');

    const out = await eraseOwner(s, NODE, p.alice, config);
    expect(out.nameReservedFor, 'no step failed').toBeUndefined();
    const key = `connections.delegation-app.${delegation}`;
    expect(await s.getMemory(SYSTEM, key)).toBeNull();
    expect((await s.listDeletedMemory(SYSTEM)).filter(r => r.key === key).map(r => JSON.stringify(r.value)), 'nothing of it stays readable').toEqual([]);
  });

  it('the run after the commit takes the subscriptions made up to its line, and keeps the next holder\'s', async () => {
    const s = storageOf(backend);
    const p = await people(s);
    const sub = (app: string) => addSubscription(s, NODE, { geai: `eco:${app}#${p.aliceGhii}`, ownerGhii: p.aliceGhii, event: '*', transport: ['tunnel'] });
    await sub('earlier');
    await pause(15);
    const line = now();
    await pause(15);
    await sub('later');
    expect(await eraseSubscriptionsOf(s, NODE, p.alice, line)).toBe(true);
    expect((await listSubscriptions(s, NODE, p.aliceGhii)).map(x => x.geai)).toEqual([`eco:later#${p.aliceGhii}`]);
    expect(await eraseSubscriptionsOf(s, NODE, p.alice, line), 'nothing of the earlier holder is left').toBe(false);
    expect(await eraseSubscriptionsOf(s, NODE, p.alice, new Date(Date.now() + 1000).toISOString())).toBe(true);
    const key = ownerSubscriptionsKey(p.alice);
    expect(await s.getMemory(SYSTEM, key)).toBeNull();
    expect((await s.listDeletedMemory(SYSTEM)).filter(r => r.key === key)).toEqual([]);
  });

  it.runIf(backend === 'postgres-kysely')('a subscription made while the deletion runs does not wait for the next holder of the name', async () => {
    const s = storageOf(backend);
    const p = await people(s);
    let after!: () => void;
    const stepDone = new Promise<void>(r => { after = r; });
    // The person's own request from another session, on another connection of the node's database.
    const late = stepDone.then(() => addSubscription(second!, NODE, { geai: `eco:desk#${p.aliceGhii}`, ownerGhii: p.aliceGhii, event: '*', transport: ['tunnel'] }));
    const real = s.listConsents.bind(s);
    (s as unknown as Record<string, unknown>).listConsents = async (...a: Parameters<typeof real>) => { after(); await late; return real(...a); };
    try {
      await eraseOwner(s, NODE, p.alice, config);
    } finally {
      delete (s as unknown as Record<string, unknown>).listConsents;
    }
    expect((await s.getMemory(SYSTEM, ownerSubscriptionsKey(p.alice)))?.value ?? null).toBeNull();
  });
});
