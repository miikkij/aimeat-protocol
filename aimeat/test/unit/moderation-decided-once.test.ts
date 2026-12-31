/**
 * @file test/unit/moderation-decided-once.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A flag and an appeal are decided once (security review portion 61a, coherence C2). Two
 *   moderators deciding one appeal at the same moment both passed the pending test, and the last write
 *   decided the appeal while the other's overturn had already shown the content again; two decisions of
 *   one flag ended in either, and the owner could be told "hidden" for content that shows; two appeals
 *   sent at once stored two appeals for "you can appeal once". Now a decision is one conditional write
 *   on the status it read, and the second decider is refused with 409 ALREADY_REVIEWED; an appeal is
 *   checked and stored under the node's run lock per flag, and the second gets 409 ALREADY_APPEALED.
 *   The use kept: one decision each, a later decision of a flag, an appeal and its refusal. On SQLite
 *   and, when DATABASE_URL is set, on PostgreSQL.
 * @usage cd aimeat && pnpm exec vitest run test/unit/moderation-decided-once.test.ts
 * @version-history
 *   2026-12-28 — Setup: the appealed decision is made by the operator who does not decide the appeal (security
 *     review portion 85, A-4). No assertion changed.
 *   v1.0.0 — 2026-12-25 — Initial (security review portion 61a, coherence C2).
 */
import { describe, it, expect, vi } from 'vitest';
import { randomUUID } from 'node:crypto';

vi.mock('../../src/utils/logger.js', async (importOriginal) => {
  const real = await importOriginal<Record<string, unknown>>();
  const quiet: unknown = new Proxy({}, { get: () => () => quiet });
  return { ...real, logger: quiet };
});

import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, holdFirst, settledOrWaiting, type TestStorage } from './erasure-test-kit.js';
import { reviewFlag, reviewAppeal, appealFlag, type ModerationAuth } from '../../src/services/moderation/review.js';
import type { AimeatConfig } from '../../src/config.js';

requirePostgresWhenAsked('moderation-decided-once');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const NODE = 'moderation-once';
const config = { nodeId: NODE, autoHideThreshold: 3 } as AimeatConfig;

/** Two operators of the node, carol and dave. */
async function operators(s: TestStorage): Promise<[ModerationAuth, ModerationAuth]> {
  const tag = randomUUID().slice(0, 8);
  const out: ModerationAuth[] = [];
  for (const who of ['carol', 'dave']) {
    const name = `${who}${tag}`;
    const at = new Date().toISOString();
    await s.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner', 'operator'], createdAt: at });
    out.push({ sub: name, owner: name, roles: ['owner', 'operator'] });
  }
  return out as [ModerationAuth, ModerationAuth];
}

async function flagOf(s: TestStorage): Promise<string> {
  const id = `flag-${randomUUID()}`;
  await s.createFlag({ id, targetType: 'board_post', targetId: `post-${randomUUID()}`, flaggedBy: `bob${randomUUID().slice(0, 8)}`,
    reason: 'spam', status: 'active', createdAt: new Date().toISOString() });
  return id;
}

async function appealOf(s: TestStorage, flagId: string): Promise<string> {
  const id = `appeal-${randomUUID()}`;
  await s.createAppeal({ id, flagId, appealedBy: 'alice', reason: 'it is not spam', status: 'pending', createdAt: new Date().toISOString() });
  return id;
}

