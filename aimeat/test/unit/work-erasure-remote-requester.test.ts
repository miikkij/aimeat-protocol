/**
 * @file test/unit/work-erasure-remote-requester.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Erasing a provider's account, or deleting the agent that provides the work, cancels its
 *   open work (security review portion 43, coherence C2). Work another server asked for is cancelled and
 *   returns no morsels here: that server holds what was kept for it, and a person here with the
 *   requester's name is somebody else. Work a person here asked for returns what was held, as before.
 *   Runs on SQLite in memory, and on PostgreSQL too when DATABASE_URL is set.
 * @usage cd aimeat && node --env-file=.env.test.postgres-kysely --import tsx node_modules/vitest/vitest.mjs run test/unit/work-erasure-remote-requester.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 43).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage, WorkRecord } from '../../src/storage/interface.js';
import { setThisNodeId } from '../../src/utils/gaii.js';

requirePostgresWhenAsked('work-erasure-remote-requester');

type TestStorage = Storage & { close(): void | Promise<void> };
const providers = ['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])] as const;

describe.each(providers)('%s: open work when its provider leaves', (provider) => {
  let storage: TestStorage;
  const RUN = randomUUID().slice(0, 8);
  const NODE = `work-erasure-${RUN}`;
  const OTHER = `work-erasure-other-${RUN}`;
  const alice = `alice${RUN}`;             // here; and a person of the other server has the same name
  const ghii = (name: string, node = NODE) => `${name}@${node}`;
  const codes: string[] = [];
  const people = new Set<string>();

  const person = async (name: string, morselBalance: number) => {
    const now = new Date().toISOString();
    people.add(name);
    await storage.createOwner({ name, displayName: name, publicKey: 'x', roles: ['owner'], createdAt: now } as never);
    await storage.createGHII({
      username: name, nodeId: NODE, ghii: ghii(name), displayName: name, verificationLevel: 0, ownerName: name,
      totpEnabled: false, morselBalance, loginCount: 0, createdAt: now, updatedAt: now,
    } as never);
  };
  const agent = async (owner: string) => {
    const gaii = `worker#${owner}@${NODE}`;
    const now = new Date().toISOString();
    await storage.createAgent({
      name: 'worker', owner, gaii, capabilities: [], publicKey: 'x', trustScore: 50, morselBalance: 0, defaultScopes: [], createdAt: now, lastSeen: now,
    } as never);
    return gaii;
  };
  const openWork = async (providerGaii: string, requesterGaii: string, status: string, remote: boolean) => {
    const tc = `tc-${randomUUID().slice(0, 12)}`;
    const now = new Date().toISOString();
    codes.push(tc);
    await storage.createWork({
      trackingCode: tc, status, actionId: 'a', providerGaii, requesterGaii, input: {},
      cost: { toll: 10, networkFee: 1, total: 11, inEscrow: 11 }, ttlExpiresAt: new Date(Date.now() + 86_400_000).toISOString(), createdAt: now, updatedAt: now,
      ...(remote ? { federation: { side: 'provider', peerNode: OTHER, via: 'peer', steps: [] } } : {}),
    } as unknown as WorkRecord);
    return tc;
  };
  const balance = async (name: string) => (await storage.getGHII(ghii(name)))?.morselBalance;
  const returns = async (name: string) => (await storage.getTransactions(ghii(name))).filter(t => t.type === 'escrow_return').map(t => [t.trackingCode, t.amount]);

  beforeAll(async () => {
    storage = await createStorage({ provider: provider === 'sqlite' ? 'sqlite' : 'postgres-kysely', sqlitePath: ':memory:', dbUrl: process.env.DATABASE_URL }) as TestStorage;
    setThisNodeId(NODE);
    await person(alice, 100);
  }, 60_000);

  afterAll(async () => {
    if (provider === 'postgres-kysely') {
      const { db } = storage as unknown as { db: { deleteFrom(t: string): { where(c: string, o: string, v: unknown): { execute(): Promise<unknown> } } } };
      await db.deleteFrom('Transaction').where('gaii', '=', ghii(alice)).execute();
      await db.deleteFrom('Work').where('trackingCode', 'in', codes).execute();
    }
    for (const name of people) {
      await storage.deleteGHII(ghii(name)).catch(() => false);
      await storage.deleteOwner(name).catch(() => false);
    }
    setThisNodeId(null);
    await storage.close();
  });

  it.each(['account', 'agent'] as const)('the provider\'s %s goes: the work of the other server\'s person is cancelled and nobody here is credited', async (what) => {
    const bob = `bob${what}${RUN}`;
    await person(bob, 0);
    const worker = await agent(bob);
    const before = await balance(alice);
    const linesBefore = (await returns(alice)).length;
    const rows = [
      await openWork(worker, ghii(alice, OTHER), 'pending', true),
      await openWork(worker, ghii(alice, OTHER), 'accepted', true),
      await openWork(worker, alice, 'in_progress', true),
    ];
    expect(await (what === 'account' ? storage.deleteOwner(bob) : storage.deleteAgent(worker))).toBe(true);
    expect(await balance(alice)).toBe(before);
    expect(await returns(alice)).toHaveLength(linesBefore);
    for (const tc of rows) expect((await storage.getWork(tc))?.status).toBe('cancelled');
  });

  it.each(['account', 'agent'] as const)('use kept: the provider\'s %s goes, and a person here gets back what was held for their request, once', async (what) => {
    const bob = `dave${what}${RUN}`;
    await person(bob, 0);
    const worker = await agent(bob);
    const before = (await balance(alice))!;
    const tc = await openWork(worker, ghii(alice), 'accepted', false);
    expect(await (what === 'account' ? storage.deleteOwner(bob) : storage.deleteAgent(worker))).toBe(true);
    expect(await balance(alice)).toBe(before + 11);
    expect((await returns(alice)).filter(([code]) => code === tc)).toEqual([[tc, 11]]);
    expect((await storage.getWork(tc))?.status).toBe('cancelled');
  });
});
