/**
 * @file test/unit/prover-fv3-shown-money.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the operator is shown about money no statement has (settlement-statements.ts noteNotStated and
 *   noteLateRows). Expected: `not_stated` only for money the other server states nothing about, each period once;
 *   `late_rows` for every row that came after its period was signed.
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
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { listWorkSettlements, runWorkSettlement } from '../../src/services/federation/work/settlement.js';
import { closeServers, link, makeServer, person, workRow, type Server } from './federation-work-pair.js';

const DAY = 86_400_000;
/** A multiple of 30 and of 90. */
const START = 20_430;
let n = 0;
let home: Server; let other: Server;
beforeEach(async () => {
  await closeServers();
  terms.days = 30;
  home = await makeServer(`aimeat-unit-sm-a-${process.pid}-${n}`);
  other = await makeServer(`aimeat-unit-sm-b-${process.pid}-${n++}`);
  link(home, other);
  vi.useFakeTimers({ toFake: ['Date'] });
}, 60_000);
afterEach(() => { vi.useRealTimers(); });
afterAll(closeServers);

const row = (here: Server, there: Server, id: string, day: number, owner = 'alice') => here.storage.appendUsageCall([{
  id: `${id}-${here.nodeId}`, ts: new Date(day * DAY + 12 * 3600_000).toISOString(), ownerGhii: `${owner}@${here.nodeId}`, actorGaii: `${owner}@${here.nodeId}`,
  actorKind: 'owner', surface: 'federation', coordinate: `money:aimeat_app_tool_invoke@${there.nodeId}`, appId: '', counterpartyGhii: '', outcome: 'ok',
  reason: '', durationMs: 0, answerChars: 0, chargedUnits: 1000, unit: 'money', currency: 'EUR', entitlementId: '', runId: '',
  meta: { tracking_code: id, direction: here === home ? 'out' : 'in' },
} as UsageCallRecord]);
const both = async (id: string, day: number, owner?: string) => { await row(home, other, id, day, owner); await row(other, home, id, day, owner); };
async function work(day: number): Promise<void> {
  const code = `tc-1766700${String(100_000 + day)}-${String(n).padStart(8, 'a')}`;
  const federation = (side: 'provider' | 'requester', peer: Server) => ({ side, peerNode: peer.nodeId, via: 'peer' as const, agreement: 'agr-1', steps: [] });
  await workRow(home, other, 'requester', code, { federation: federation('requester', other) });
  await workRow(other, home, 'provider', code, { federation: federation('provider', home) });
}
/** The job of both servers in one night. */
const night = async (day: number) => {
  vi.setSystemTime(day * DAY + (2 * 60 + 35) * 60_000);
  await runWorkSettlement(home.deps, Date.now());
  await runWorkSettlement(other.deps, Date.now());
};
const books = async (s: Server) => {
  const l = await listWorkSettlements(s.storage, (s === home ? other : home).nodeId, 1000);
  return { stated: l.settlements.reduce((sum, x) => sum + (x.money?.rows ?? 0), 0), all: l.mismatches, shown: l.mismatches.filter(m => m.reason).map(m => `${m.reason}:${m.tracking_codes!.join('+')}`) };
};

describe('money no statement has, as the operator is shown it', () => {
  it.each([30, 90])('an agreement with a period of %i days: money both servers have is stated and never shown as left out', async days => {
    terms.days = days;
    for (let d = 1; d <= 105; d++) {
      if (d % 5 === 0) await work(START + d);
      if (d === 10) await both('c-1', START + 9);
      await night(START + d);
    }
    expect([(await books(home)).stated, (await books(other)).stated]).toEqual([1, 1]);
    expect((await books(other)).shown).toEqual([]);
  });

  it('a late row is shown although an earlier late row went with its person', async () => {
    for (const s of [home, other]) await person(s, 'bob');
    await both('c-1', START + 27);
    await night(START + 29); await night(START + 30); await night(START + 31);
    expect((await books(home)).stated).toBe(1);
    await both('c-2', START + 28, 'bob');
    await night(START + 32);
    expect((await books(home)).shown).toEqual(['late_rows:c-2']);
    await eraseOwner(home.storage, home.nodeId, 'bob', home.config);
    await both('c-3', START + 29);
    await night(START + 33);
    expect((await books(home)).shown).toContain('late_rows:c-3');
  });

  it('the first nights after an update: the weeks missed before are stated in the rounds that follow, and are not shown as left out', async () => {
    terms.days = 7;
    // A charge each week of nine months, known to both servers, that no settlement stated.
    for (let d = 3; d < 270; d += 7) await both(`c-${d}`, START + d);
    for (let d = 270; d < 282; d++) {
      await work(START + d);
      vi.setSystemTime((START + d) * DAY + (2 * 60 + 35) * 60_000);
      // Both jobs start at the same minute, and both see the work that names the agreement.
      await Promise.all([runWorkSettlement(home.deps, Date.now()), runWorkSettlement(other.deps, Date.now())]);
    }
    expect((await books(other)).stated).toBeGreaterThanOrEqual(38);
    expect((await books(home)).stated).toBe((await books(other)).stated);
    expect((await books(other)).shown).toEqual([]);
  });
});
