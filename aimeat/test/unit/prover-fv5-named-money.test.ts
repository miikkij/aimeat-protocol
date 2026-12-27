/**
 * @file test/unit/prover-fv5-named-money.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Money that a refused statement's difference names, in the list the operator gets. Expected (openapi.yaml,
 *   `work_settlements`): a use that a LISTED difference counts is not in a `not_stated` row too, and the other uses of a
 *   refused period are. So each use that no settlement states is counted in one of the two, once.
 */
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest';

vi.mock('../../src/utils/logger.js', () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } }));
vi.mock('../../src/utils/peer-fetch.js', async () => (await import('./federation-work-pair.js')).peerFetchMock());

import type { UsageCallRecord } from '../../src/storage/interface.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { listWorkSettlements, runWorkSettlement } from '../../src/services/federation/work/settlement.js';
import { closeServers, link, makeServer, person, type Server } from './federation-work-pair.js';

const DAY = 86_400_000;
/** A period of 30 days ends at the start of this day. */
const END = 20_460;
/** What services/federation-admin/overview.ts asks for: the only list an operator gets. */
const OVERVIEW = 30;
let n = 0;
let home: Server; let other: Server;
beforeEach(async () => {
  await closeServers();
  home = await makeServer(`aimeat-unit-nm-a-${process.pid}-${n}`);
  other = await makeServer(`aimeat-unit-nm-b-${process.pid}-${n++}`);
  link(home, other);
  vi.useFakeTimers({ toFake: ['Date'] });
}, 60_000);
afterEach(() => { vi.useRealTimers(); });
afterAll(closeServers);

const row = (here: Server, there: Server, id: string, at: number, owner = 'alice') => here.storage.appendUsageCall([{
  id: `${id}-${here.nodeId}`, ts: new Date(at * DAY).toISOString(), ownerGhii: `${owner}@${here.nodeId}`, actorGaii: `${owner}@${here.nodeId}`,
  actorKind: 'owner', surface: 'federation', coordinate: `money:aimeat_app_tool_invoke@${there.nodeId}`, appId: '', counterpartyGhii: '', outcome: 'ok',
  reason: '', durationMs: 0, answerChars: 0, chargedUnits: 1000, unit: 'money', currency: 'EUR', entitlementId: '', runId: '',
  meta: { tracking_code: id, direction: here === home ? 'out' : 'in' },
} as UsageCallRecord]);
const night = async (day: number) => {
  vi.setSystemTime(day * DAY + (2 * 60 + 35) * 60_000);
  await runWorkSettlement(home.deps, Date.now());
  await runWorkSettlement(other.deps, Date.now());
};
const listed = async () => (await listWorkSettlements(other.storage, undefined, OVERVIEW)).mismatches;

describe('money that no settlement states, on the server that answers', () => {
  it.each([40, 60])('%i uses in a period, the other server lacks the last one: each use is counted once', async uses => {
    await night(END - 29);
    for (let i = 1; i <= uses; i++) {
      const at = END - 25 + i * 0.3;
      await row(other, home, `c-${i}`, at);
      if (i < uses) await row(home, other, `c-${i}`, at);
    }
    for (let d = 0; d <= 12; d++) await night(END + d);
    const all = await listed();
    expect((await listWorkSettlements(other.storage)).settlements).toEqual([]);
    const difference = all.find(m => !m.reason)!;
    expect(difference).toMatchObject({ differing: 1, tracking_codes: [`c-${uses}`] });
    expect(all.filter(m => m.reason).map(m => m.differing), `the difference counts c-${uses}`).toEqual([uses - 1]);
  });

  it('a use that a past difference named is still listed when later differences take the places of the list', async () => {
    await person(home, 'bob');
    await night(END - 29);
    // c-1 is known here only. The home has another use of that period, so it proposes, and this server refuses and names c-1.
    await row(other, home, 'c-1', END - 5);
    await row(home, other, 'c-2', END - 6, 'bob');
    await night(END);
    expect((await listed()).map(m => m.tracking_codes)).toEqual([['c-1']]);
    // The account behind c-2 is erased at the home: it has no money of that period and proposes it no more.
    await eraseOwner(home.storage, home.nodeId, 'bob', home.config);
    for (let d = 1; d < 12; d++) await night(END + d);
    expect((await listed()).flatMap(m => m.tracking_codes ?? [])).toContain('c-1');
    // The next period has a use that only the home knows, so its statement is refused each night until someone corrects it.
    await row(home, other, 'c-3', END + 15);
    for (let d = 30; d < 75; d++) await night(END + d);
    const all = await listed();
    expect(all.length).toBe(OVERVIEW);
    expect(all.flatMap(m => m.tracking_codes ?? []), 'c-1 is in no settlement, so the operator is shown it').toContain('c-1');
  }, 60_000);
});
