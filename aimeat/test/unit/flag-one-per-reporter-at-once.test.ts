/**
 * @file test/unit/flag-one-per-reporter-at-once.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One reporter, one flag per target, also for two reports sent at the same moment
 *   (security review portion 61a, lead of unit u002 on services/moderation-flags.ts). The check for an
 *   earlier flag and the insert were two steps with awaits between them, so both reports passed the
 *   check and two flags were stored: the target's flag count and the record's counter went up twice.
 *   The use kept: the first report is stored, a later one gets ALREADY_FLAGGED, and another reporter
 *   flags the same target. On SQLite and, when DATABASE_URL is set, on PostgreSQL.
 * @usage cd aimeat && pnpm exec vitest run test/unit/flag-one-per-reporter-at-once.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review portion 61a).
 */
import { describe, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, holdFirst, settledOrWaiting } from './erasure-test-kit.js';
import { createModerationFlag } from '../../src/services/moderation-flags.js';
import type { AimeatConfig } from '../../src/config.js';

requirePostgresWhenAsked('flag-one-per-reporter-at-once');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const config = { nodeId: 'flag-node', autoHideThreshold: 3 } as AimeatConfig;

describe.each(names)('%s', (which) => {
  const report = (flaggedBy: string, targetId: string) => createModerationFlag(
    { storage: storageOf(which), config }, flaggedBy, { targetType: 'board_post', targetId, reason: 'spam' },
  );

  it('two reports of one reporter at the same moment store one flag', async () => {
    const target = `post-${randomUUID()}`;
    const carol = `scout#carol${randomUUID().slice(0, 6)}@flag-node`;
    // The first report has found no earlier flag and waits there; the second is sent meanwhile.
    const held = holdFirst(storageOf(which), 'getFlagByUser', 'after');
    const first = report(carol, target);
    await held.began;
    const second = report(carol, target);
    await settledOrWaiting(second);
    held.release();
    const answers = await Promise.all([first, second]);
    held.restore();
    expect(answers.map(a => a.ok).sort()).toEqual([false, true]);
    expect(answers.find(a => !a.ok)).toMatchObject({ status: 409, code: 'ALREADY_FLAGGED' });
    const stored = await storageOf(which).getFlagsByTarget('board_post', target);
    expect(stored.filter(f => f.flaggedBy === carol)).toHaveLength(1);
  });

  it('use kept: a later report is refused, and another reporter flags the same target', async () => {
    const target = `post-${randomUUID()}`;
    const carol = `scout#carol${randomUUID().slice(0, 6)}@flag-node`;
    const dave = `dave${randomUUID().slice(0, 6)}`;
    expect(await report(carol, target)).toMatchObject({ ok: true });
    expect(await report(carol, target)).toMatchObject({ ok: false, status: 409, code: 'ALREADY_FLAGGED' });
    expect(await report(dave, target)).toMatchObject({ ok: true });
    const stored = await storageOf(which).getFlagsByTarget('board_post', target);
    expect(stored.map(f => f.flaggedBy).sort()).toEqual([carol, dave].sort());
  });
});
