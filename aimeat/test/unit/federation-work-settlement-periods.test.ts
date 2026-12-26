/**
 * @file test/unit/federation-work-settlement-periods.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which money periods two servers state, and what an erasure leaves of a step that arrives after it, on
 *   both databases (security review portion 47): the periods follow each other with no gap and no overlap when the
 *   length changes, and go back a bounded time; a period that differs does not hold the later ones; a period with
 *   many rows is cut into days; a server of an earlier version, which takes only the period that ended last, still
 *   gets its statement; the answering server refuses a period that has not ended, is too old or is stated in part; a
 *   signed step with the words of an erased person is not stored on the row, and every other step is.
 * @usage cd aimeat && pnpm exec vitest run test/unit/federation-work-settlement-periods.test.ts
 *   PostgreSQL: node --env-file=.env.test.postgres-kysely node_modules/vitest/vitest.mjs run <this file>
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (prover round 1 on F-996a1caa48 and F-1a18e09b81).
 */
import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest';

vi.mock('../../src/utils/logger.js', () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } }));
vi.mock('../../src/utils/peer-fetch.js', async () => (await import('./federation-work-pair.js')).peerFetchMock());

import type { UsageCallRecord } from '../../src/storage/interface.js';
import type { SettlementBody } from '../../src/services/federation/work/wire.js';
import { listWorkSettlements, periodOf, proposeSettlement, receiveSettlement } from '../../src/services/federation/work/settlement.js';
import { StatementPlan, openPeriods } from '../../src/services/federation/work/internal/settlement-statements.js';
import { closeServers, link, makeServer, net, signedStep, workRow, type Server } from './federation-work-pair.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';

requirePostgresWhenAsked('federation-work-settlement-periods');
const PG_URL = process.env.DATABASE_URL;
const RUN = Math.random().toString(16).slice(2, 8).padEnd(6, '0');
const DAY = 86_400_000;
const today = Math.floor(Date.now() / DAY);
const iso = (day: number) => new Date(day * DAY).toISOString();
let n = 0;
const tc = () => `tc-1766000000${String(100 + n++)}-${RUN}cc`;

describe('openPeriods: the periods still to be stated', () => {
  const NOW = 20_500 * DAY + 3 * 3600_000;
  const days = (p: { start: string; end: string }) => [Date.parse(p.start) / DAY, Date.parse(p.end) / DAY];

  it('follow each other from the last stated one, whatever the length was before', () => {
    const stated = { periods: [{ start: iso(20_460), end: iso(20_474), id: 'st-1' }], clear_until: iso(20_460) };
    expect(openPeriods(stated, 7, NOW).map(days)).toEqual([[20_474, 20_481], [20_481, 20_488], [20_488, 20_495]]);
    // The period of 30 days that would hold the last one has not ended.
    expect(openPeriods(stated, 30, NOW)).toEqual([]);
  });

  it('fill a gap before a stated one with a shorter piece, never over it', () => {
    const stated = { periods: [{ start: iso(20_470), end: iso(20_480), id: 'st-1' }], clear_until: iso(20_455) };
    expect(openPeriods(stated, 10, NOW).map(days)).toEqual([[20_455, 20_465], [20_465, 20_470], [20_480, 20_490], [20_490, 20_500]]);
  });

  it('go back 366 days at the most, and start as a server of an earlier version counts them', () => {
    const all = openPeriods({ periods: [] }, 30, NOW).map(days);
    expect(all[0]![1]).toBeGreaterThan(20_500 - 366);
    expect(all[0]![0]).toBeLessThanOrEqual(20_500 - 366);
    expect(all.every(([from]) => from! % 30 === 0)).toBe(true);
    expect(all.at(-1)).toEqual([20_460, 20_490]);
  });
});

