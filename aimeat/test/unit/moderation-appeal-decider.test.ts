/**
 * @file test/unit/moderation-appeal-decider.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An appeal is decided by somebody other than the account that made the decision
 *   (services/moderation/review.ts reviewAppeal). An operator who made it decides only when the node has nobody
 *   else who may, and the answer says so. The refusal names who can decide.
 * @usage cd aimeat && pnpm exec vitest run test/unit/moderation-appeal-decider.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial (security review portion 85, A-4).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { appealFlag, reviewAppeal, reviewFlag, type ModerationAuth } from '../../src/services/moderation/review.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders } from './erasure-test-kit.js';
import { at, moderationKit, tick, type ModerationKit } from './moderation-test-kit.js';

requirePostgresWhenAsked('moderation-appeal-decider');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const ANOTHER = { ok: false, status: 403, code: 'ANOTHER_DECIDES' };
const OK = { ok: true };

describe.each(names)('%s', (which) => {
  let k: ModerationKit;
  beforeEach(async () => { k = await moderationKit(storageOf(which)); });

  /** A decision by `by` on content of `whose`, appealed by them. */
  const appealed = async (by: ModerationAuth, whose = k.alice) => {
    const flag = (await k.report(k.bob, 'memory', await k.remember(at(whose), `note.${randomUUID()}`))).id;
    expect(await reviewFlag(k.deps, by, flag, 'actioned', { reason: 'x' })).toMatchObject(OK);
    return { flag, appeal: await appeal(flag, whose) };
  };
  const appeal = async (flag: string, whose = k.alice): Promise<string> => {
    const out = await appealFlag(k.deps, whose, flag, 'it is about the garden');
    if (!out.ok) throw new Error(out.message);
    return out.appeal.id;
  };
  const answer = (who: ModerationAuth, id: string, decision = 'overturned') => reviewAppeal(k.deps, who, id, { decision });
  const role = async (who: ModerationAuth, roles: string[]) => { await k.s.updateOwner(who.owner, { roles: ['owner', ...roles] }); who.roles = ['owner', ...roles]; };
  /** An agent of this account that holds the word of its owner's role. */
  const agentOf = async (who: ModerationAuth, word: string): Promise<ModerationAuth> => {
    const gaii = `helper#${at(who)}`, now = new Date().toISOString();
    await k.s.createAgent({ name: 'helper', owner: who.owner, gaii, publicKey: 'pk', trustScore: 50, morselBalance: 0, capabilities: [], defaultScopes: [word], createdAt: now, lastSeen: now } as never);
    return { sub: gaii, owner: who.owner, roles: ['agent'], scopes: [word] };
  };

  it('a moderator does not decide the appeal of their own decision, in person or through an agent', async () => {
    const { flag, appeal: id } = await appealed(k.carol);
    for (const who of [k.carol, await agentOf(k.carol, 'operator:moderate')]) for (const decision of ['upheld', 'overturned']) {
      const out = await answer(who, id, decision);
      expect(out).toMatchObject(ANOTHER);
      expect((out as { message: string }).message).toContain(k.dave.owner);
      expect((out as { message: string }).message).toContain(k.erin.owner);
      expect((out as { message: string }).message).not.toContain(k.carol.owner);
    }
    expect(await k.s.getAppeal(id)).toMatchObject({ status: 'pending' });
    expect(await k.s.getFlag(flag)).toMatchObject({ status: 'actioned' });
    const other = await answer(k.dave, id);
    expect(other).toMatchObject(OK);
    expect(other).not.toHaveProperty('appeal.ownDecision');
  });

  it('the operator does not decide the appeal of their own decision while a moderator may', async () => {
    const { appeal: id } = await appealed(k.erin);
    const out = await answer(k.erin, id, 'upheld');
    expect(out).toMatchObject(ANOTHER);
    expect((out as { message: string }).message).toContain(k.carol.owner);
    expect(await answer(k.carol, id, 'upheld')).toMatchObject(OK);
  });

  it('use kept: the only one on the node who may decide does, and the answer says so', async () => {
    for (const who of [k.carol, k.dave]) await role(who, []);
    const { flag, appeal: id } = await appealed(k.erin);
    expect(await answer(k.erin, id)).toMatchObject({ ok: true, appeal: { status: 'overturned', ownDecision: expect.stringMatching(/no other operator or moderator/i) as unknown } });
    expect(await k.s.getFlag(flag)).toMatchObject({ status: 'dismissed' });
  });

  it('use kept: the operator decides when the moderators may not, and another operator is one who may', async () => {
    // Content of an operator is no moderator's to decide; the operator whose content it is does not count as somebody else.
    const fay = await k.person('fay', 'operator');
    const { appeal: first } = await appealed(k.erin, fay);
    expect(await answer(k.erin, first)).toMatchObject({ ok: true, appeal: { ownDecision: expect.any(String) as unknown } });
    const gus = await k.person('gus', 'operator');
    const { appeal: second } = await appealed(k.erin, fay);
    const out = await answer(k.erin, second);
    expect(out).toMatchObject(ANOTHER);
    expect((out as { message: string }).message).toContain(gus.owner);
    expect((out as { message: string }).message).not.toContain(k.carol.owner);
    expect(await answer(gus, second)).toMatchObject(OK);
  });

  it('a second moderator who makes the same decision again does not take its place', async () => {
    const flag = (await k.report(k.bob, 'memory', await k.remember(at(k.alice), `note.${k.tag}`))).id;
    await reviewFlag(k.deps, k.carol, flag, 'actioned', { reason: 'x' });
    await reviewFlag(k.deps, k.dave, flag, 'actioned', { reason: 'x' });
    expect(await answer(k.carol, await appeal(flag))).toMatchObject(ANOTHER);
  });

  it('use kept: a new decision after an appeal is the decision of who made it', async () => {
    const { flag, appeal: first } = await appealed(k.carol);
    expect(await answer(k.dave, first)).toMatchObject(OK);
    await tick();
    await reviewFlag(k.deps, k.dave, flag, 'actioned', { reason: 'again' });
    const second = await appeal(flag);
    expect(await answer(k.dave, second)).toMatchObject(ANOTHER);
    expect(await answer(k.carol, second)).toMatchObject(OK);
  });

  it('use kept: a report nobody decided against, and a decision that was withdrawn, are for every moderator', async () => {
    const waiting = (await k.report(k.bob, 'memory', await k.remember(at(k.alice), `note.${k.tag}`))).id;
    expect(await answer(k.carol, await appeal(waiting))).toMatchObject(OK);
    const { flag, appeal: id } = await appealed(k.carol);
    // The refusal's other way: whoever decided withdraws the decision.
    expect(await reviewFlag(k.deps, k.carol, flag, 'dismissed')).toMatchObject(OK);
    expect(await answer(k.carol, id)).toMatchObject(OK);
  });

  it('an organism\'s admin does not decide the appeal of their own decision, and another admin does', async () => {
    const [ann, ben] = [await k.person('ann'), await k.person('ben')];
    const org = await k.organism([ann, ben]);
    for (const [who, as] of [[ann, 'creator'], [ben, 'admin'], [k.alice, 'member']] as const) {
      await k.s.createMembership({ id: randomUUID(), organismId: org, ghii: who.owner, role: as, status: 'active', joinedAt: new Date().toISOString() } as never);
    }
    const flag = (await k.report(k.bob, 'memory', await k.remember(at(k.alice), `organism.${org}.shared.${k.tag}`, { visibility: 'public' }))).id;
    expect(await reviewFlag(k.deps, ben, flag, 'actioned')).toMatchObject(OK);
    const id = await appeal(flag);
    const out = await answer(ben, id);
    expect(out).toMatchObject(ANOTHER);
    expect((out as { message: string }).message).toContain(ann.owner);
    expect((out as { message: string }).message).toMatch(/operator/);
    // Who runs the node is not said to an organism's admin.
    for (const who of [k.carol, k.dave, k.erin]) expect((out as { message: string }).message).not.toContain(who.owner);
    expect(await answer(ann, id)).toMatchObject(OK);
  });
});
