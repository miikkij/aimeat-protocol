/**
 * @file test/unit/prover-fv4-lock-order.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The answering server on PostgreSQL shows a late row in its own round while the other server's proposal
 *   arrives. The report writes the record of periods and then the month (noteLateRows), the proposal the month and then
 *   the record of periods (receiveSettlement). Expected (settlement.ts inOrder: two transactions never wait for each other's row): both finish.
 * @usage node --env-file=.env.test.postgres-kysely node_modules/vitest/vitest.mjs run <this file>
 */
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest';

const errors = vi.hoisted(() => [] as string[]);
vi.mock('../../src/utils/logger.js', () => ({ logger: { warn: vi.fn(), info: vi.fn(), debug: vi.fn(), error: (m: string, d?: { peer?: string; error?: string }) => { errors.push(`${d?.peer} ${m}: ${d?.error ?? ''}`); } } }));
vi.mock('../../src/utils/peer-fetch.js', async () => (await import('./federation-work-pair.js')).peerFetchMock());

import type { MemoryRecord, UsageCallRecord } from '../../src/storage/interface.js';
import { listWorkSettlements, proposeSettlement, runWorkSettlement } from '../../src/services/federation/work/settlement.js';
import { closeServers, link, makeServer, type Server } from './federation-work-pair.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';

requirePostgresWhenAsked('prover-fv4-lock-order');
const PG_URL = process.env.DATABASE_URL;
const DAY = 86_400_000;
const END = 20_460;

describe.skipIf(!PG_URL)('a late row is shown while a proposal arrives, on postgres-kysely', () => {
  let home: Server; let other: Server;
  beforeEach(async () => {
    const tag = Math.random().toString(16).slice(2, 10);
    home = await makeServer(`aimeat-unit-lo-a-${tag}`);
    other = await makeServer(`aimeat-unit-lo-b-${tag}`, {}, PG_URL);
    link(home, other);
    await other.storage.deleteMemory('federation-settlement', 'round.last');
    vi.useFakeTimers({ toFake: ['Date'] });
  }, 60_000);
  afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });
  afterAll(closeServers);

  const row = (here: Server, there: Server, id: string, day: number) => here.storage.appendUsageCall([{
    id: `${id}-${here.nodeId}`, ts: new Date(day * DAY + 12 * 3600_000).toISOString(), ownerGhii: `alice@${here.nodeId}`, actorGaii: `alice@${here.nodeId}`,
    actorKind: 'owner', surface: 'federation', coordinate: `money:aimeat_app_tool_invoke@${there.nodeId}`, appId: '', counterpartyGhii: '', outcome: 'ok',
    reason: '', durationMs: 0, answerChars: 0, chargedUnits: 1000, unit: 'money', currency: 'EUR', entitlementId: '', runId: '',
    meta: { tracking_code: id, direction: here === home ? 'out' : 'in' },
  } as UsageCallRecord]);
  const both = async (id: string, day: number) => { await row(home, other, id, day); await row(other, home, id, day); };

  it.each(['report', 'proposal'] as const)('both are kept that night, the %s a moment ahead', async ahead => {
    const at = (d: number) => vi.setSystemTime((END + d) * DAY + (2 * 60 + 35) * 60_000);
    await both('c-1', END - 3);
    for (const d of [0, 1]) { at(d); await runWorkSettlement(home.deps, Date.now()); await runWorkSettlement(other.deps, Date.now()); }
    // This server was stopped until the next period ended (round.last below), and a row of the first period came meanwhile.
    at(29); await runWorkSettlement(other.deps, Date.now());
    await both('c-2', END + 5);
    at(30);
    await other.storage.setMemory({ ...(await other.storage.getMemory('federation-settlement', 'round.last'))!, value: { at: new Date((END + 1) * DAY).toISOString(), first: new Date((END + 1) * DAY).toISOString() } });
    await both('c-3', END - 1);
    // Each of the two transactions has made its first write before either makes its second.
    let first = 0; let go!: () => void;
    const all = new Promise<void>(r => { go = r; });
    const real = other.storage.setMemoryIfVersion.bind(other.storage);
    const make = other.storage.createMemoryIfAbsent.bind(other.storage);
    const met = async (rec: MemoryRecord) => {
      const late = rec.key.startsWith('stated.') && JSON.stringify(rec.value).includes('"late"');
      const month = rec.key.startsWith('work.aimeat') && JSON.stringify(rec.value).includes('c-2');
      if (first < 2 && (late || month)) { if (++first === 2) go(); await Promise.race([all, new Promise(r => { setTimeout(r, 3000); })]); if (late !== (ahead === 'report')) await new Promise(r => { setTimeout(r, 300); }); }
    };
    vi.spyOn(other.storage, 'setMemoryIfVersion').mockImplementation(async (rec, v) => { const ok = await real(rec, v); if (ok) await met(rec); return ok; });
    vi.spyOn(other.storage, 'createMemoryIfAbsent').mockImplementation(async rec => { const ok = await make(rec); if (ok) await met(rec); return ok; });
    errors.length = 0;
    const [proposed] = await Promise.all([proposeSettlement(home.deps, other.nodeId, Date.now()).catch((e: Error) => e.message), runWorkSettlement(other.deps, Date.now())]);
    const there = await listWorkSettlements(other.storage, home.nodeId, 1000);
    vi.restoreAllMocks();
    // The nights after it: what that night did not keep must come now.
    for (const d of [31, 32]) { at(d); await runWorkSettlement(home.deps, Date.now()); await runWorkSettlement(other.deps, Date.now()); }
    const later = await listWorkSettlements(other.storage, home.nodeId, 1000);
    expect.soft({ statements: later.settlements.length, shown: later.mismatches.map(m => m.reason) }, 'two nights later').toEqual({ statements: 2, shown: ['late_rows'] });
    expect({ proposed, statements: there.settlements.length, shown: there.mismatches.map(m => m.reason), errors: errors.filter(e => e.startsWith(home.nodeId)) })
      .toEqual({ proposed: 'settled', statements: 2, shown: ['late_rows'], errors: [] });
  }, 60_000);
});
