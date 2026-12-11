/**
 * @file test/unit/report-subscriptions-load.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What one account's report subscriptions may cost the shared run
 *   (services/reports/subscriptions.ts; secaudit2026nov23 round 1,
 *   reports/subscriptions:per-run-recompute-). The core job runs every 15 minutes; a cron that fires
 *   every minute was due on every run, and a hundred identical subscriptions computed the same value
 *   report a hundred times on each run, the other accounts' reports waiting behind them.
 *
 *   - A cron cadence is due at most once an hour; an hourly or daily cron is due as written.
 *   - One run builds at most MAX_SUBSCRIPTIONS_PER_WRITER of one writer's due subscriptions; the rest
 *     are due on the next run, and another writer's subscription is built in the same run.
 *   - Subscriptions of one writer that read the same report over the same days compute it once a run.
 * @usage cd aimeat && pnpm exec vitest run test/unit/report-subscriptions-load.test.ts
 * @version-history
 *   2026-12-11 — Initial (secaudit2026nov23 round 1, node load).
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import {
  isDue, runReportSubscriptions, SUBSCRIPTION_PREFIX, MAX_SUBSCRIPTIONS_PER_WRITER, type ReportSubscription,
} from '../../src/services/reports/subscriptions.js';

const NODE = 'aimeat-local-001-dev';
const ALICE = `alice@${NODE}`;
const BOB = `bob@${NODE}`;
const config = { nodeId: NODE } as AimeatConfig;

const sub = (over: Partial<ReportSubscription> = {}): ReportSubscription => ({
  id: 's1', name: 'My week', scope: 'own', recipients: 'me', cadence: 'cron', cron: '* * * * *', contents: ['value'], ...over,
});

describe('a cron cadence is due at most once an hour', () => {
  const now = new Date('2026-11-23T08:00:00.000Z');
  it('a cron that fires every minute waits an hour after its last send', () => {
    expect(isDue(sub({ lastSentAt: '2026-11-23T07:45:00.000Z' }), now)).toBe(false);
    expect(isDue(sub({ lastSentAt: '2026-11-23T06:59:00.000Z' }), now)).toBe(true);
    expect(isDue(sub(), now)).toBe(true);
  });
  it('an hourly and a daily cron are due as written', () => {
    expect(isDue(sub({ cron: '0 * * * *', lastSentAt: '2026-11-23T07:00:00.000Z' }), now)).toBe(true);
    expect(isDue(sub({ cron: '0 6 * * *', lastSentAt: '2026-11-22T06:00:00.000Z' }), now)).toBe(true);
    expect(isDue(sub({ cron: '0 6 * * *', lastSentAt: '2026-11-23T06:00:00.000Z' }), now)).toBe(false);
  });
});

describe('one writer\'s share of a run', () => {
  let storage: Storage;
  let sums = 0;
  beforeAll(async () => {
    const real = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' });
    // Count the value report's reads, to see how many times a run computes it.
    storage = new Proxy(real, {
      get(target, prop, receiver) {
        const v = Reflect.get(target, prop, receiver);
        if (prop === 'sumValueDaily' && typeof v === 'function') return (...args: unknown[]) => { sums++; return v.apply(target, args); };
        return typeof v === 'function' ? v.bind(target) : v;
      },
    }) as Storage;
    await real.upsertValueDaily([
      { day: '2026-11-22', ownerGhii: ALICE, orgId: '', wsId: '', producer: `claude#alice@${NODE}`, family: 'report.*', signal: 'produced', count: 2, bytes: 10 },
      { day: '2026-11-22', ownerGhii: BOB, orgId: '', wsId: '', producer: `claude#bob@${NODE}`, family: 'report.*', signal: 'produced', count: 1, bytes: 10 },
    ]);
  });

  const put = (owner: string, id: string, value: Record<string, unknown>) => storage.setMemory({
    key: `${SUBSCRIPTION_PREFIX}${id}`, ownerGaii: owner, value, visibility: 'private', tags: [], ttlHours: null, version: 1,
    createdAt: '2026-11-23T07:00:00.000Z', updatedAt: '2026-11-23T07:00:00.000Z',
  });

  it('builds at most MAX_SUBSCRIPTIONS_PER_WRITER of one writer\'s due subscriptions, computes their shared report once, and still builds another writer\'s', async () => {
    const many = MAX_SUBSCRIPTIONS_PER_WRITER + 10;
    for (let i = 0; i < many; i++) await put(ALICE, `a${i}`, { name: `Copy ${i}`, scope: 'own', cadence: 'daily', contents: ['value'] });
    await put(BOB, 'b0', { name: 'Bob', scope: 'own', cadence: 'daily', contents: ['value'] });

    sums = 0;
    const sent = await runReportSubscriptions(storage, config, new Date('2026-11-23T08:00:00.000Z'));
    expect(sent).toBe(MAX_SUBSCRIPTIONS_PER_WRITER + 1);
    // Two value reports at most, each a handful of sums: Alice's identical subscriptions share one,
    // and Bob's is his own.
    expect(sums).toBeLessThanOrEqual(2 * 6);
    await runReportSubscriptions(storage, config, new Date('2026-11-23T09:00:00.000Z'));
    // The rest of Alice's subscriptions are sent on the next run.
    const after = await Promise.all(Array.from({ length: many }, (_, i) => storage.getMemory(ALICE, `${SUBSCRIPTION_PREFIX}a${i}`)));
    expect(after.filter(r => (r!.value as Record<string, unknown>).lastSentAt).length).toBe(many);
  });
});
