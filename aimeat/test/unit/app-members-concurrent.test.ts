/**
 * @file test/unit/app-members-concurrent.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An app's own roster when two writes meet (services/app-members/members.ts, member-approve.ts,
 *   member-sweep.ts, roster-write.ts), on real storage:
 *   - removeMember deleted the row it had decided on without its version, so a development right
 *     granted between the decision and the delete went with it (F-055e57a776);
 *   - the term-end sweep removed a row a renewal had just extended, for the same reason;
 *   - the seat cap was counted and the row written in two steps, so approvals at the same moment all
 *     passed the count (F-f4bbf15b7a);
 *   - a plan saved without `sale` wrote back the sale it had read, so a sale saved meanwhile was lost
 *     (remark 8 of the portion 24 coherence review).
 *
 *   SQLite always; PostgreSQL, the production backend, when DATABASE_URL is set
 *   (test/unit/postgres-arm.ts refuses a run that asks for it without the URL).
 * @usage
 *   cd aimeat && pnpm exec vitest run test/unit/app-members-concurrent.test.ts
 *   cd aimeat && node --env-file=.env.test.postgres-kysely --import tsx node_modules/vitest/vitest.mjs run test/unit/app-members-concurrent.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-17 — Initial (security review portion 24: F-055e57a776, F-f4bbf15b7a, remark 8).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { registerSessionAuth } from '../../src/auth/node-auth.js';
import {
  removeMember, putMember, getMemberRow, updateMemberRow, writePrivateRecord, getCarryPlan, listMembers,
  NS_MEMBER, NS_PLAN, planKey, memberKey,
} from '../../src/services/app-members/members.js';
import { approveMember } from '../../src/services/app/member-approve.js';
import { sweepLapsedMemberships } from '../../src/services/app/member-sweep.js';
import { setCarryPlan } from '../../src/services/app/roster-write.js';
import type { AppOpCaller } from '../../src/services/app-record/op-outcome.js';

requirePostgresWhenAsked('app-members-concurrent');

const PROVIDERS = ['sqlite', 'postgres-kysely'].filter(n => n === 'sqlite' || !!process.env.DATABASE_URL);

/**
 * The storage with one hook on one method: `hook` runs once, the first time `when` holds, before or
 * after the real call. It stands for a second request whose write lands at exactly that moment.
 */
function withHook(
  real: Storage, names: string[], when: (args: unknown[]) => boolean, phase: 'before' | 'after', hook: () => Promise<void>,
): Storage {
  let fired = false;
  return new Proxy(real, {
    get(target, prop) {
      const v = Reflect.get(target, prop, target) as unknown;
      if (typeof v !== 'function') return v;
      const fn = v as (...a: unknown[]) => unknown;
      if (!names.includes(String(prop))) return fn.bind(target);
      return async (...args: unknown[]) => {
        const fire = !fired && when(args);
        if (fire) fired = true;
        if (fire && phase === 'before') await hook();
        const out = await fn.apply(target, args);
        if (fire && phase === 'after') await hook();
        return out;
      };
    },
  }) as Storage;
}

