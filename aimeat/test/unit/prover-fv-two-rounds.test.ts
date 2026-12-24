/**
 * @file test/unit/prover-fv-two-rounds.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two rounds of the settlement job run beside each other (two processes, or "Run now" beside the cron fire).
 *   Expected (settlement.ts, A LOST ACKNOWLEDGEMENT): a proposal waits until ITS answer comes, so what the other
 *   server settled is settled here in a later round. The proposing server is on the database under test.
 */
import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest';

vi.mock('../../src/utils/logger.js', () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } }));
/** After the other server answered call `n`: wait, or lose the answer. */
const net2 = vi.hoisted(() => ({ calls: 0, after: null as null | ((n: number) => Promise<'lost' | undefined>) }));
vi.mock('../../src/utils/peer-fetch.js', async () => {
  const real = (await import('./federation-work-pair.js')).peerFetchMock() as { peerFetch: (u: string, i?: RequestInit) => Promise<unknown> };
  return { ...real, peerFetch: async (u: string, i?: RequestInit) => {
    const n = ++net2.calls;
    const out = await real.peerFetch(u, i);
    return await net2.after?.(n) === 'lost' ? { ok: false, reason: 'unreachable', message: 'the answer was lost' } : out;
  } };
});

import { listWorkSettlements, proposeSettlement } from '../../src/services/federation/work/settlement.js';
import { closeServers, link, makeServer, net, workRow, type Server } from './federation-work-pair.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';

requirePostgresWhenAsked('prover-fv-two-rounds');
const PG_URL = process.env.DATABASE_URL;
const RUN = Math.random().toString(16).slice(2, 8).padEnd(6, '0');
let n = 0;

describe.each(['sqlite', ...(PG_URL ? ['postgres-kysely'] : [])] as const)('two settlement rounds at once, proposer on %s', provider => {
  let a: Server; let b: Server;
  beforeEach(async () => {
    await closeServers();
    net2.calls = 0; net2.after = null;
    a = await makeServer(`aimeat-unit-2r-a-${RUN}${n}`, {}, provider === 'postgres-kysely' ? PG_URL : undefined);
    b = await makeServer(`aimeat-unit-2r-b-${RUN}${n++}`);
    link(a, b);
  }, 60_000);
  afterAll(closeServers);

  it('use: one round alone recovers from the same lost answer', async () => {
    const code = (k: number) => `tc-17664000000${20 + k}-${RUN}${n}0`.slice(0, 26);
    const [good, bad] = [code(1), code(2)];
    for (const c of [good, bad]) await workRow(a, b, 'requester', c);
    await workRow(b, a, 'provider', good);
    await workRow(b, a, 'provider', bad, { cost: { toll: 4, networkFee: 0, total: 4, inEscrow: 0 } });
    net2.after = async call => (call === 2 ? 'lost' : undefined);
    expect(await proposeSettlement(a.deps, b.nodeId)).toBe('unreachable');
    for (let i = 0; i < 3; i++) await proposeSettlement(a.deps, b.nodeId);
    const there = (await b.storage.getWork(good))?.federation?.settlement;
    expect(there).toBeTruthy();
    expect((await a.storage.getWork(good))?.federation?.settlement).toBe(there);
  });

  it('what the other server settled is settled here too, after the answer of the second proposal was lost', async () => {
    const code = (k: number) => `tc-17664000000${10 + k}-${RUN}${n}0`.slice(0, 26);
    const [good, bad] = [code(1), code(2)];
    for (const c of [good, bad]) await workRow(a, b, 'requester', c);
    await workRow(b, a, 'provider', good);
    await workRow(b, a, 'provider', bad, { cost: { toll: 4, networkFee: 0, total: 4, inEscrow: 0 } });

    let release!: () => void;
    const late = new Promise<void>(r => { release = r; });
    let secondOut!: () => void;
    const secondSettledThere = new Promise<void>(r => { secondOut = r; });
    let loseSecond!: () => void;
    const lose = new Promise<void>(r => { loseSecond = r; });
    net2.after = async call => {
      if (call === 2) await late;                                              // round 2: the answer about the first proposal is slow
      if (call === 3) { secondOut(); await lose; return 'lost'; }              // round 1: the second proposal is settled there, its answer lost
      return undefined;
    };
    const letGo = net.hold(b.nodeId);
    const rounds = [proposeSettlement(a.deps, b.nodeId), proposeSettlement(a.deps, b.nodeId)];
    await vi.waitFor(() => expect(net.seen).toHaveLength(2), { timeout: 10_000 });
    expect(net.seen[0]!.step.tracking_code, 'both rounds send the one waiting proposal').toBe(net.seen[1]!.step.tracking_code);
    letGo();
    await secondSettledThere;
    const there = (await b.storage.getWork(good))?.federation?.settlement;
    expect(there, 'settled at the other server').toBeTruthy();
    release();
    // Round 2 ends, or waits behind round 1.
    await Promise.race(rounds);
    loseSecond();
    await Promise.all(rounds);
    net2.after = null;

    // The network works again: the next nights.
    for (let i = 0; i < 3; i++) await proposeSettlement(a.deps, b.nodeId);
    expect((await a.storage.getWork(good))?.federation?.settlement, 'the proposing server has the same settlement').toBe(there);
    expect((await listWorkSettlements(a.storage, b.nodeId)).settlements.map(s => s.id)).toEqual((await listWorkSettlements(b.storage, a.nodeId)).settlements.map(s => s.id));
  });
});
