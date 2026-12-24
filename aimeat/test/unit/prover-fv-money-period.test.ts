/**
 * @file test/unit/prover-fv-money-period.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Every usage between two servers metered in money comes into one signed statement (settlement.ts, MONEY:
 *   "every usage between the two servers metered in money", "a period is stated once, and a server with money rows and no
 *   work gets a statement too"), when the network agreement names a period of its own.
 */
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest';

vi.mock('../../src/utils/logger.js', () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } }));
vi.mock('../../src/utils/peer-fetch.js', async () => (await import('./federation-work-pair.js')).peerFetchMock());
const terms = vi.hoisted(() => ({ days: 7 }));
vi.mock('../../src/services/federation/network/store.js', async o => ({ ...await o<object>(), listMemberships: async () => [{}] }));
vi.mock('../../src/services/federation/network/agreement-member.js', async o => ({
  ...await o<object>(), usableAgreements: async () => [{ id: 'agr-1', document: { settlement: { period_days: terms.days } } }],
}));

import type { UsageCallRecord } from '../../src/storage/interface.js';
import { listWorkSettlements, runWorkSettlement } from '../../src/services/federation/work/settlement.js';
import { closeServers, link, makeServer, net, workRow, type Server } from './federation-work-pair.js';

const DAY = 86_400_000;
let n = 0;
let a: Server; let b: Server;
beforeEach(async () => {
  await closeServers();
  a = await makeServer(`aimeat-unit-mp-a-${process.pid}-${n}`);
  b = await makeServer(`aimeat-unit-mp-b-${process.pid}-${n++}`);
  link(a, b);
}, 60_000);
afterEach(() => { vi.useRealTimers(); });
afterAll(closeServers);

const charge = (s: Server, other: Server, id: string, out: boolean, ts: string): UsageCallRecord => ({
  id: `${id}-${s.nodeId}`, ts, ownerGhii: `alice@${s.nodeId}`, actorGaii: `alice@${s.nodeId}`, actorKind: 'owner', surface: 'federation',
  coordinate: `money:aimeat_app_tool_invoke@${other.nodeId}`, appId: '', counterpartyGhii: '', outcome: 'ok', reason: '', durationMs: 0, answerChars: 0,
  chargedUnits: 1, unit: 'money', currency: 'EUR', entitlementId: '', runId: '', meta: { request_id: id, direction: out ? 'out' : 'in' },
} as UsageCallRecord);

/** One call of 1 a day at noon, and the job each night at 02:35, for `days` days from `first`; `work` says on which nights work waits. */
async function live(first: number, days: number, work: (d: number) => boolean, away: (d: number) => boolean = () => false): Promise<void> {
  vi.useFakeTimers({ toFake: ['Date'] });
  for (let d = 0; d < days; d++) {
    vi.setSystemTime((first + d) * DAY + (2 * 60 + 35) * 60_000);
    if (work(d)) {
      const code = `tc-17665000${String(10_000 + d)}-${String(n).padStart(8, 'a')}`;
      const federation = (side: 'provider' | 'requester', peer: Server) => ({ side, peerNode: peer.nodeId, via: 'peer' as const, agreement: 'agr-1', steps: [] });
      await workRow(a, b, 'requester', code, { federation: federation('requester', b) });
      await workRow(b, a, 'provider', code, { federation: federation('provider', a) });
    }
    if (away(d)) net.down.add(b.nodeId); else net.down.delete(b.nodeId);
    await runWorkSettlement(a.deps, Date.now());
    const noon = new Date((first + d) * DAY + 12 * 3600_000).toISOString();
    await a.storage.appendUsageCall([charge(a, b, `r-${d}`, true, noon)]);
    await b.storage.appendUsageCall([charge(b, a, `r-${d}`, false, noon)]);
  }
}
const statements = async (s: Server) => (await listWorkSettlements(s.storage)).settlements.filter(x => x.money).sort((x, y) => x.money!.period_start.localeCompare(y.money!.period_start));
const owed = async (s: Server) => (await statements(s)).reduce((sum, x) => sum + Math.abs(x.money!.net.EUR ?? 0), 0);

// 20430 is a multiple of 30 and not of 7: 2025-12-08.
const START = 20_430;

describe('money between two servers under an agreement with its own period', () => {
  it('use: with work every night each day is stated once', async () => {
    terms.days = 1;
    await live(START, 8, () => true);
    expect(await owed(b)).toBe(7);
  });

  it('a period of one day: the other server is away for one night, and that day is still stated later', async () => {
    terms.days = 1;
    await live(START, 8, () => true, d => d === 3);
    expect(await owed(a)).toBe(await owed(b));
    // Days 0 to 6 ended; the job ran after each.
    expect(await owed(b)).toBe(7);
  });

  it('a period of seven days: weeks in which no work waited are stated too', async () => {
    terms.days = 7;
    // Work under the agreement in the second and third week only; money every day of two 30-day periods.
    await live(START, 62, d => d >= 8 && d <= 20);
    expect((await statements(a)).map(x => x.id)).toEqual((await statements(b)).map(x => x.id));
    // Both 30-day periods have ended by now, whatever the statements are cut by: 60 days of money.
    expect(await owed(b)).toBeGreaterThanOrEqual(60 - 6);
  });
});
