/**
 * @file test/unit/organism-one-seat-one-request.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A person has one membership row in an organism and one open join request to it, also when
 *   two calls run at the same moment: two single sign-on arrivals, a sign-in beside the operator's repair
 *   that seats an owner, and two requests to join. On SQLite, which had no unique rule for either, and on
 *   PostgreSQL when DATABASE_URL is set.
 * @usage cd aimeat && pnpm exec vitest run test/unit/organism-one-seat-one-request.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review portion 61b, D2 and D3).
 */
import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, people, now, NODE, type TestStorage } from './erasure-test-kit.js';
import type { AimeatConfig } from '../../src/config.js';
import type { OrganismRecord, SsoConnectionRecord } from '../../src/storage/interface.js';
import { ensureSsoMembership } from '../../src/services/sso/membership.js';
import { addOrganismOwner } from '../../src/services/organism/ownership.js';
import { removeOrganismMember } from '../../src/services/organism/member-remove.js';
import { fileJoinRequest, readJoinRequests, reviewJoinRequest } from '../../src/services/organism-join-requests/requests.js';

requirePostgresWhenAsked('organism-one-seat-one-request');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const config = { nodeId: NODE } as AimeatConfig;

/** An organism alice holds, with bob outside it. */
async function setup(s: TestStorage) {
  const p = await people(s);
  const id = `org-${randomUUID().slice(0, 8)}`;
  await s.createOrganism({
    id, name: 'Choir', description: 'x', type: 'project', interests: [], creatorGhii: p.alice, createdBy: p.alice, owners: [p.alice], admins: [],
    members: [p.alice], agentGaiis: [], boardId: `b-${id}`, joinPolicy: 'approval_required', maxMembers: 10, visibility: 'public',
    moderationConfig: { flagsEnabled: true, autoHideThreshold: 5, appealsEnabled: false },
    memoryNamespace: `organism.${id}`, createdAt: now(), updatedAt: now(),
  } as OrganismRecord);
  await s.createMembership({ id: randomUUID(), organismId: id, ghii: p.alice, role: 'creator', status: 'active', joinedAt: now() });
  const conn = { id: `sso-${id}`, organismId: id } as SsoConnectionRecord;
  return { ...p, id, conn, read: async () => (await s.getOrganism(id))! };
}
const rowsOf = async (s: TestStorage, id: string, who: string) => (await s.listMembers(id)).filter(m => m.ghii === who);

describe.each(names)('%s: one seat and one request of a person', which => {
  it('two single sign-on arrivals at once make one membership, and a removal leaves none', async () => {
    const s = storageOf(which);
    const o = await setup(s);
    await Promise.all([ensureSsoMembership(s, o.conn, o.bob, config), ensureSsoMembership(s, o.conn, o.bob, config)]);
    expect(await rowsOf(s, o.id, o.bob)).toMatchObject([{ role: 'member', status: 'active' }]);
    expect((await o.read()).members).toEqual([o.alice, o.bob]);
    await removeOrganismMember(s, config, { organism: await o.read(), callerOwner: o.alice, targetRaw: o.bob });
    expect(await rowsOf(s, o.id, o.bob)).toEqual([]);
  });

  it('a sign-in beside the operator\'s repair leaves one row, and the person is an owner', async () => {
    const s = storageOf(which);
    const o = await setup(s);
    const organism = await o.read();
    const [added] = await Promise.all([
      addOrganismOwner(s, config, organism, o.bob, { seatNonMember: true }),
      ensureSsoMembership(s, o.conn, o.bob, config),
    ]);
    expect(added).toMatchObject({ ok: true });
    expect(await rowsOf(s, o.id, o.bob)).toMatchObject([{ role: 'creator', status: 'active' }]);
    expect((await o.read()).owners).toEqual([o.alice, o.bob]);
  });

  it('two repairs of one person at once both answer, and one row stands', async () => {
    const s = storageOf(which);
    const o = await setup(s);
    const organism = await o.read();
    const outs = await Promise.all([1, 2].map(() => addOrganismOwner(s, config, organism, o.bob, { seatNonMember: true })));
    expect(outs.map(r => r.ok)).toEqual([true, true]);
    expect(await rowsOf(s, o.id, o.bob)).toMatchObject([{ role: 'creator', status: 'active' }]);
  });

  it('a blocked person stays blocked when they sign in, and is not made an owner', async () => {
    const s = storageOf(which);
    const o = await setup(s);
    await s.createMembership({ id: randomUUID(), organismId: o.id, ghii: o.bob, role: 'member', status: 'banned', joinedAt: now() });
    await ensureSsoMembership(s, o.conn, o.bob, config);
    expect(await addOrganismOwner(s, config, await o.read(), o.bob, { seatNonMember: true })).toMatchObject({ ok: false, code: 'MEMBER_BANNED' });
    expect(await rowsOf(s, o.id, o.bob)).toMatchObject([{ role: 'member', status: 'banned' }]);
    expect((await o.read()).members).toEqual([o.alice]);
  });

  it('two requests to join at once leave one open request and one notice, and one decision settles it', async () => {
    const s = storageOf(which);
    const o = await setup(s);
    const organism = await o.read();
    const deps = { storage: s, config };
    const outs = await Promise.all([1, 2].map(() => fileJoinRequest(deps, organism, o.bob, { message: 'let me sing' })));
    const open = await s.listJoinRequests(o.id, { status: 'pending' });
    expect(open).toHaveLength(1);
    expect(outs.filter(r => r.ok)).toHaveLength(1);
    expect(outs.find(r => !r.ok)).toMatchObject({ status: 409, code: 'ALREADY_PENDING' });

    const by = { owner: o.alice, principal: o.aliceGhii };
    expect(await reviewJoinRequest(deps, organism, open[0].id, 'rejected', by)).toMatchObject({ ok: true });
    // Nothing is left to decide, and the wait after a decline holds.
    expect(await readJoinRequests(deps, o.id, o.alice)).toMatchObject({ ok: true, requests: [] });
    expect(await fileJoinRequest(deps, organism, o.bob)).toMatchObject({ ok: false, code: 'ASKED_RECENTLY' });
  });

  it('a request, its approval and a later request of another person work as before', async () => {
    const s = storageOf(which);
    const o = await setup(s);
    const deps = { storage: s, config };
    const filed = await fileJoinRequest(deps, await o.read(), o.bob, {});
    if (!filed.ok) throw new Error(filed.code);
    expect(await reviewJoinRequest(deps, await o.read(), filed.joinRequest.id, 'approved', { owner: o.alice, principal: o.aliceGhii })).toMatchObject({ ok: true });
    expect(await rowsOf(s, o.id, o.bob)).toMatchObject([{ role: 'member', status: 'active' }]);
    const q = await people(s);
    expect(await fileJoinRequest(deps, await o.read(), q.bob, {})).toMatchObject({ ok: true });
  });
});
