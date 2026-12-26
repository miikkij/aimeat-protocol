/**
 * @file test/unit/prover-fv6-newest.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The newest difference with a server when the month's record already has 31 periods whose differences name money.
 *   Expected (openapi.yaml, `work_settlements`): the newest difference with each server is always listed.
 */
import { it, expect, afterEach, afterAll, vi } from 'vitest';

vi.mock('../../src/utils/logger.js', () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } }));
vi.mock('../../src/utils/peer-fetch.js', async () => (await import('./federation-work-pair.js')).peerFetchMock());

import type { UsageCallRecord } from '../../src/storage/interface.js';
import { listWorkSettlements, runWorkSettlement } from '../../src/services/federation/work/settlement.js';
import { keepPeriodState } from '../../src/services/federation/work/internal/settlement-records.js';
import { closeServers, link, makeServer, net, workRow, type Server } from './federation-work-pair.js';

const DAY = 86_400_000;
/** 2026-01-08 */
const NOW = 20_461;
afterEach(() => { vi.useRealTimers(); });
afterAll(closeServers);

it.each([20, 31, 35])('%i periods of one day whose statements were refused, all corrected but the work item', async periods => {
  await closeServers();
  const home = await makeServer(`aimeat-unit-nw-a-${process.pid}-${periods}`);
  const other = await makeServer(`aimeat-unit-nw-b-${process.pid}-${periods}`);
  link(home, other);
  vi.useFakeTimers({ toFake: ['Date'] });
  for (const [s, o] of [[home, other], [other, home]] as const) await keepPeriodState(s.storage, o.nodeId, { days: 1 });
  const row = (here: Server, there: Server, id: string, at: number) => here.storage.appendUsageCall([{
    id: `${id}-${here.nodeId}`, ts: new Date(at * DAY).toISOString(), ownerGhii: `alice@${here.nodeId}`, actorGaii: `alice@${here.nodeId}`,
    actorKind: 'owner', surface: 'federation', coordinate: `money:x@${there.nodeId}`, appId: '', counterpartyGhii: '', outcome: 'ok',
    reason: '', durationMs: 0, answerChars: 0, chargedUnits: 1000, unit: 'money', currency: 'EUR', entitlementId: '', runId: '',
    meta: { tracking_code: id, direction: here === home ? 'out' : 'in' },
  } as UsageCallRecord]);
  const night = async (day: number) => {
    vi.setSystemTime(day * DAY + (2 * 60 + 35) * 60_000);
    await runWorkSettlement(home.deps, Date.now());
    await runWorkSettlement(other.deps, Date.now());
  };
  for (let p = 1; p <= periods; p++) {
    await row(home, other, `c-${p}`, NOW - p - 0.5);
    await row(other, home, `c-${p}`, NOW - p - 0.5);
    await row(other, home, `d-${p}`, NOW - p - 0.4);
  }
  // The first rounds after the two were linked state the old periods, eight a round; each is refused.
  let day = NOW;
  for (; day < NOW + 5; day++) await night(day);
  // The home corrects its books: every period is stated.
  for (let p = 1; p <= periods; p++) await row(home, other, `d-${p}`, NOW - p - 0.4);
  for (; day < NOW + 5 + periods + 2 && (await listWorkSettlements(other.storage)).settlements.length < periods && day < NOW + 21; day++) await night(day);
  // A work item whose toll is not the same on the two servers.
  await workRow(home, other, 'requester', 'tc-1', { cost: { toll: 12, networkFee: 0, total: 12, inEscrow: 0 } });
  await workRow(other, home, 'provider', 'tc-1');
  await night(day);
  const items = net.seen.filter(s => s.step.settlement?.items.length);
  expect(items.length, 'the item was proposed').toBeGreaterThan(0);
  const list = await listWorkSettlements(other.storage, undefined, 30);
  expect(list.mismatches.flatMap(m => m.tracking_codes ?? []), `the difference of ${new Date(day * DAY).toISOString().slice(0, 10)} is listed`).toContain('tc-1');
}, 120_000);