describe.each(PROVIDERS)('the app roster under concurrent writes on %s', (provider) => {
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

  // The seat lock counts in the registered node's storage (services/ephemeral-claims.ts).
  beforeEach(() => {
    node = `amc-${provider}-${randomUUID().slice(0, 8)}`;
    config = { nodeId: node, baseUrl: 'http://localhost:40050' } as AimeatConfig;
    registerSessionAuth(storage, config);
  });

  /** A fresh owner with one app, so no run meets another run's rows. */
  async function freshApp(): Promise<{ owner: string; filename: string; appId: string }> {
    const owner = `alice${randomUUID().replace(/-/g, '').slice(0, 8)}`;
    const filename = 'club.html';
    const now = new Date().toISOString();
    await storage.createOwner({ name: owner, displayName: owner, publicKey: 'pk', roles: ['owner'], createdAt: now });
    await storage.createGHII({ ghii: `${owner}@${node}`, username: owner, nodeId: node, ownerName: owner, displayName: owner,
      verificationLevel: 0, totpEnabled: false, createdAt: now, updatedAt: now });
    await storage.createApp({
      ownerGaii: `${owner}@${node}`, ownerName: owner, filename, versionNumber: 1,
      manifest: { name: 'club', description: 'fixture', version: '1', category: 'tool', tags: [], authorDisplay: owner, usesCortex: [] },
      mimeType: 'text/html', size: 4, data: Buffer.from('test'), createdAt: now,
    });
    return { owner, filename, appId: `${owner}/${filename}` };
  }

  it('a removal keeps a development right granted between its decision and its delete (F-055e57a776)', async () => {
    const { owner, appId } = await freshApp();
    await putMember(storage, { appId, account: 'bob', role: 'member', approvedBy: owner });
    const key = memberKey(appId, 'bob');
    // The owner grants bob a development right at the moment the removal has decided to delete.
    const racing = withHook(storage, ['deleteMemory', 'deleteMemoryIfVersion'], (a) => a[0] === NS_MEMBER && a[1] === key, 'before', async () => {
      await updateMemberRow(storage, appId, 'bob', cur => ({ ...cur!, dev: 2, devSince: new Date().toISOString(), devBy: owner }));
    });
    const gone = await removeMember(racing, appId, 'bob');
    expect(gone?.role).toBe('member');
    // Read-back: the row stays as a builder's row, the right on it, the role off it.
    const row = await getMemberRow(storage, appId, 'bob');
    expect(row?.dev).toBe(2);
    expect(row?.role).toBe('');
  }, 60_000);

  it('a removal with no concurrent write deletes the row (use kept)', async () => {
    const { owner, appId } = await freshApp();
    await putMember(storage, { appId, account: 'bob', role: 'member', approvedBy: owner });
    expect((await removeMember(storage, appId, 'bob'))?.role).toBe('member');
    expect(await getMemberRow(storage, appId, 'bob')).toBeNull();
    expect(await removeMember(storage, appId, 'bob')).toBeNull();
  }, 60_000);

  it('the term-end sweep leaves a membership renewed after it listed the lapsed ones (F-055e57a776)', async () => {
    const { owner, appId } = await freshApp();
    await putMember(storage, { appId, account: 'bob', role: 'member', approvedBy: owner, expiresAt: new Date(Date.now() - 60_000).toISOString() });
    const renewedUntil = new Date(Date.now() + 30 * 86_400_000).toISOString();
    // bob's renewal lands right after the sweep read which rows had lapsed.
    const racing = withHook(storage, ['listAllMemory'], (a) => (a[0] as { prefix?: string } | undefined)?.prefix === 'appmember.', 'after', async () => {
      await updateMemberRow(storage, appId, 'bob', cur => ({ ...cur!, expiresAt: renewedUntil, updatedAt: new Date().toISOString() }));
    });
    await sweepLapsedMemberships(racing, config);
    // Read-back: the renewed row is there, with its new end.
    const row = await getMemberRow(storage, appId, 'bob');
    expect(row?.expiresAt).toBe(renewedUntil);
  }, 60_000);

  it('the term-end sweep removes a lapsed membership nobody renewed (use kept)', async () => {
    const { owner, appId } = await freshApp();
    await putMember(storage, { appId, account: 'bob', role: 'member', approvedBy: owner, expiresAt: new Date(Date.now() - 60_000).toISOString() });
    const out = await sweepLapsedMemberships(storage, config, appId);
    expect(out.swept).toBe(1);
    expect(await getMemberRow(storage, appId, 'bob')).toBeNull();
  }, 60_000);

  it('approvals at the same moment fill a role\'s seats and no more (F-f4bbf15b7a)', async () => {
    const { owner, filename, appId } = await freshApp();
    await writePrivateRecord(storage, NS_PLAN, planKey(appId), {
      appId, roles: { member: [] }, seats: { member: 2 }, terms: {}, access: 'members-free', rosterVisibility: 'owner',
      manageRoles: [], sale: {}, updatedAt: new Date().toISOString(), setBy: owner,
    });
    const people = ['bob', 'carol', 'dave', 'erin', 'frank', 'grace'];
    const answers = await Promise.all(people.map(account => approveMember(storage, node, {
      appId, owner, filename, account, role: 'member', approvedBy: owner, by: `${owner}@${node}`, ownerGhii: `${owner}@${node}`,
    })));
    expect(answers.filter(a => a.ok).length).toBe(2);
    expect(answers.filter(a => !a.ok && a.code === 'SEATS_FULL').length).toBe(4);
    // Read-back: the roster holds two members in the role.
    expect((await listMembers(storage, appId)).filter(m => m.role === 'member').length).toBe(2);
  }, 60_000);

  it('a renewal of a role somebody holds needs no free seat, and a free seat is taken (use kept)', async () => {
    const { owner, filename, appId } = await freshApp();
    await writePrivateRecord(storage, NS_PLAN, planKey(appId), {
      appId, roles: { member: [] }, seats: { member: 1 }, terms: {}, access: 'members-free', rosterVisibility: 'owner',
      manageRoles: [], sale: {}, updatedAt: new Date().toISOString(), setBy: owner,
    });
    const ask = (account: string) => approveMember(storage, node, {
      appId, owner, filename, account, role: 'member', approvedBy: owner, by: `${owner}@${node}`, ownerGhii: `${owner}@${node}`,
    });
    expect((await ask('bob')).ok).toBe(true);
    expect((await ask('bob')).ok).toBe(true);
    const third = await ask('carol');
    expect(third.ok ? '' : third.code).toBe('SEATS_FULL');
    expect((await listMembers(storage, appId)).map(m => m.owner)).toEqual(['bob']);
  }, 60_000);

  it('a plan saved without a sale keeps a sale saved meanwhile (remark 8)', async () => {
    const { owner, filename, appId } = await freshApp();
    const caller: AppOpCaller = { sub: `claude#${owner}@${node}`, owner, roles: ['agent'], scopes: ['*'] };
    const ref = { owner, filename };
    expect((await setCarryPlan(storage, config, caller, ref, { roles: { member: [] }, terms: { member: { days: 30 } } })).ok).toBe(true);
    const sale = { member: { amount: 5_000_000, currency: 'EUR', renews: true, stripePrices: [] } };
    // A second save of the plan, with a price for the role, lands after the first save read the plan.
    const racing = withHook(storage, ['getMemory'], (a) => a[0] === NS_PLAN, 'after', async () => {
      const stored = (await storage.getMemory(NS_PLAN, planKey(appId)))!.value as Record<string, unknown>;
      await writePrivateRecord(storage, NS_PLAN, planKey(appId), { ...stored, sale, updatedAt: new Date().toISOString() });
    });
    const out = await setCarryPlan(racing, config, caller, ref, { roles: { member: [] }, terms: { member: { days: 30 } }, seats: { member: 5 } });
    expect(out.ok).toBe(true);
    // Read-back: both saves hold, the price and the seats.
    const plan = await getCarryPlan(storage, appId);
    expect(plan?.sale.member?.amount).toBe(5_000_000);
    expect(plan?.seats.member).toBe(5);
  }, 60_000);

  it('a plan saved with an empty sale takes the sale off (use kept)', async () => {
    const { owner, filename, appId } = await freshApp();
    const caller: AppOpCaller = { sub: `claude#${owner}@${node}`, owner, roles: ['agent'], scopes: ['*'] };
    const sale = { member: { amount: 5_000_000, currency: 'EUR', renews: true } };
    expect((await setCarryPlan(storage, config, caller, { owner, filename }, { roles: { member: [] }, terms: { member: { days: 30 } }, sale })).ok).toBe(true);
    expect((await getCarryPlan(storage, appId))?.sale.member?.amount).toBe(5_000_000);
    expect((await setCarryPlan(storage, config, caller, { owner, filename }, { roles: { member: [] }, sale: {} })).ok).toBe(true);
    expect((await getCarryPlan(storage, appId))?.sale).toEqual({});
  }, 60_000);
});