describe.each(['sqlite', ...(PG_URL ? ['postgres-kysely'] : [])] as const)('money periods, the answering server on %s', provider => {
  let a: Server; let b: Server;
  let pairs = 0;
  beforeEach(async () => {
    await closeServers();
    const tag = `${RUN}-${provider.slice(0, 2)}${pairs++}`;
    a = await makeServer(`aimeat-unit-sp-a-${tag}`);
    b = await makeServer(`aimeat-unit-sp-b-${tag}`, {}, provider === 'postgres-kysely' ? PG_URL : undefined);
    link(a, b);
  }, 60_000);
  afterAll(closeServers);

  const charge = (s: Server, other: Server, request: string, out: boolean, day: number): UsageCallRecord => ({
    id: `${request}-${s.nodeId}`, ts: new Date(day * DAY + 12 * 3600_000).toISOString(), ownerGhii: `alice@${s.nodeId}`, actorGaii: `alice@${s.nodeId}`,
    actorKind: 'owner', surface: 'federation', coordinate: `money:aimeat_app_tool_invoke@${other.nodeId}`, appId: '', counterpartyGhii: '', outcome: 'ok',
    reason: '', durationMs: 0, answerChars: 0, chargedUnits: 1, unit: 'money', currency: 'EUR', entitlementId: '', runId: '',
    meta: { request_id: request, direction: out ? 'out' : 'in' },
  } as UsageCallRecord);
  const both = async (request: string, day: number) => {
    await a.storage.appendUsageCall([charge(a, b, request, true, day)]);
    await b.storage.appendUsageCall([charge(b, a, request, false, day)]);
  };
  const shared = async (): Promise<string> => {
    const code = tc();
    await workRow(a, b, 'requester', code);
    await workRow(b, a, 'provider', code);
    return code;
  };
  const spans = async (s: Server) => (await listWorkSettlements(s.storage, s === a ? b.nodeId : a.nodeId)).settlements.filter(x => x.money)
    .map(x => ({ start: x.money!.period_start, end: x.money!.period_end, rows: x.money!.rows })).sort((x, y) => x.start.localeCompare(y.start));
  const last = periodOf(30);
  const older = { start: iso(Date.parse(last.previousStart) / DAY - 30), end: last.previousStart };
  const dayIn = (p: { start: string }) => Date.parse(p.start) / DAY + 3;

  it('every period that was missed is stated in one round, oldest first, and the items with the first', async () => {
    const code = await shared();
    await both('r-1', dayIn(older));
    await both('r-2', dayIn({ start: last.previousStart }));
    expect(await proposeSettlement(a.deps, b.nodeId)).toBe('settled');
    expect(await spans(b)).toEqual([{ ...older, rows: 1 }, { start: last.previousStart, end: last.start, rows: 1 }]);
    expect(await spans(a)).toEqual(await spans(b));
    expect((await b.storage.getWork(code))?.federation?.settlement).toBeTruthy();
    expect(net.seen[0]!.step.settlement!.items).toHaveLength(1);
    expect(await proposeSettlement(a.deps, b.nodeId)).toBe('nothing');
  });

  it('a period that differs does not hold the later one, and is stated once the books agree', async () => {
    await a.storage.appendUsageCall([charge(a, b, 'r-1', true, dayIn(older))]);
    await both('r-2', dayIn({ start: last.previousStart }));
    await proposeSettlement(a.deps, b.nodeId);
    expect((await spans(b)).map(s => s.start)).toEqual([last.previousStart]);
    await b.storage.appendUsageCall([charge(b, a, 'r-1', false, dayIn(older))]);
    await proposeSettlement(a.deps, b.nodeId);
    expect((await spans(b)).map(s => s.start)).toEqual([older.start, last.previousStart]);
    expect(await spans(a)).toEqual(await spans(b));
  });

  it('a server of an earlier version gets the period it names, the work settles, and nothing is stated twice', async () => {
    const code = await shared();
    await both('r-1', dayIn(older));
    await both('r-2', dayIn({ start: last.previousStart }));
    // Before 2026-12-23: only the period that ended last by its own count, and that is asked before any item is read.
    net.instead.set(b.nodeId, step => (step.settlement?.money && step.settlement.money.period_start !== last.previousStart
      ? { status: 409, body: { success: false, error: { code: 'SETTLEMENT_DIFFERS', message: 'another period', details: { period_start: last.previousStart, period_end: last.start } } } }
      : null));
    expect(await proposeSettlement(a.deps, b.nodeId)).toBe('settled');
    expect((await b.storage.getWork(code))?.federation?.settlement).toBeTruthy();
    expect((await spans(b)).map(s => s.start)).toEqual([last.previousStart]);
    await proposeSettlement(a.deps, b.nodeId);
    expect(await spans(b)).toHaveLength(1);
    // The other server is updated: the period it did not take is stated.
    net.instead.clear();
    await proposeSettlement(a.deps, b.nodeId);
    expect((await spans(b)).map(s => s.start)).toEqual([older.start, last.previousStart]);
    expect(await spans(a)).toEqual(await spans(b));
  });

  it('a period with more rows than one step carries is cut into whole days that follow each other', async () => {
    const first = Date.parse(last.previousStart) / DAY;
    for (const d of [2, 3, 9]) await both(`r-${d}`, first + d);
    // Room for one row of this size.
    const plan = new StatementPlan(a.storage, b.nodeId, Date.now(), 500, async () => undefined);
    const cut = [];
    for (let s = await plan.next(); s; s = await plan.next()) { cut.push(s); await plan.refused(s.period_start); }
    expect(cut.map(s => s.rows.map(r => r.id))).toEqual([['r-2'], ['r-3'], ['r-9']]);
    expect(cut[0]!.period_start).toBe(last.previousStart);
    expect(cut[1]!.period_start).toBe(cut[0]!.period_end);
    expect(cut[2]!.period_start).toBe(cut[1]!.period_end);
    expect(cut[2]!.period_end).toBe(last.start);
  });

  it('refuses a period that has not ended, is no whole days, is too old, or is stated in part', async () => {
    await both('r-1', today);
    const money = (start: string, end: string): SettlementBody => ({ items: [], net: 0, money: { period_start: start, period_end: end, rows: [{ id: 'r-1', owed_by: 'from', amount: 1, currency: 'EUR' }], net: { EUR: -1 } } });
    const ask = async (body: SettlementBody) => {
      const { signed, step } = await signedStep(a, { step: 'settlement', tracking_code: `st-2026-12-20-${RUN}${String(100000 + n++)}`, to_node: b.nodeId, settlement: body });
      const out = await receiveSettlement(b.deps, a.nodeId, step, signed);
      return { status: out.status, message: (out.body as { error?: { message: string } }).error?.message ?? '' };
    };
    expect(await ask(money(iso(today), iso(today + 1)))).toMatchObject({ status: 409, message: expect.stringContaining('not ended') });
    expect(await ask(money(iso(today - 2), new Date(today * DAY - 1).toISOString()))).toMatchObject({ status: 409, message: expect.stringContaining('whole UTC days') });
    expect(await ask(money('soon', 'later'))).toMatchObject({ status: 409, message: expect.stringContaining('whole UTC days') });
    expect(await ask(money(iso(today - 500), iso(today - 499)))).toMatchObject({ status: 409, message: expect.stringContaining('366 days ago') });
    await both('r-2', today - 2);
    const agreed = money(iso(today - 3), iso(today - 1));
    agreed.money!.rows[0]!.id = 'r-2';
    expect((await ask(agreed)).status).toBe(200);
    agreed.money!.period_start = iso(today - 2);
    expect(await ask(agreed)).toMatchObject({ status: 409, message: expect.stringContaining('already in settlement') });
    expect(await spans(b)).toHaveLength(1);
  });

  it('a step that arrives after the erasure does not bring the person\'s words or name back, and every other step stays', async () => {
    const code = tc();
    await workRow(b, a, 'requester', code, { status: 'rated', requesterGaii: 'erased:0123456789abcdef01234567' });
    const text = (step: object) => JSON.stringify({ tracking_code: code, ...step });
    const add = (node: string, step: object) => b.storage.appendWorkStep(code, { node, text: text(step), signature: 's' });
    expect(await add(b.nodeId, { step: 'rating', score: 5, comment: 'my own words' })).toBe(false);
    expect(await add(b.nodeId, { step: 'dispute', event: 'opened', reason: 'my own words' })).toBe(false);
    expect(await add(a.nodeId, { step: 'request', requester: `alice@${b.nodeId}` })).toBe(false);
    expect(await add(b.nodeId, { step: 'rating', score: 5 })).toBe(true);
    expect(await add(b.nodeId, { step: 'status', status: 'cancelled', reason: 'The account was erased.' })).toBe(true);
    expect(await add(b.nodeId, { step: 'dispute', event: 'refund', to_requester: 1, burned: 0, reason: 'The ruling of the operator.' })).toBe(true);
    expect(await add(a.nodeId, { step: 'dispute', event: 'contested', reason: 'the words of the other side' })).toBe(true);
    expect((await b.storage.getWork(code))?.federation?.steps).toHaveLength(4);
    // A row whose party is still here takes every step.
    const live = tc();
    await workRow(b, a, 'requester', live);
    expect(await b.storage.appendWorkStep(live, { node: b.nodeId, text: text({ step: 'rating', score: 5, comment: 'words' }), signature: 's' })).toBe(true);
  });
});
