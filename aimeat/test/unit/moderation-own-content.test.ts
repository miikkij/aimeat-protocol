/**
 * @file test/unit/moderation-own-content.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An organism's admin and a report on content the admin wrote: a decision that somebody else
 *   made on it stands for the writer, on the report and on its appeal, also through the writer's agent. The
 *   use kept: the writer decides a report that nobody else decided and changes that decision, another admin
 *   changes the first one's decision, and the operator changes all. On real storage, both providers.
 * @usage cd aimeat && pnpm exec vitest run test/unit/moderation-own-content.test.ts   (DATABASE_URL adds PostgreSQL)
 * @version-history
 *   v1.0.0 — 2026-12-27 — Initial (security review portion 72/73, 72-2).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { FlagRecord, OrganismRecord } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { organismNamespace, writtenByTag } from '../../src/services/place/own-namespace.js';
import { appealFlag, reviewAppeal, reviewFlag, type ModerationAuth } from '../../src/services/moderation/review.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, type TestStorage } from './erasure-test-kit.js';

requirePostgresWhenAsked('moderation-own-content');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const NODE = 'moderation-own';
const config = { nodeId: NODE, autoHideThreshold: 3 } as AimeatConfig;
const REFUSED = { ok: false, status: 403, code: 'FORBIDDEN' };

describe.each(names)('%s', (which) => {
  let s: TestStorage, carol: ModerationAuth, alice: ModerationAuth, dave: ModerationAuth, erin: ModerationAuth, aliceAgent: ModerationAuth, org = '';
  const deps = () => ({ storage: s, config });

  /** alice created the organism and writes in it, dave and erin are its other admins, carol is the operator. */
  beforeEach(async () => {
    setThisNodeId(NODE);
    s = storageOf(which);
    const tag = randomUUID().slice(0, 6);
    const at = new Date().toISOString();
    [carol, alice, dave, erin] = await Promise.all(['carol', 'alice', 'dave', 'erin'].map(async (who): Promise<ModerationAuth> => {
      const name = `${who}${tag}`;
      const roles = who === 'carol' ? ['owner', 'operator'] : ['owner'];
      await s.createOwner({ name, displayName: name, publicKey: 'pk', roles, createdAt: at });
      await s.createGHII({ username: name, nodeId: NODE, ghii: `${name}@${NODE}`, displayName: name, ownerName: name, verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at } as never);
      return { sub: name, owner: name, roles };
    })) as [ModerationAuth, ModerationAuth, ModerationAuth, ModerationAuth];
    const gaii = `helper#${alice.owner}@${NODE}`;
    await s.createAgent({ name: 'helper', owner: alice.owner, gaii, publicKey: 'pk', trustScore: 50, morselBalance: 0, capabilities: [], defaultScopes: ['social:write'], createdAt: at, lastSeen: at } as never);
    aliceAgent = { sub: gaii, owner: alice.owner, roles: ['agent'], scopes: ['social:write'] };
    org = `org-${randomUUID()}`;
    const people = [alice, dave, erin].map(p => p.owner);
    await s.createOrganism({
      id: org, name: 'Garden', description: 'x', type: 'community', interests: [], creatorGhii: alice.owner, admins: people,
      members: people, agentGaiis: [], boardId: 'b1', joinPolicy: 'invite_only', maxMembers: 10, visibility: 'private',
      moderationConfig: { flagsEnabled: true, autoHideThreshold: 5, appealsEnabled: true }, memoryNamespace: `organism.${org}`, createdAt: at, updatedAt: at,
    } as unknown as OrganismRecord);
    for (const ghii of people) {
      await s.createMembership({ id: randomUUID(), organismId: org, ghii, role: ghii === alice.owner ? 'creator' : 'admin', status: 'active', joinedAt: at } as never);
    }
  });

  /** A report by bob on one record of the organism: held by `holder`, with these tags. */
  async function report(holder: string, tags: string[] = []): Promise<string> {
    const at = new Date().toISOString();
    const key = `organism.${org}.shared.${randomUUID().slice(0, 8)}`;
    await s.setMemory({ key, ownerGaii: holder, value: { text: 'x' }, visibility: 'public', tags, ttlHours: null, version: 1, createdAt: at, updatedAt: at });
    const id = `flag-${randomUUID()}`;
    await s.createFlag({ id, targetType: 'memory', targetId: `${holder}::${key}`, flaggedBy: `bob@${NODE}`, reason: 'illegal', status: 'active', createdAt: at } as FlagRecord);
    return id;
  }
  const own = () => report(`${alice.owner}@${NODE}`);
  const status = async (id: string) => (await s.getFlag(id))?.status;

  it('the writer does not dismiss what another admin decided, and the other admins and the operator do', async () => {
    const id = await own();
    expect(await reviewFlag(deps(), dave, id, 'actioned')).toMatchObject({ ok: true });
    const out = await reviewFlag(deps(), alice, id, 'dismissed');
    expect(out).toMatchObject(REFUSED);
    expect((out as { message: string }).message).toMatch(/another admin/i);
    expect((out as { message: string }).message).toMatch(/appeal/i);
    expect(await s.getFlag(id)).toMatchObject({ status: 'actioned', reviewedBy: dave.sub });
    expect(await reviewFlag(deps(), erin, id, 'dismissed')).toMatchObject({ ok: true });
    expect(await reviewFlag(deps(), carol, id, 'actioned')).toMatchObject({ ok: true });
  });

  it('the writer does not overturn the appeal of another admin\'s decision, in person or through an agent', async () => {
    const id = await own();
    await reviewFlag(deps(), dave, id, 'actioned');
    const appeal = await appealFlag(deps(), alice, id, 'it is about the garden');
    if (!appeal.ok) throw new Error(appeal.message);
    for (const who of [alice, aliceAgent]) expect(await reviewAppeal(deps(), who, appeal.appeal.id, { decision: 'overturned' })).toMatchObject(REFUSED);
    expect(await s.getAppeal(appeal.appeal.id)).toMatchObject({ status: 'pending' });
    expect(await status(id)).toBe('actioned');
    expect(await reviewAppeal(deps(), erin, appeal.appeal.id, { decision: 'overturned' })).toMatchObject({ ok: true });
    expect(await status(id)).toBe('dismissed');
  });

  it('the writer does not dismiss a report whose appeal another admin upheld', async () => {
    const id = await own();
    const appeal = await appealFlag(deps(), alice, id, 'it is about the garden');
    if (!appeal.ok) throw new Error(appeal.message);
    expect(await reviewAppeal(deps(), dave, appeal.appeal.id, { decision: 'upheld' })).toMatchObject({ ok: true });
    expect(await reviewFlag(deps(), alice, id, 'dismissed')).toMatchObject(REFUSED);
    expect(await status(id)).toBe('active');
    expect(await reviewFlag(deps(), erin, id, 'dismissed')).toMatchObject({ ok: true });
  });

  it('a record the organism holds is the content of the member it names as the writer', async () => {
    const id = await report(organismNamespace(org), [writtenByTag(`${alice.owner}@${NODE}`)]);
    await reviewFlag(deps(), dave, id, 'actioned');
    expect(await reviewFlag(deps(), alice, id, 'dismissed')).toMatchObject(REFUSED);
    expect(await reviewFlag(deps(), erin, id, 'dismissed')).toMatchObject({ ok: true });
  });

  it('use kept: the writer decides a report nobody else decided, and changes that decision', async () => {
    const id = await own();
    expect(await reviewFlag(deps(), alice, id, 'dismissed')).toMatchObject({ ok: true });
    expect(await reviewFlag(deps(), alice, id, 'actioned')).toMatchObject({ ok: true });
    expect(await reviewFlag(deps(), alice, id, 'dismissed')).toMatchObject({ ok: true });
    const second = await own();
    const appeal = await appealFlag(deps(), alice, second, 'it is about the garden');
    if (!appeal.ok) throw new Error(appeal.message);
    expect(await reviewAppeal(deps(), aliceAgent, appeal.appeal.id, { decision: 'overturned' })).toMatchObject({ ok: true });
    expect(await status(second)).toBe('dismissed');
  });

  it('use kept: an admin changes another admin\'s decision on content a third person wrote', async () => {
    const id = await report(`bob@${NODE}`);
    expect(await reviewFlag(deps(), dave, id, 'actioned')).toMatchObject({ ok: true });
    expect(await reviewFlag(deps(), alice, id, 'dismissed')).toMatchObject({ ok: true });
  });
});
