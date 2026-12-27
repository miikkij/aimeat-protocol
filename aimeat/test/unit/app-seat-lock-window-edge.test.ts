/**
 * @file test/unit/app-seat-lock-window-edge.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The seat lock of services/app/member-approve.ts (takeSeatLock) at the end of the
 *   window counter's window. The lock is a window counter whose window starts at the first bump of a
 *   window, not at the bump that takes the lock, so a lock taken late in a window lapses when that
 *   window ends, and a second approval then takes the lock too. Two approvals that straddle the end of
 *   a window both pass the seat count, and the role holds more members than its seats
 *   (F-f4bbf15b7a, security review portion 24: "approvals at the same moment fill a role's seats
 *   and no more").
 *
 *   SQLite always; PostgreSQL when DATABASE_URL is set.
 * @usage
 *   cd aimeat && pnpm exec vitest run test/unit/app-seat-lock-window-edge.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-17 — Initial (change-prover run on portion 24).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { registerSessionAuth } from '../../src/auth/node-auth.js';
import { writePrivateRecord, listMembers, NS_PLAN, planKey } from '../../src/services/app-members/members.js';
import { approveMember } from '../../src/services/app/member-approve.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';

requirePostgresWhenAsked('app-seat-lock-window-edge');

const PROVIDERS = ['sqlite', 'postgres-kysely'].filter(n => n === 'sqlite' || !!process.env.DATABASE_URL);

/** The storage with a hook that runs once, after the first call of `name` that `when` admits. */
function afterFirst(real: Storage, name: string, when: (args: unknown[]) => boolean, hook: () => Promise<void>): Storage {
  let fired = false;
  return new Proxy(real, {
    get(target, prop) {
      const v = Reflect.get(target, prop, target) as unknown;
      if (typeof v !== 'function') return v;
      const fn = v as (...a: unknown[]) => unknown;
      if (String(prop) !== name) return fn.bind(target);
      return async (...args: unknown[]) => {
        const out = await fn.apply(target, args);
        if (!fired && when(args)) { fired = true; await hook(); }
        return out;
      };
    },
  }) as Storage;
}

describe.each(PROVIDERS)('the seat lock at the end of its window on %s', (provider) => {
  let storage: Storage;
  let node: string;
  let config: AimeatConfig;

  beforeAll(async () => {
    storage = provider === 'sqlite'
      ? await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' })
      : await createStorage({ provider: 'postgres-kysely', dbUrl: process.env.DATABASE_URL! });
  }, 60_000);

  afterAll(async () => {
    await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
  });

  beforeEach(() => {
    node = `asl-${provider}-${randomUUID().slice(0, 8)}`;
    config = { nodeId: node, baseUrl: 'http://localhost:40050' } as AimeatConfig;
    registerSessionAuth(storage, config);
    vi.useFakeTimers({ toFake: ['Date'] });
  });

  afterEach(() => { vi.useRealTimers(); });

  it('two approvals that straddle the end of the lock window do not both take the last seat', async () => {
    const t0 = Date.now();
    const owner = `alice${randomUUID().replace(/-/g, '').slice(0, 8)}`;
    const filename = 'club.html';
    const appId = `${owner}/${filename}`;
    const iso = new Date(t0).toISOString();
    await storage.createOwner({ name: owner, displayName: owner, publicKey: 'pk', roles: ['owner'], createdAt: iso });
    await storage.createApp({
      ownerGaii: `${owner}@${node}`, ownerName: owner, filename, versionNumber: 1,
      manifest: { name: 'club', description: 'fixture', version: '1', category: 'tool', tags: [], authorDisplay: owner, usesCortex: [] },
      mimeType: 'text/html', size: 4, data: Buffer.from('test'), createdAt: iso,
    });
    await writePrivateRecord(storage, NS_PLAN, planKey(appId), {
      appId, roles: { member: [] }, seats: { member: 2 }, terms: {}, access: 'members-free', rosterVisibility: 'owner',
      manageRoles: [], sale: {}, updatedAt: iso, setBy: owner,
    });
    const ask = (s: Storage, account: string) => approveMember(s, node, {
      appId, owner, filename, account, role: 'member', approvedBy: owner, by: `${owner}@${node}`, ownerGhii: `${owner}@${node}`,
    });

    // dave is approved at t0: his lock opens the role's window, which ends at t0 + 15 s.
    vi.setSystemTime(t0);
    expect((await ask(storage, 'dave')).ok).toBe(true);

    // bob's approval starts 10 ms before that window ends and holds the lock while it counts the seats.
    // carol's approval comes 15 ms later, after the window ended, and runs to its end meanwhile.
    vi.setSystemTime(t0 + 14_990);
    // carol starts while bob holds the lock and is not awaited there: with the lock held she waits for
    // bob's release, so awaiting her inside bob's count would wait on itself.
    let carolRun: ReturnType<typeof approveMember> | null = null;
    const racing = afterFirst(storage, 'listAllMemory', (a) => String((a[0] as { prefix?: string } | undefined)?.prefix ?? '').startsWith('appmember.'), async () => {
      vi.setSystemTime(t0 + 15_005);
      carolRun = ask(storage, 'carol');
      // Give carol's first bump its turn before bob goes on counting.
      await new Promise(resolve => setTimeout(resolve, 50));
    });
    const bob = await ask(racing, 'bob');
    const carol = await carolRun!;

    const okCount = [bob, carol].filter(a => a?.ok).length;
    const members = (await listMembers(storage, appId)).filter(m => m.role === 'member').map(m => m.owner).sort();
    // Two seats, dave holds one: one of bob and carol gets the other, the second is refused.
    expect({ okCount, members }).toEqual({ okCount: 1, members: expect.arrayContaining(['dave']) });
    expect(members.length).toBeLessThanOrEqual(2);
  }, 60_000);
});
