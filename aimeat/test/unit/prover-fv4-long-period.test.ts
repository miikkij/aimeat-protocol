/**
 * @file test/unit/prover-fv4-long-period.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Money that only the answering server has, by the length of the agreement's period (1 to 366 days,
 *   agreement-hub.ts). Expected (openapi.yaml, `work_settlements.mismatches`, and settlement.ts MONEY): the answering
 *   server shows its operator the uses of an ended period that no settlement stated, whatever the agreed length is.
 */
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest';

vi.mock('../../src/utils/logger.js', () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } }));
vi.mock('../../src/utils/peer-fetch.js', async () => (await import('./federation-work-pair.js')).peerFetchMock());
const terms = vi.hoisted(() => ({ days: 30 }));
vi.mock('../../src/services/federation/network/store.js', async o => ({ ...await o<object>(), listMemberships: async () => [{}] }));
vi.mock('../../src/services/federation/network/agreement-member.js', async o => ({
  ...await o<object>(), usableAgreements: async () => [{ id: 'agr-1', document: { settlement: { period_days: terms.days } } }],
}));

import type { UsageCallRecord } from '../../src/storage/interface.js';
import { listWorkSettlements, runWorkSettlement } from '../../src/services/federation/work/settlement.js';
import { closeServers, link, makeServer, workRow, type Server } from './federation-work-pair.js';

const DAY = 86_400_000;
let n = 0;
let home: Server; let other: Server;
beforeEach(async () => {
  await closeServers();
  home = await makeServer(`aimeat-unit-lp-a-${process.pid}-${n}`);
  other = await makeServer(`aimeat-unit-lp-b-${process.pid}-${n++}`);
  link(home, other);
  vi.useFakeTimers({ toFake: ['Date'] });
}, 60_000);
afterEach(() => { vi.useRealTimers(); });
afterAll(closeServers);

const night = async (day: number) => {
  vi.setSystemTime(day * DAY + (2 * 60 + 35) * 60_000);
  await runWorkSettlement(home.deps, Date.now());
  await runWorkSettlement(other.deps, Date.now());
};

describe('money that only the answering server has', () => {
  it.each([90, 330, 365, 366])('an agreement with a period of %i days: the operator there is shown it', async days => {
    terms.days = days;
    // The first day of a period, counted as periodOf counts them.
    const start = Math.ceil(20_430 / days) * days;
    vi.setSystemTime(start * DAY);
    const code = `tc-1766700100-${String(n).padStart(8, 'a')}`;
    const federation = (side: 'provider' | 'requester', peer: Server) => ({ side, peerNode: peer.nodeId, via: 'peer' as const, agreement: 'agr-1', steps: [] });
    await workRow(home, other, 'requester', code, { federation: federation('requester', other) });
    await workRow(other, home, 'provider', code, { federation: federation('provider', home) });
    await night(start + 1);
    await other.storage.appendUsageCall([{
      id: `c-1-${other.nodeId}`, ts: new Date((start + 20) * DAY).toISOString(), ownerGhii: `bob@${other.nodeId}`, actorGaii: `bob@${other.nodeId}`,
      actorKind: 'owner', surface: 'federation', coordinate: `money:aimeat_app_tool_invoke@${home.nodeId}`, appId: '', counterpartyGhii: '', outcome: 'ok',
      reason: '', durationMs: 0, answerChars: 0, chargedUnits: 25_000_000, unit: 'money', currency: 'EUR', entitlementId: '', runId: '',
      meta: { tracking_code: 'c-1', direction: 'in' },
    } as UsageCallRecord]);
    // Every fifth night for two and a half years.
    let shownOn: number | null = null;
    for (let d = 21; d < 920 && shownOn === null; d += 5) {
      await night(start + d);
      if ((await listWorkSettlements(other.storage, home.nodeId, 1000)).mismatches.some(m => m.reason === 'not_stated')) shownOn = d;
    }
    expect((await listWorkSettlements(other.storage, home.nodeId, 1000)).settlements.filter(s => s.money)).toEqual([]);
    expect(shownOn, 'the night after the start of the period on which the operator was shown the 25 EUR').not.toBeNull();
  }, 120_000);
});
