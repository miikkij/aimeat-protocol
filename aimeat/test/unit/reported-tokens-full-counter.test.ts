/**
 * @file test/unit/reported-tokens-full-counter.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The counters an agent's own reports add to are full at one point on PostgreSQL, where the
 *   columns are 32-bit integers. A full token counter stays full, and the cost and the calls beside it are
 *   still counted, so the owner's daily budget sees them; the agent's activity counter stays readable too.
 *   A day under that limit is counted exactly. On SQLite, and on PostgreSQL when DATABASE_URL is set.
 * @usage cd aimeat && pnpm exec vitest run test/unit/reported-tokens-full-counter.test.ts
 *   PostgreSQL too: node --env-file=.env.test.postgres-kysely node_modules/vitest/vitest.mjs run test/unit/reported-tokens-full-counter.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 73, F-f83fcfa1df).
 */
import { describe, expect, it } from 'vitest';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, people, now, NODE, type TestStorage } from './erasure-test-kit.js';
import { appendAgentTelemetry } from '../../src/services/agent/telemetry-append.js';
import { recordUsageEvent } from '../../src/services/usage-metering/metering.js';
import { getOwnerBudgetStatus } from '../../src/services/ledger/budget.js';
import { MAX_REPORTED_TOKENS } from '../../src/services/usage-metering/reported-use.js';

requirePostgresWhenAsked('reported-tokens-full-counter');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);

const INT4_MAX = 2_147_483_647;
const config = { nodeId: NODE };
const use = { model: 'big-model', provider: 'somewhere' };

/** One model call the agent reports about itself. */
async function report(s: TestStorage, star: string, tokens: number): Promise<void> {
  const agent = (await s.getAgent(star))!;
  await appendAgentTelemetry({ storage: s, config }, agent, {
    type: 'llm_call', data: { ...use, prompt_tokens: tokens, completion_tokens: tokens, cost_usd: 0 }, ownerInPerson: false,
  });
}
/** A call the node makes for the agent on the owner's own key. */
const nodeCall = (s: TestStorage, p: { star: string; aliceGhii: string }, usd: number) => recordUsageEvent(s, {
  ...use, agentGaii: p.star, ownerGhii: p.aliceGhii, promptTokens: 10, completionTokens: 5, providerCostUsd: usd, source: 'ai-complete', apiKeyScope: 'own',
});

describe.each(names)('%s: a day whose reported tokens fill the counter', name => {
  it('still counts the cost and the calls that come after, and the owner\'s budget sees them', async () => {
    const s = storageOf(name);
    const p = await people(s);
    const whole = Math.floor(INT4_MAX / MAX_REPORTED_TOKENS);
    for (let i = 0; i < whole; i++) await report(s, p.star, MAX_REPORTED_TOKENS);
    await report(s, p.star, INT4_MAX % MAX_REPORTED_TOKENS);

    await nodeCall(s, p, 4.5);

    const status = await getOwnerBudgetStatus(s, p.aliceGhii);
    expect({ spent: status.spentUsd, calls: status.perAgent[0]?.calls }).toEqual({ spent: 4.5, calls: whole + 2 });
    const [row] = await s.queryUsageDaily({ ownerGhii: p.aliceGhii });
    // The most the 32-bit column holds on PostgreSQL; SQLite's is wider and counts on.
    expect(row!.promptTokens).toBeGreaterThanOrEqual(INT4_MAX);
    expect(row!.completionTokens).toBeGreaterThanOrEqual(INT4_MAX);
  });

  it('counts a day under the limit exactly (use kept)', async () => {
    const s = storageOf(name);
    const p = await people(s);
    await report(s, p.star, 1_500_000_000 / 15);
    await report(s, p.star, 250);
    await nodeCall(s, p, 1.25);
    const [row, ...rest] = await s.queryUsageDaily({ ownerGhii: p.aliceGhii });
    expect(rest).toEqual([]);
    expect(row).toMatchObject({ promptTokens: 100_000_260, completionTokens: 100_000_255, costUsd: 1.25, calls: 3 });
  });
});

describe.each(names)('%s: an agent\'s activity counter', name => {
  const day = now().slice(0, 10);
  it('stays readable for a day whose hours pass the limit together, and takes more after an hour is full', async () => {
    const s = storageOf(name);
    const p = await people(s);
    const add = (hour: number, value: number) => s.recordActivity({ agentGaii: p.star, date: day, hour, metric: 'tokens_used', value });
    await add(1, 2_000_000_000);
    await add(1, 2_000_000_000);
    await add(2, 2_000_000_000);
    await add(3, 5_000_000_000);
    await s.recordActivity({ agentGaii: p.star, date: day, hour: 1, metric: 'ai_calls', value: 3 });

    const daily = await s.getActivityHistory(p.star, { days: 2 });
    expect(daily.find(r => r.metric === 'ai_calls')?.value).toBe(3);
    expect(daily.find(r => r.metric === 'tokens_used')?.value).toBeGreaterThanOrEqual(2 * INT4_MAX + 2_000_000_000);
    const hourly = await s.getActivityHistory(p.star, { days: 2, granularity: 'hourly' });
    expect(hourly.filter(r => r.metric === 'tokens_used').map(r => r.hour)).toEqual([1, 2, 3]);
  });

  it('counts ordinary use exactly (use kept)', async () => {
    const s = storageOf(name);
    const p = await people(s);
    for (const value of [1200, 800]) await s.recordActivity({ agentGaii: p.star, date: day, hour: 4, metric: 'tokens_used', value });
    expect((await s.getActivityHistory(p.star, { days: 2 })).map(r => r.value)).toEqual([2000]);
  });
});
