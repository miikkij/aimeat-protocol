/**
 * @file test/unit/prover-fv3-shown-twice.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two rounds of the settlement job run at once on the answering server (two processes, or "Run now" beside
 *   the cron fire). Expected (settlement-statements.ts noteNotStated: "Each period is shown once"): the operator sees
 *   the money the other server states nothing about one time. The answering server is on the database under test.
 */
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest';

vi.mock('../../src/utils/logger.js', () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } }));
vi.mock('../../src/utils/peer-fetch.js', async () => (await import('./federation-work-pair.js')).peerFetchMock());

import type { UsageCallRecord } from '../../src/storage/interface.js';
import { listWorkSettlements, runWorkSettlement } from '../../src/services/federation/work/settlement.js';
import { closeServers, link, makeServer, type Server } from './federation-work-pair.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';

requirePostgresWhenAsked('prover-fv3-shown-twice');
const PG_URL = process.env.DATABASE_URL;
const RUN = Math.random().toString(16).slice(2, 8).padEnd(6, '0');
const DAY = 86_400_000;
const START = 20_430;
let n = 0;

describe.each(['sqlite', ...(PG_URL ? ['postgres-kysely'] : [])] as const)('two rounds at once, the answering server on %s', provider => {
  let home: Server; let other: Server;
  beforeEach(async () => {
    await closeServers();
    home = await makeServer(`aimeat-unit-st-a-${RUN}${n}`);
    other = await makeServer(`aimeat-unit-st-b-${RUN}${n++}`, {}, provider === 'postgres-kysely' ? PG_URL : undefined);
    link(home, other);
    await other.storage.deleteMemory('federation-settlement', 'round.last');
    vi.useFakeTimers({ toFake: ['Date'] });
  }, 60_000);
  afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });
  afterAll(closeServers);

  const round = () => runWorkSettlement(other.deps, Date.now());
  it.each([1, 2])('%i at once: the period is shown one time', async rounds => {
    vi.setSystemTime((START + 1) * DAY);
    await round();
    await other.storage.appendUsageCall([{
      id: `c-1-${other.nodeId}`, ts: new Date((START + 5) * DAY).toISOString(), ownerGhii: `alice@${other.nodeId}`, actorGaii: `alice@${other.nodeId}`,
      actorKind: 'owner', surface: 'federation', coordinate: `money:aimeat_app_tool_invoke@${home.nodeId}`, appId: '', counterpartyGhii: '', outcome: 'ok',
      reason: '', durationMs: 0, answerChars: 0, chargedUnits: 1000, unit: 'money', currency: 'EUR', entitlementId: '', runId: '', meta: { tracking_code: 'c-1', direction: 'in' },
    } as UsageCallRecord]);
    vi.setSystemTime((START + 42) * DAY);
    // Each round has read what was shown before the first one writes; a round that writes nothing is not waited for.
    let waiting = 0;
    let go!: () => void;
    const all = new Promise<void>(r => { go = r; });
    const real = other.storage.transaction.bind(other.storage);
    vi.spyOn(other.storage, 'transaction').mockImplementation((async (work: () => Promise<unknown>) => {
      // A write of one record has a transaction of its own; it goes on.
      if (new Error().stack!.includes('setMemoryIfVersion')) return real(work as never);
      if (++waiting >= rounds) go();
      await Promise.race([all, new Promise(r => { setTimeout(r, 1500); })]);
      return real(work as never);
    }) as never);
    await Promise.all(Array.from({ length: rounds }, round));
    const shown = (await listWorkSettlements(other.storage, home.nodeId)).mismatches.map(m => `${m.reason}:${m.tracking_codes!.join('+')}`);
    expect(shown).toEqual(['not_stated:c-1']);
  }, 60_000);
});
