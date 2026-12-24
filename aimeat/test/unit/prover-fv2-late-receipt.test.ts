/**
 * @file test/unit/prover-fv2-late-receipt.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A forwarded call was charged at the other server and its answer was lost. The home learns of it from the
 *   receipt up to seven days later and writes its usage row with the time the other server signed, "so both servers'
 *   statements place them in one period" (member-act/open-calls.ts settleOpenCall). Expected: that money is stated, or
 *   shown as a difference, although a round of settlements ran between the call and the receipt.
 */
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest';

vi.mock('../../src/utils/logger.js', () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } }));
vi.mock('../../src/utils/peer-fetch.js', async () => (await import('./federation-work-pair.js')).peerFetchMock());

import type { UsageCallRecord } from '../../src/storage/interface.js';
import { settleOpenCall } from '../../src/services/federation/member-act/open-calls.js';
import { listWorkSettlements, runWorkSettlement } from '../../src/services/federation/work/settlement.js';
import { flushUsageBuffer, initUsageBuffer, resetUsageBuffer, shutdownUsageBuffer } from '../../src/services/usage/usage-buffer.js';
import { closeServers, link, makeServer, person, workRow, type Server } from './federation-work-pair.js';

const DAY = 86_400_000;
let n = 0;
let home: Server; let other: Server;
beforeEach(async () => {
  await closeServers();
  home = await makeServer(`aimeat-unit-lr-a-${process.pid}-${n}`);
  other = await makeServer(`aimeat-unit-lr-b-${process.pid}-${n++}`);
  link(home, other);
  await person(home, 'alice', 100);
  resetUsageBuffer();
  initUsageBuffer(home.storage, 3_600_000);
}, 60_000);
afterEach(async () => { vi.useRealTimers(); await shutdownUsageBuffer(); });
afterAll(closeServers);

/** The other server's own row of a call charged at `ts`. */
const chargedThere = (id: string, ts: string) => other.storage.appendUsageCall([{
  id: `${id}-there`, ts, ownerGhii: `m-alice@${other.nodeId}`, actorGaii: `relay#m-alice@${other.nodeId}`, actorKind: 'agent', surface: 'federation',
  coordinate: `money:aimeat_app_tool_invoke@${home.nodeId}`, appId: '', counterpartyGhii: '', outcome: 'ok', reason: '', durationMs: 0, answerChars: 0,
  chargedUnits: 5_000_000, unit: 'money', currency: 'EUR', entitlementId: '', runId: '', meta: { tracking_code: id, direction: 'in' },
} as UsageCallRecord]);
/** The home learns now, from the signed receipt, of the call charged at `ts`. */
async function receiptArrives(id: string, ts: string): Promise<void> {
  await settleOpenCall(home.storage, {
    request_id: `req-${id}`, node: other.nodeId, owner: `alice@${home.nodeId}`, principal: `alice@${home.nodeId}`, tool: 'aimeat_app_tool_invoke',
    hold: 0, room: null, day: ts.slice(0, 10), opened_at: ts,
  }, { paced: 0, money: [{ id, amount: 5_000_000, currency: 'EUR' }], at: ts } as never, true);
  await flushUsageBuffer();
}
const night = async (day: number) => { vi.setSystemTime(day * DAY + (2 * 60 + 35) * 60_000); await runWorkSettlement(home.deps, Date.now()); };
const money = async (s: Server, peer: Server) => (await listWorkSettlements(s.storage, peer.nodeId)).settlements.reduce((sum, x) => sum + Math.abs(x.money?.net.EUR ?? 0), 0);
// A period of 30 days ends at the start of this day.
const END = 20_460;

describe('money the home learns of after the period ended', () => {
  it('use: learned before the round after the period\'s end, it is stated', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const ts = new Date((END - 1) * DAY + 23 * 3600_000).toISOString();
    vi.setSystemTime(END * DAY + 3600_000);
    await chargedThere('c-1', ts);
    await receiptArrives('c-1', ts);
    for (let d = 0; d < 10; d++) await night(END + d);
    expect(await money(home, other)).toBe(5_000_000);
  });

  it('with a server the home has a statement with already: learned two days later, it is stated', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    // One month before: a call both servers know, stated.
    const before = new Date((END - 40) * DAY).toISOString();
    vi.setSystemTime(Date.parse(before) + 60_000);
    await chargedThere('c-0', before);
    await receiptArrives('c-0', before);
    await night(END - 30);
    expect(await money(home, other)).toBe(5_000_000);

    const ts = new Date((END - 1) * DAY + 23 * 3600_000).toISOString();
    await chargedThere('c-1', ts);
    await night(END);
    vi.setSystemTime((END + 2) * DAY);
    await receiptArrives('c-1', ts);
    for (let d = 2; d < 65; d++) await night(END + d);
    expect(await money(other, home), 'both calls of 5 EUR are in statements').toBe(10_000_000);
  });

  it('with finished work between the two every night: learned two days later, it is stated', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const ts = new Date((END - 1) * DAY + 23 * 3600_000).toISOString();
    await chargedThere('c-1', ts);
    for (let d = 0; d < 10; d++) {
      vi.setSystemTime((END + d) * DAY + 3600_000);
      const code = `tc-17668000000${10 + d}-${String(n).padStart(8, 'b')}`;
      await workRow(home, other, 'requester', code);
      await workRow(other, home, 'provider', code);
      if (d === 2) await receiptArrives('c-1', ts);
      await night(END + d);
    }
    expect(await money(other, home)).toBe(5_000_000);
  });

  it('with a server the home had no money with before: learned three days later, it is stated', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const ts = new Date((END - 5) * DAY).toISOString();
    await chargedThere('c-1', ts);
    await night(END - 4); await night(END - 3); await night(END - 2);
    vi.setSystemTime((END - 2) * DAY + 12 * 3600_000);
    await receiptArrives('c-1', ts);
    for (let d = -1; d < 35; d++) await night(END + d);
    expect(await money(other, home)).toBe(5_000_000);
  });
});
