/**
 * @file test/unit/prover-fv5-many-late.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Late rows of many short periods that one read finds together, after the nightly read of them failed for some
 *   weeks. Expected (docs/operations/federation.md, Settlement differences): money that came after its period was stated is
 *   shown to the operator once, with its tracking codes. A report that is not kept must not count as shown.
 */
import { it, expect, afterAll, vi } from 'vitest';

vi.mock('../../src/utils/logger.js', () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } }));
vi.mock('../../src/utils/peer-fetch.js', async () => (await import('./federation-work-pair.js')).peerFetchMock());

import type { UsageCallRecord } from '../../src/storage/interface.js';
import { listWorkSettlements, runWorkSettlement } from '../../src/services/federation/work/settlement.js';
import { keepPeriodState } from '../../src/services/federation/work/internal/settlement-records.js';
import { closeServers, link, makeServer, type Server } from './federation-work-pair.js';

const DAY = 86_400_000;
const START = 20_430;
afterAll(async () => { vi.useRealTimers(); await closeServers(); });

it.each([20, 40])('%i periods of one day, each with a late use: each use is shown', async days => {
  await closeServers();
  const home = await makeServer(`aimeat-unit-ml-a-${process.pid}-${days}`);
  const other = await makeServer(`aimeat-unit-ml-b-${process.pid}-${days}`);
  link(home, other);
  vi.useFakeTimers({ toFake: ['Date'] });
  // The length an agreement of one day gave (keepPeriodState is what a round writes from it).
  for (const [s, o] of [[home, other], [other, home]] as const) await keepPeriodState(s.storage, o.nodeId, { days: 1 });
  const both = async (id: string, at: number) => {
    for (const [here, there] of [[home, other], [other, home]] as Array<[Server, Server]>) {
      await here.storage.appendUsageCall([{
        id: `${id}-${here.nodeId}`, ts: new Date(at * DAY).toISOString(), ownerGhii: `alice@${here.nodeId}`, actorGaii: `alice@${here.nodeId}`,
        actorKind: 'owner', surface: 'federation', coordinate: `money:x@${there.nodeId}`, appId: '', counterpartyGhii: '', outcome: 'ok',
        reason: '', durationMs: 0, answerChars: 0, chargedUnits: 1000, unit: 'money', currency: 'EUR', entitlementId: '', runId: '',
        meta: { tracking_code: id, direction: here === home ? 'out' : 'in' },
      } as UsageCallRecord]);
    }
  };
  const real = other.storage.listFederationMoneyCalls.bind(other.storage);
  for (let d = 0; d <= days + 3; d++) {
    vi.setSystemTime((START + d) * DAY + (2 * 60 + 35) * 60_000);
    if (d >= 3 && d - 3 < days) await both(`late-${d - 3}`, START + d - 3 + 0.6);
    await runWorkSettlement(home.deps, Date.now());
    // The job of this server cannot read the rows of that server, until the last night.
    const read = vi.spyOn(other.storage, 'listFederationMoneyCalls').mockImplementation(async q => {
      if (q.node && d < days + 3) throw new Error('the database is away');
      return real(q);
    });
    await runWorkSettlement(other.deps, Date.now());
    read.mockRestore();
    if (d < days) await both(`c-${d}`, START + d + 0.5);
  }
  vi.setSystemTime((START + days + 4) * DAY + (2 * 60 + 35) * 60_000);
  await runWorkSettlement(other.deps, Date.now());
  const l = await listWorkSettlements(other.storage, home.nodeId, 1000);
  expect(l.settlements.length).toBe(days);
  const shown = new Set(l.mismatches.filter(m => m.reason === 'late_rows').flatMap(m => m.tracking_codes ?? []));
  expect(Array.from({ length: days }, (_, i) => `late-${i}`).filter(c => !shown.has(c)), 'late uses that no report has').toEqual([]);
}, 120_000);
