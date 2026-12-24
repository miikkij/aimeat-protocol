/**
 * @file test/unit/prover-fv2-lost-answer-money.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The answer to a proposal with a money statement is lost, and the next round sends the same proposal
 *   again. Expected (settlement.ts, A LOST ACKNOWLEDGEMENT: "the same settlement again ... the same body is
 *   acknowledged again"): both servers keep the one settlement. The proposing server is on the database under test:
 *   PostgreSQL gives the keys of a stored object back in another order than they were written in.
 */
import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest';

vi.mock('../../src/utils/logger.js', () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } }));
vi.mock('../../src/utils/peer-fetch.js', async () => (await import('./federation-work-pair.js')).peerFetchMock());

import type { UsageCallRecord } from '../../src/storage/interface.js';
import { listWorkSettlements, periodOf, proposeSettlement } from '../../src/services/federation/work/settlement.js';
import { closeServers, link, makeServer, net, workRow, type Server } from './federation-work-pair.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';

requirePostgresWhenAsked('prover-fv2-lost-answer-money');
const PG_URL = process.env.DATABASE_URL;
const RUN = Math.random().toString(16).slice(2, 8).padEnd(6, '0');
let n = 0;

describe.each(['sqlite', ...(PG_URL ? ['postgres-kysely'] : [])] as const)('a lost answer, proposer on %s', provider => {
  let a: Server; let b: Server;
  beforeEach(async () => {
    await closeServers();
    a = await makeServer(`aimeat-unit-lm-a-${RUN}${n}`, {}, provider === 'postgres-kysely' ? PG_URL : undefined);
    b = await makeServer(`aimeat-unit-lm-b-${RUN}${n++}`);
    link(a, b);
  }, 60_000);
  afterAll(closeServers);

  const charge = (s: Server, other: Server, out: boolean, ts: string): UsageCallRecord => ({
    id: `m-${s.nodeId}`, ts, ownerGhii: `alice@${s.nodeId}`, actorGaii: `alice@${s.nodeId}`, actorKind: 'owner', surface: 'federation',
    coordinate: `money:aimeat_app_tool_invoke@${other.nodeId}`, appId: '', counterpartyGhii: '', outcome: 'ok', reason: '', durationMs: 0, answerChars: 0,
    chargedUnits: 5_000_000, unit: 'money', currency: 'EUR', entitlementId: '', runId: '', meta: { request_id: 'm-1', direction: out ? 'out' : 'in' },
  } as UsageCallRecord);

  it.each([['work only', false], ['work and a money statement', true]])('%s: both servers keep the same settlement', async (_name, money) => {
    const code = `tc-17669900000${10 + n}-${RUN}ee`;
    await workRow(a, b, 'requester', code);
    await workRow(b, a, 'provider', code);
    if (money) {
      const ts = new Date(Date.parse(periodOf(30).previousStart) + 3600_000).toISOString();
      await a.storage.appendUsageCall([charge(a, b, true, ts)]);
      await b.storage.appendUsageCall([charge(b, a, false, ts)]);
    }
    net.lose.add(b.nodeId);
    expect(await proposeSettlement(a.deps, b.nodeId)).toBe('unreachable');
    net.lose.clear();
    for (let i = 0; i < 3; i++) await proposeSettlement(a.deps, b.nodeId);

    const there = (await b.storage.getWork(code))?.federation?.settlement;
    expect(there).toBeTruthy();
    expect((await a.storage.getWork(code))?.federation?.settlement, 'the work is settled at the proposer too').toBe(there);
    const ids = async (s: Server, other: Server) => (await listWorkSettlements(s.storage, other.nodeId)).settlements.map(x => x.id);
    expect(await ids(a, b)).toEqual(await ids(b, a));
  });
});
