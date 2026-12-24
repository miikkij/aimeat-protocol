/**
 * @file test/unit/federation-work-settlement-books.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The daily settlement of two servers, on both databases (security review portion 47):
 *   each item counts once; what agrees is settled and the rest is listed; the money sums are this server's
 *   own, from every row, once a period; a server with money rows and no work gets a statement; a refund made
 *   while a proposal waited becomes a correction; marks and settlement are one write; one server's
 *   settlements are bounded. The proposing server sorts first, so A proposes and B answers. B is on the
 *   database under test; A is always SQLite, because two servers share no database.
 * @usage cd aimeat && pnpm exec vitest run test/unit/federation-work-settlement-books.test.ts
 *   PostgreSQL: node --env-file=.env.test.postgres-kysely node_modules/vitest/vitest.mjs run <this file>
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (F-2690f03811, F-6c542c0241, F-996a1caa48, F-25a26dacc6, F-7823901ee6).
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest';

vi.mock('../../src/utils/logger.js', () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } }));
vi.mock('../../src/utils/peer-fetch.js', async () => (await import('./federation-work-pair.js')).peerFetchMock());

import type { UsageCallRecord } from '../../src/storage/interface.js';
import type { SettlementBody, SettlementItem } from '../../src/services/federation/work/wire.js';
import { listWorkSettlements, periodOf, proposeSettlement, receiveSettlement, runWorkSettlement } from '../../src/services/federation/work/settlement.js';
import { NS_SETTLEMENT } from '../../src/services/settlement-ceiling.js';
import { closeServers, link, makeServer, net, signedStep, workRow, type Server } from './federation-work-pair.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';

requirePostgresWhenAsked('federation-work-settlement-books');
const PG_URL = process.env.DATABASE_URL;
const RUN = Math.random().toString(16).slice(2, 8).padEnd(6, '0');
let n = 0;
const tc = () => `tc-1766000000${String(100 + n++)}-${RUN}aa`;
const id = () => `st-2026-12-20-${RUN}${String(100000 + n++)}`;
const period = periodOf(30);
const inPeriod = (offsetMs: number) => new Date(Date.parse(period.previousStart) + offsetMs).toISOString();

describe.each(['sqlite', ...(PG_URL ? ['postgres-kysely'] : [])] as const)('the settlement of two servers on %s', provider => {
  let a: Server; let b: Server;
  let pairs = 0;

  beforeAll(async () => { /* each test makes its pair, so no test reads another's records */ });
  beforeEach(async () => {
    // Ends the pair before, so one database is not held by two pools.
    await closeServers();
    const tag = `${RUN}-${provider.slice(0, 2)}${pairs++}`;
    a = await makeServer(`aimeat-unit-sb-a-${tag}`);
    b = await makeServer(`aimeat-unit-sb-b-${tag}`, {}, provider === 'postgres-kysely' ? PG_URL : undefined);
    link(a, b);
  }, 60_000);
  afterAll(closeServers);

  /** A finished item both servers hold: work B's provider did for A's person, so A owes. */
  async function shared(toll = 10, at: { a?: object; b?: object } = {}): Promise<string> {
    const code = tc();
    const cost = { toll, networkFee: 0, total: toll, inEscrow: 0 };
    await workRow(a, b, 'requester', code, { cost, ...at.a });
    await workRow(b, a, 'provider', code, { cost, ...at.b });
    return code;
  }
  const settledIn = async (s: Server, code: string) => (await s.storage.getWork(code))?.federation?.settlement;
  const item = (code: string, more: Partial<SettlementItem> = {}): SettlementItem => ({ tracking_code: code, owed_by: 'from', toll: 10, refunded: 0, ...more });
  /** A settlement step from A, as B receives it. */
  async function ask(settlement: SettlementBody, sid = id()) {
    const { signed, step } = await signedStep(a, { step: 'settlement', tracking_code: sid, to_node: b.nodeId, settlement });
    const out = await receiveSettlement(b.deps, a.nodeId, step, signed);
    return { status: out.status, error: (out.body as { error?: { code: string; details?: Record<string, unknown> } }).error, sid };
  }
  /** A call between A and B metered in money, as `s` recorded it; `out` when s's person made it. */
  const charge = (s: Server, other: Server, request: string, out: boolean, amount: number, ts: string, more: Partial<UsageCallRecord> = {}): UsageCallRecord => ({
    id: `${request}-${s.nodeId}`, ts, ownerGhii: `alice@${s.nodeId}`, actorGaii: `alice@${s.nodeId}`, actorKind: 'owner', surface: 'federation',
    coordinate: `money:aimeat_app_tool_invoke@${other.nodeId}`, appId: '', counterpartyGhii: '', outcome: 'ok', reason: '', durationMs: 0, answerChars: 0,
    chargedUnits: amount, unit: 'money', currency: 'EUR', entitlementId: '', runId: '', meta: { request_id: request, direction: out ? 'out' : 'in' }, ...more,
  } as UsageCallRecord);
  const both = async (request: string, amount: number, ts: string) => {
    await a.storage.appendUsageCall([charge(a, b, request, true, amount, ts)]);
    await b.storage.appendUsageCall([charge(b, a, request, false, amount, ts)]);
  };

  describe('the server that answers', () => {
    it('refuses a list that names one item more than once, and signs nothing', async () => {
      const code = await shared();
      const out = await ask({ items: [item(code), item(code), item(code)], net: -30 });
      expect(out.status).toBe(400);
      expect(await settledIn(b, code)).toBeUndefined();
      expect((await listWorkSettlements(b.storage, a.nodeId)).settlements).toHaveLength(0);
      // The same item once is taken.
      expect((await ask({ items: [item(code)], net: -10 })).status).toBe(200);
      expect((await listWorkSettlements(b.storage, a.nodeId)).settlements[0]).toMatchObject({ items: 1, net_morsels: 10 });
    });

    it('takes one item into one settlement when two proposals arrive together', async () => {
      const code = await shared();
      const answers = await Promise.all([ask({ items: [item(code)], net: -10 }), ask({ items: [item(code)], net: -10 })]);
      expect(answers.map(x => x.status).sort()).toEqual([200, 409]);
      const kept = (await listWorkSettlements(b.storage, a.nodeId)).settlements;
      expect(kept).toHaveLength(1);
      expect(await settledIn(b, code)).toBe(kept[0]!.id);
    });

    it('refuses a money sum its own rows do not give, and a statement without rows', async () => {
      const span = { period_start: period.previousStart, period_end: period.start };
      expect((await ask({ items: [], net: 0, money: { ...span, rows: [], net: { EUR: 999_000_000 } } })).status).toBe(400);
      await both('req-1', 250, inPeriod(1000));
      const rows = [{ id: 'req-1', owed_by: 'from' as const, amount: 250, currency: 'EUR' }];
      const lied = await ask({ items: [], net: 0, money: { ...span, rows, net: { EUR: -999_000_000 } } });
      expect(lied.status).toBe(409);
      expect((await listWorkSettlements(b.storage, a.nodeId)).settlements).toHaveLength(0);
      expect((await ask({ items: [], net: 0, money: { ...span, rows, net: { EUR: -250 } } })).status).toBe(200);
      // Money and morsels are two sums: the money is in its own field, and the morsel net is 0.
      expect((await listWorkSettlements(b.storage, a.nodeId)).settlements[0]).toMatchObject({ net_morsels: 0, money: { rows: 1, net: { EUR: 250 } } });
      // The same period under another id is stated already, whatever month that id names.
      const twice = await ask({ items: [], net: 0, money: { ...span, rows, net: { EUR: -250 } } }, `st-2031-05-01-${RUN}ffffff`);
      expect(twice.status).toBe(409);
      expect(twice.error?.details).toMatchObject({ money_agrees: false, differs: [] });
    });

    it('refuses an empty settlement, and a step with more text than its items need', async () => {
      expect((await ask({ items: [], net: 0 })).status).toBe(400);
      const code = await shared();
      const padded = await ask({ items: [item(code)], net: -10, note: 'x'.repeat(50_000) } as never);
      expect(padded.status).toBe(400);
      expect(await b.storage.listMemory(NS_SETTLEMENT, { prefix: `work.${a.nodeId}`, limit: 10 })).toHaveLength(0);
    });

    it('takes a bounded number of settlements from one server in a day, and keeps a difference in a short form', async () => {
      const code = await shared();
      const wrong = Array.from({ length: 300 }, (_, i) => item(`tc-1700000000000-${String(10_000_000 + i)}`));
      const statuses: number[] = [];
      for (let i = 0; i < 24; i++) statuses.push((await ask({ items: wrong, net: -3000 })).status);
      expect(statuses.filter(s => s === 409)).toHaveLength(20);
      expect(statuses.slice(20)).toEqual([429, 429, 429, 429]);
      const month = (await b.storage.listMemory(NS_SETTLEMENT, { prefix: `work.${a.nodeId}`, limit: 5 }))[0]!;
      expect(JSON.stringify(month.value).length).toBeLessThan(20 * 20_000);
      expect((await listWorkSettlements(b.storage, a.nodeId)).mismatches[0]).toMatchObject({ differing: 300 });
      // Another server is not held by it, and a settlement that is kept already is still acknowledged again.
      expect((await ask({ items: [item(code)], net: -10 })).error?.code).toBe('SETTLEMENT_LIMIT');
      expect(await settledIn(b, code)).toBeUndefined();
    });
  });

  describe('the server that proposes', () => {
    it('settles the items that agree and lists the one that differs, in one round', async () => {
      const [one, two] = [await shared(), await shared(7)];
      const off = await shared(5, { b: { cost: { toll: 4, networkFee: 0, total: 4, inEscrow: 0 } } });
      expect(await proposeSettlement(a.deps, b.nodeId)).toBe('settled');
      const settlement = await settledIn(a, one);
      expect(settlement).toBeTruthy();
      for (const s of [a, b]) {
        expect(await settledIn(s, one)).toBe(settlement);
        expect(await settledIn(s, two)).toBe(settlement);
        expect(await settledIn(s, off)).toBeUndefined();
        // Of this pair: the PostgreSQL database holds what other test files kept.
        const kept = await listWorkSettlements(s.storage, s === a ? b.nodeId : a.nodeId);
        expect(kept.waiting).toHaveLength(0);
        expect(kept.mismatches[0]).toMatchObject({ differing: 1, tracking_codes: [off], money: false });
      }
    });

    it('reads what differs from the whole view a server of an earlier version answers with', async () => {
      const [good, bad] = [await shared(), await shared()];
      let first = true;
      net.instead.set(b.nodeId, step => {
        if (!first) return null;
        first = false;
        const items = step.settlement!.items.filter(i => i.tracking_code === good);
        return { status: 409, body: { success: false, error: { code: 'SETTLEMENT_DIFFERS', message: 'differs', details: { missing: [bad], view: { items, net: -10 } } } } };
      });
      expect(await proposeSettlement(a.deps, b.nodeId)).toBe('settled');
      expect(await settledIn(a, good)).toBeTruthy();
      expect(await settledIn(a, bad)).toBeUndefined();
    });

    it('keeps a proposal whose answer was lost when the next answer is a limit, and settles it when it is taken', async () => {
      const code = await shared();
      net.lose.add(b.nodeId);
      expect(await proposeSettlement(a.deps, b.nodeId)).toBe('unreachable');
      const atB = await settledIn(b, code);
      expect(atB).toBeTruthy();
      net.lose.clear();
      net.instead.set(b.nodeId, () => ({ status: 429, body: { success: false, error: { code: 'RATE_LIMITED', message: 'too many' } } }));
      expect(await proposeSettlement(a.deps, b.nodeId)).toBe('unreachable');
      expect((await listWorkSettlements(a.storage)).waiting).toHaveLength(1);
      net.instead.clear();
      expect(await proposeSettlement(a.deps, b.nodeId)).toBe('settled');
      expect(await settledIn(a, code)).toBe(atB);
    });

    it('a refund made while the proposal waited becomes a correction in the next settlement', async () => {
      const code = await shared();
      net.lose.add(b.nodeId);
      expect(await proposeSettlement(a.deps, b.nodeId)).toBe('unreachable');
      net.lose.clear();
      // The refund landed on both servers: B's row had its settlement, A's still waited for the answer.
      for (const s of [a, b]) {
        const now = new Date().toISOString();
        await s.storage.createDispute({ id: `dispute-${code}-${s.nodeId}`, trackingCode: code, status: 'resolved', openedBy: `alice@${a.nodeId}`, reason: 'half', ruling: { ruling: 'split', reason: 'half', distribution: { toRequester: 4, toProvider: 6, burned: 0 }, ruledBy: 'op', ruledAt: now }, createdAt: now, updatedAt: now } as never);
        await s.storage.updateWork(code, { status: 'settled', updatedAt: now });
        await s.storage.reopenWorkSettlement(code);
      }
      expect(await proposeSettlement(a.deps, b.nodeId)).toBe('settled');
      const first = (await a.storage.getWork(code))?.federation?.settledBefore;
      expect(first, 'taken out again with the refund').toBeTruthy();
      expect((await b.storage.getWork(code))?.federation?.settledBefore).toBe(first);
      expect(await proposeSettlement(a.deps, b.nodeId)).toBe('settled');
      const second = await settledIn(a, code);
      expect(await settledIn(b, code)).toBe(second);
      const views = await Promise.all([a, b].map(async s => (await listWorkSettlements(s.storage)).settlements.find(x => x.id === second)?.net_morsels));
      expect(views).toEqual([4, -4]);
    });

    it('states the money of every row of the period, however many other calls there were', async () => {
      const calls: UsageCallRecord[] = [];
      for (let i = 0; i < 2100; i++) calls.push(charge(a, b, `other-${i}`, true, 0, inPeriod(60_000 + i), { unit: 'morsels', coordinate: `aimeat_x@${b.nodeId}` }));
      await a.storage.appendUsageCall(calls);
      await both('req-old', 300, inPeriod(1000));
      await both('req-new', 200, inPeriod(90_000_000));
      expect(await proposeSettlement(a.deps, b.nodeId)).toBe('settled');
      expect((await listWorkSettlements(a.storage)).settlements[0]!.money).toMatchObject({ rows: 2, net: { EUR: -500 } });
      expect((await listWorkSettlements(b.storage, a.nodeId)).settlements[0]!.money).toMatchObject({ rows: 2, net: { EUR: 500 } });
    });

    it('reads the rows the operator\'s hot window moved to the archive', async () => {
      await both('req-archived', 700, inPeriod(1000));
      for (const s of [a, b]) await s.storage.archiveUsageRows({ before: inPeriod(500_000), pruneHourBefore: '1970', batch: 100 });
      expect(await proposeSettlement(a.deps, b.nodeId)).toBe('settled');
      expect((await listWorkSettlements(b.storage, a.nodeId)).settlements[0]!.money?.net).toEqual({ EUR: 700 });
    });

    it('makes no statement from a read that failed, and settles the work all the same', async () => {
      const code = await shared();
      await both('req-1', 100, inPeriod(1000));
      const read = vi.spyOn(a.storage, 'listFederationMoneyCalls').mockRejectedValue(new Error('the database is away'));
      expect(await proposeSettlement(a.deps, b.nodeId)).toBe('settled');
      expect((await listWorkSettlements(a.storage)).settlements[0]!.money).toBeUndefined();
      expect(await settledIn(a, code)).toBeTruthy();
      read.mockRestore();
      expect(await proposeSettlement(a.deps, b.nodeId)).toBe('settled');
      expect((await listWorkSettlements(a.storage)).settlements.some(s => s.money?.net.EUR === -100)).toBe(true);
    });

    it('a money row only one server holds leaves the statement out, and the work is settled', async () => {
      const code = await shared();
      await a.storage.appendUsageCall([charge(a, b, 'req-only-a', true, 100, inPeriod(1000))]);
      expect(await proposeSettlement(a.deps, b.nodeId)).toBe('settled');
      expect(await settledIn(b, code)).toBeTruthy();
      const kept = await listWorkSettlements(b.storage, a.nodeId);
      expect(kept.settlements[0]!.money).toBeUndefined();
      expect(kept.mismatches[0]).toMatchObject({ differing: 0, money: true });
    });

    it('the job makes a statement with a server it has money rows with and no work', async () => {
      await both('req-1', 100, inPeriod(1000));
      expect(await runWorkSettlement(a.deps)).toEqual({ [b.nodeId]: 'settled' });
      expect((await listWorkSettlements(b.storage, a.nodeId)).settlements[0]).toMatchObject({ items: 0, money: { net: { EUR: 100 } } });
      // Stated once: the next round has nothing to propose.
      expect(await runWorkSettlement(a.deps)).toEqual({ [b.nodeId]: 'nothing' });
    });

    it('marks and the kept settlement are one write: a mark that fails leaves neither', async () => {
      const code = await shared();
      const real = b.storage.markWorkSettled.bind(b.storage);
      const mark = vi.spyOn(b.storage, 'markWorkSettled').mockImplementation(async (c, s) => { await real(c, s); throw new Error('the database is away'); });
      await expect(ask({ items: [item(code)], net: -10 })).rejects.toThrow('away');
      expect(await settledIn(b, code)).toBeUndefined();
      expect((await listWorkSettlements(b.storage, a.nodeId)).settlements).toHaveLength(0);
      mark.mockRestore();
      expect(await proposeSettlement(a.deps, b.nodeId)).toBe('settled');
      expect(await settledIn(b, code)).toBeTruthy();
    });
  });

  it('every record of every server is read, past a thousand of them', async () => {
    const now = new Date().toISOString();
    for (let i = 0; i < 1010; i++) {
      await b.storage.setMemory({ key: `work.aa-${String(i).padStart(4, '0')}.2026-01`, ownerGaii: NS_SETTLEMENT, value: { peer: `aa-${i}`, month: '2026-01', settlements: [], mismatches: [] }, visibility: 'private', tags: [], version: 1, createdAt: now, updatedAt: now } as never);
    }
    const code = await shared();
    expect(await proposeSettlement(a.deps, b.nodeId)).toBe('settled');
    expect((await listWorkSettlements(b.storage)).settlements.map(s => s.id)).toContain(await settledIn(b, code));
  });

  it('storage names each server with unsettled work once, and its money rows by the end of the coordinate', async () => {
    const c = await makeServer(`aimeat-unit-sb-c_${RUN}${pairs}`);
    await shared();
    await shared();
    await workRow(b, c, 'provider', tc());
    await workRow(b, c, 'provider', tc(), { status: 'disputed' });
    const nodes = (await b.storage.listUnsettledWorkNodes(['delivered'])).filter(x => x === a.nodeId || x === c.nodeId);
    expect(nodes).toEqual([a.nodeId, c.nodeId]);
    expect(await b.storage.listUnsettledWorkNodes([])).toEqual([]);
    // An underscore in the node id is a letter, not a wildcard.
    const like = { ...c, nodeId: c.nodeId.replace('_', 'x') };
    await b.storage.appendUsageCall([
      charge(b, c, `r1-${pairs}`, true, 5, inPeriod(1000)), charge(b, c, `r2-${pairs}`, true, 6, inPeriod(1000)),
      charge(b, like, `r3-${pairs}`, true, 7, inPeriod(1000)), charge(b, c, `r4-${pairs}`, true, 8, period.start),
    ]);
    const q = { node: c.nodeId, from: period.previousStart, to: period.start, archive: false, limit: 1 };
    const [first] = await b.storage.listFederationMoneyCalls(q);
    const rest = await b.storage.listFederationMoneyCalls({ ...q, after: { ts: first!.ts, id: first!.id }, limit: 10 });
    expect([first!, ...rest].map(r => r.chargedUnits)).toEqual([5, 6]);
  });
});
