/**
 * @file test/unit/moderation-operator-decision.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A decision that the node's operator made against flagged content is the operator's to
 *   change (security review portion 72, F-ce18dfd800). An admin of the organism the content is in could
 *   dismiss the operator's flag, or overturn the appeal of it. The use kept: an organism's admin decides
 *   the flags and appeals nobody at the node decided, and changes another admin's decision; the owner
 *   appeals the operator's decision and the operator decides that. On real storage, both providers.
 * @usage cd aimeat && pnpm exec vitest run test/unit/moderation-operator-decision.test.ts   (DATABASE_URL adds PostgreSQL)
 * @version-history
 *   2026-12-28 — The node's staff is this test's own, because an operator decides the appeal of their own decision
 *     only when nobody else may (portion 85, A-4). No assertion changed.
 *   2026-12-27 — The writer of the content no longer changes another admin's decision (security review portion 72/73, 72-2).
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 72, F-ce18dfd800).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { FlagRecord, OrganismRecord } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { appealFlag, reviewAppeal, reviewFlag, type ModerationAuth } from '../../src/services/moderation/review.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { holdFirst, twoProviders, type TestStorage } from './erasure-test-kit.js';
import { onlyStaffOf } from './moderation-test-kit.js';

requirePostgresWhenAsked('moderation-operator-decision');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const NODE = 'moderation-operator';
const config = { nodeId: NODE, autoHideThreshold: 3 } as AimeatConfig;
const REFUSED = { ok: false, status: 403, code: 'FORBIDDEN' };

describe.each(names)('%s', (which) => {
  let s: TestStorage, carol: ModerationAuth, alice: ModerationAuth, dave: ModerationAuth, org = '', flagId = '';
  const deps = () => ({ storage: s, config });
  const status = async () => (await s.getFlag(flagId))?.status;

  /** carol is the node's operator, alice created the organism and wrote the record, dave is its other admin. */
  beforeEach(async () => {
    setThisNodeId(NODE);
    s = storageOf(which);
    onlyStaffOf(s, () => [carol.owner, alice.owner, dave.owner]);
    const tag = randomUUID().slice(0, 8);
    const at = new Date().toISOString();
    [carol, alice, dave] = await Promise.all(['carol', 'alice', 'dave'].map(async (who): Promise<ModerationAuth> => {
      const name = `${who}${tag}`;
      const roles = who === 'carol' ? ['owner', 'operator'] : ['owner'];
      await s.createOwner({ name, displayName: name, publicKey: 'pk', roles, createdAt: at });
      await s.createGHII({ username: name, nodeId: NODE, ghii: `${name}@${NODE}`, displayName: name, ownerName: name, verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at } as never);
      return { sub: name, owner: name, roles };
    })) as [ModerationAuth, ModerationAuth, ModerationAuth];
    org = `org-${randomUUID()}`;
    await s.createOrganism({
      id: org, name: 'Garden', description: 'x', type: 'community', interests: [], creatorGhii: alice.owner, admins: [alice.owner, dave.owner],
      members: [alice.owner, dave.owner], agentGaiis: [], boardId: 'b1', joinPolicy: 'invite_only', maxMembers: 10, visibility: 'private',
      moderationConfig: { flagsEnabled: true, autoHideThreshold: 5, appealsEnabled: true }, memoryNamespace: `organism.${org}`, createdAt: at, updatedAt: at,
    } as unknown as OrganismRecord);
    for (const [who, role] of [[alice, 'creator'], [dave, 'admin']] as const) {
      await s.createMembership({ id: randomUUID(), organismId: org, ghii: who.owner, role, status: 'active', joinedAt: at } as never);
    }
    const key = `organism.${org}.shared.notes`;
    await s.setMemory({ key, ownerGaii: `${alice.owner}@${NODE}`, value: { text: 'x' }, visibility: 'public', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at });
    flagId = `flag-${randomUUID()}`;
    await s.createFlag({ id: flagId, targetType: 'memory', targetId: `${alice.owner}@${NODE}::${key}`, flaggedBy: `bob@${NODE}`, reason: 'illegal', status: 'active', createdAt: at } as FlagRecord);
  });
  const appealed = async (by: ModerationAuth): Promise<string> => {
    const out = await appealFlag(deps(), by, flagId, 'it is about the garden');
    if (!out.ok) throw new Error(out.message);
    return out.appeal.id;
  };

  it('an organism admin does not dismiss what the operator decided against, and the operator does', async () => {
    expect(await reviewFlag(deps(), carol, flagId, 'actioned')).toMatchObject({ ok: true });
    for (const admin of [alice, dave]) {
      const out = await reviewFlag(deps(), admin, flagId, 'dismissed');
      expect(out).toMatchObject(REFUSED);
      expect((out as { message: string }).message).toMatch(/operator/i);
      expect((out as { message: string }).message).toMatch(/appeal/i);
      expect(await status()).toBe('actioned');
    }
    expect(await s.getFlag(flagId)).toMatchObject({ reviewedBy: carol.sub });
    expect(await reviewFlag(deps(), carol, flagId, 'dismissed')).toMatchObject({ ok: true });
    expect(await status()).toBe('dismissed');
  });

  it('a decision by the operator\'s own agent is the operator\'s too', async () => {
    const gaii = `helper#${carol.owner}@${NODE}`;
    const at = new Date().toISOString();
    await s.createAgent({ name: 'helper', owner: carol.owner, gaii, publicKey: 'pk', trustScore: 50, morselBalance: 0, capabilities: [], defaultScopes: ['operator:admin'], createdAt: at, lastSeen: at } as never);
    expect(await reviewFlag(deps(), { sub: gaii, owner: carol.owner, roles: ['agent'], scopes: ['operator:admin'] }, flagId, 'actioned')).toMatchObject({ ok: true });
    expect(await reviewFlag(deps(), alice, flagId, 'dismissed')).toMatchObject(REFUSED);
    expect(await status()).toBe('actioned');
  });

  it('the appeal of the operator\'s decision is the operator\'s to decide, and an upheld one stands', async () => {
    await reviewFlag(deps(), carol, flagId, 'actioned');
    const id = await appealed(alice);
    for (const admin of [alice, dave]) expect(await reviewAppeal(deps(), admin, id, { decision: 'overturned' })).toMatchObject(REFUSED);
    expect(await s.getAppeal(id)).toMatchObject({ status: 'pending' });
    expect(await status()).toBe('actioned');
    expect(await reviewAppeal(deps(), carol, id, { decision: 'overturned' })).toMatchObject({ ok: true });
    expect(await status()).toBe('dismissed');
  });

  it('a flag that stands because the operator upheld it is not dismissed by an organism admin', async () => {
    const id = await appealed(alice);
    expect(await reviewAppeal(deps(), carol, id, { decision: 'upheld' })).toMatchObject({ ok: true });
    expect(await status()).toBe('active');
    expect(await reviewFlag(deps(), alice, flagId, 'dismissed')).toMatchObject(REFUSED);
    expect(await status()).toBe('active');
  });

  it('the operator decides against the content while an admin overturns the appeal: the content stays hidden', async () => {
    const id = await appealed(alice);
    const held = holdFirst(s, 'updateAppeal', 'before', a => a[0] === id);
    const overturn = reviewAppeal(deps(), dave, id, { decision: 'overturned' });
    await held.began;
    expect(await reviewFlag(deps(), carol, flagId, 'actioned')).toMatchObject({ ok: true });
    held.release();
    const late = await overturn;
    held.restore();
    expect(late).toMatchObject({ ok: false, status: 409, code: 'ALREADY_REVIEWED' });
    expect(await status()).toBe('actioned');
    expect(await s.getAppeal(id)).toMatchObject({ status: 'pending' });
  });

  it('use kept: an admin decides a flag nobody decided, another admin changes that, and the operator changes both', async () => {
    expect(await reviewFlag(deps(), dave, flagId, 'actioned')).toMatchObject({ ok: true });
    // The content is alice's, so dave's decision stands for alice (72-2; test/unit/moderation-own-content.test.ts).
    expect(await reviewFlag(deps(), alice, flagId, 'dismissed')).toMatchObject(REFUSED);
    expect(await reviewFlag(deps(), dave, flagId, 'actioned')).toMatchObject({ ok: true });
    expect(await reviewFlag(deps(), carol, flagId, 'dismissed')).toMatchObject({ ok: true });
    // What the operator let stand is still the organism's to hide.
    expect(await reviewFlag(deps(), dave, flagId, 'actioned')).toMatchObject({ ok: true });
    expect(await status()).toBe('actioned');
  });

  it('use kept: an admin decides the appeal of a flag nobody at the node decided', async () => {
    const id = await appealed(alice);
    expect(await reviewAppeal(deps(), dave, id, { decision: 'overturned', note: 'fine here' })).toMatchObject({ ok: true });
    expect(await s.getAppeal(id)).toMatchObject({ status: 'overturned', reviewedBy: dave.sub, reviewNote: 'fine here' });
    expect(await status()).toBe('dismissed');
  });
});