describe.each(names)('%s', (which) => {
  const deps = () => ({ storage: storageOf(which), config });

  it('two decisions of one appeal at the same moment: one holds, the other is refused, and the flag follows the one that held', async () => {
    const s = storageOf(which);
    const [carol, dave] = await operators(s);
    const flagId = await flagOf(s);
    const appealId = await appealOf(s, flagId);
    // carol's overturn has read the appeal as pending and waits there; dave upholds meanwhile.
    const held = holdFirst(s, 'getAppeal', 'after', a => a[0] === appealId);
    const overturn = reviewAppeal(deps(), carol, appealId, { decision: 'overturned' });
    await held.began;
    const uphold = await reviewAppeal(deps(), dave, appealId, { decision: 'upheld' });
    held.release();
    const late = await overturn;
    held.restore();
    expect(uphold.ok).toBe(true);
    expect(late).toMatchObject({ ok: false, status: 409, code: 'ALREADY_REVIEWED' });
    expect((await s.getAppeal(appealId))?.status).toBe('upheld');
    expect((await s.getFlag(flagId))?.status, 'the upheld flag still hides the content').toBe('active');
  });

  it('two decisions of one flag at the same moment: one holds, the other is refused', async () => {
    const s = storageOf(which);
    const [carol, dave] = await operators(s);
    const flagId = await flagOf(s);
    const held = holdFirst(s, 'getFlag', 'after', a => a[0] === flagId);
    const dismiss = reviewFlag(deps(), carol, flagId, 'dismissed');
    await held.began;
    const action = await reviewFlag(deps(), dave, flagId, 'actioned');
    held.release();
    const late = await dismiss;
    held.restore();
    expect(action.ok).toBe(true);
    expect(late).toMatchObject({ ok: false, status: 409, code: 'ALREADY_REVIEWED' });
    const flag = await s.getFlag(flagId);
    expect(flag?.status).toBe('actioned');
    expect(flag?.reviewedBy).toBe(dave.sub);
  });

  it('two appeals of one flag at the same moment: one is stored, the other is refused', async () => {
    const s = storageOf(which);
    const [carol] = await operators(s);
    const flagId = await flagOf(s);
    const held = holdFirst(s, 'getAppealByFlagId', 'after', a => a[0] === flagId);
    const first = appealFlag(deps(), carol, flagId, 'it is not spam');
    await held.began;
    const second = appealFlag(deps(), carol, flagId, 'it is not spam, really');
    await settledOrWaiting(second);
    held.release();
    const answers = await Promise.all([first, second]);
    held.restore();
    expect(answers.map(a => a.ok).sort()).toEqual([false, true]);
    expect(answers.find(a => !a.ok)).toMatchObject({ status: 409, code: 'ALREADY_APPEALED' });
    const stored = (await s.listAppeals({ status: 'pending', page: 1, perPage: 1000 })).filter(a => a.flagId === flagId);
    expect(stored).toHaveLength(1);
  });

  it('use kept: one decision each, a later decision of a flag, an appeal and its refusal', async () => {
    const s = storageOf(which);
    const [carol, dave] = await operators(s);
    const flagId = await flagOf(s);
    expect(await reviewFlag(deps(), carol, flagId, 'dismissed')).toMatchObject({ ok: true });
    expect(await reviewFlag(deps(), dave, flagId, 'actioned')).toMatchObject({ ok: true });
    expect((await s.getFlag(flagId))?.status).toBe('actioned');
    // The decision that is appealed is carol's, because dave decides the appeal below and nobody decides that of their own.
    for (const again of ['dismissed', 'actioned']) await reviewFlag(deps(), carol, flagId, again);

    const appealed = await appealFlag(deps(), carol, flagId, 'it is not spam');
    expect(appealed.ok).toBe(true);
    expect(await appealFlag(deps(), carol, flagId, 'again')).toMatchObject({ ok: false, status: 409, code: 'ALREADY_APPEALED' });
    const appealId = (appealed as { appeal: { id: string } }).appeal.id;
    const overturned = await reviewAppeal(deps(), dave, appealId, { decision: 'overturned', note: 'not spam' });
    expect(overturned).toMatchObject({ ok: true });
    expect((await s.getAppeal(appealId))).toMatchObject({ status: 'overturned', reviewedBy: dave.sub, reviewNote: 'not spam' });
    expect((await s.getFlag(flagId))?.status, 'the overturn shows the content again').toBe('dismissed');
    expect(await reviewAppeal(deps(), carol, appealId, { decision: 'upheld' })).toMatchObject({ ok: false, status: 409, code: 'ALREADY_REVIEWED' });
    expect((await s.getAppeal(appealId))?.status).toBe('overturned');
  });
});
