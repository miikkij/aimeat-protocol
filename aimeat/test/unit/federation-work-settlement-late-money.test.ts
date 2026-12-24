/**
 * @file test/unit/federation-work-settlement-late-money.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Money between two servers that one of them learns of late, or never (security review portion 47), with
 *   the answering server on both databases: a call that is still open keeps its period open however long the home was
 *   stopped; a row that comes after both servers signed its period is shown once to each operator and is never stated
 *   twice; money that only the answering server has is shown there once, until its period is stated or refused there;
 *   and money that is stated is never shown.
 * @usage cd aimeat && pnpm exec vitest run test/unit/federation-work-settlement-late-money.test.ts
 *   PostgreSQL: node --env-file=.env.test.postgres-kysely node_modules/vitest/vitest.mjs run <this file>
 * @version-history
 *   v1.3.0 — 2026-12-23 — Each use is counted once whatever a difference names, a report follows its rows, and a report of late
 *     rows without a place comes later (prover round 5).
 *   v1.2.0 — 2026-12-23 — A refusal hides only the money it names; a read of late rows that failed is made again (prover round 4).
 *   v1.1.0 — 2026-12-23 — A report goes when its period is stated, and a refused period gives none (prover round 3).
 *   v1.0.0 — 2026-12-23 — Initial (prover round 2 on F-996a1caa48).
 */
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest';

vi.mock('../../src/utils/logger.js', () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } }));
vi.mock('../../src/utils/peer-fetch.js', async () => (await import('./federation-work-pair.js')).peerFetchMock());

import type { UsageCallRecord } from '../../src/storage/interface.js';
import { closeOpenCall, openCall } from '../../src/services/federation/member-act/open-calls.js';
import { listWorkSettlements, receiveSettlement, runWorkSettlement } from '../../src/services/federation/work/settlement.js';
import { signWorkStep, type WorkStep } from '../../src/services/federation/work/wire.js';
import { closeServers, link, makeServer, type Server } from './federation-work-pair.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';

requirePostgresWhenAsked('federation-work-settlement-late-money');
const PG_URL = process.env.DATABASE_URL;
const RUN = Math.random().toString(16).slice(2, 8).padEnd(6, '0');
const DAY = 86_400_000;
/** A period of 30 days ends at the start of this day. */
const END = 20_460;

describe.each(['sqlite', ...(PG_URL ? ['postgres-kysely'] : [])] as const)('money learned late, the answering server on %s', provider => {
  let home: Server; let other: Server;
  let pairs = 0;
  beforeEach(async () => {
    await closeServers();
    const tag = `${RUN}-${provider.slice(0, 2)}${pairs++}`;
    home = await makeServer(`aimeat-unit-ll-a-${tag}`);
    other = await makeServer(`aimeat-unit-ll-b-${tag}`, {}, provider === 'postgres-kysely' ? PG_URL : undefined);
    link(home, other);
    // The time of the last round is one record of the server, and the tests on PostgreSQL share a database.
    await other.storage.deleteMemory('federation-settlement', 'round.last');
    vi.useFakeTimers({ toFake: ['Date'] });
  }, 60_000);
  afterEach(() => { vi.useRealTimers(); });
  afterAll(closeServers);

  const row = async (here: Server, there: Server, id: string, day: number) => here.storage.appendUsageCall([{
    id: `${id}-${here.nodeId}`, ts: new Date(day * DAY + 12 * 3600_000).toISOString(), ownerGhii: `alice@${here.nodeId}`, actorGaii: `alice@${here.nodeId}`,
    actorKind: 'owner', surface: 'federation', coordinate: `money:aimeat_app_tool_invoke@${there.nodeId}`, appId: '', counterpartyGhii: '', outcome: 'ok',
    reason: '', durationMs: 0, answerChars: 0, chargedUnits: 1000, unit: 'money', currency: 'EUR', entitlementId: '', runId: '',
    meta: { tracking_code: id, direction: here === home ? 'out' : 'in' },
  } as UsageCallRecord]);
  const both = async (id: string, day: number) => { await row(home, other, id, day); await row(other, home, id, day); };
  const night = async (day: number) => {
    vi.setSystemTime(day * DAY + (2 * 60 + 35) * 60_000);
    await runWorkSettlement(home.deps, Date.now());
    await runWorkSettlement(other.deps, Date.now());
  };
  const books = async (s: Server) => {
    const l = await listWorkSettlements(s.storage, (s === home ? other : home).nodeId, 1000);
    return { stated: l.settlements.reduce((n, x) => n + (x.money?.rows ?? 0), 0), ids: l.settlements.map(x => x.id), shown: l.mismatches.filter(m => m.reason) };
  };

  it('USE KEPT: money both servers have is stated and never shown as left out', async () => {
    await both('c-1', END - 12);
    await night(END - 11);
    await both('c-2', END - 1);
    for (const d of [0, 1, 2, 9, 11, 14]) await night(END + d);
    const [here, there] = [await books(home), await books(other)];
    expect([here.stated, there.stated]).toEqual([2, 2]);
    expect([here.shown, there.shown]).toEqual([[], []]);
  });

  it('a call that is still open keeps its period open, however long the home was stopped', async () => {
    vi.setSystemTime((END - 2) * DAY + 11 * 3600_000);
    await openCall(home.storage, {
      request_id: 'fa-1', node: other.nodeId, owner: `alice@${home.nodeId}`, principal: `alice@${home.nodeId}`, tool: 'aimeat_app_tool_invoke',
      hold: 0, room: null, day: new Date().toISOString().slice(0, 10),
    } as never, 1000);
    await row(other, home, 'c-1', END - 2);
    // The home was stopped for 25 days: its first rounds run before it could ask.
    await night(END + 25); await night(END + 26);
    await closeOpenCall(home.storage, 'fa-1', null);
    await row(home, other, 'c-1', END - 2);
    await night(END + 27);
    expect([(await books(home)).stated, (await books(other)).stated]).toEqual([1, 1]);
  });

  it('rows that come after both servers signed their period are shown once to each operator, and no statement changes', async () => {
    await both('c-1', END - 3);
    await night(END); await night(END + 1);
    expect((await books(other)).stated).toBe(1);
    await both('c-2', END - 2);
    for (let d = 2; d < 5; d++) await night(END + d);
    for (const s of [home, other]) {
      const b = await books(s);
      expect(b.stated).toBe(1);
      expect(b.shown).toEqual([expect.objectContaining({ id: b.ids[0], reason: 'late_rows', tracking_codes: ['c-2'], differing: 1, money: true })]);
    }
    // One more: the operator is shown again, with both.
    await both('c-3', END - 1);
    await night(END + 5); await night(END + 6);
    expect((await books(home)).shown.map(m => m.differing).sort()).toEqual([1, 2]);
  });

  it('money that only the answering server has is shown there once, when no late row is to be expected', async () => {
    await night(END - 1);
    await row(other, home, 'c-1', END - 2);
    for (const d of [0, 1, 7, 8]) await night(END + d);
    expect((await books(other)).shown, 'the home may still learn of it').toEqual([]);
    for (const d of [10, 11, 12]) await night(END + d);
    expect((await books(other)).shown).toEqual([expect.objectContaining({ reason: 'not_stated', tracking_codes: ['c-1'], differing: 1, money: true })]);
    expect((await books(other)).shown[0]).not.toHaveProperty('id');
    expect((await books(home)).shown).toEqual([]);
  });

  /** The home is stopped, so no statement comes for the money of c-1, and the answering server shows it. */
  const shownThere = async () => {
    await row(other, home, 'c-1', END - 2);
    for (const d of [-1, 10]) {
      vi.setSystemTime((END + d) * DAY + (2 * 60 + 35) * 60_000);
      await runWorkSettlement(other.deps, Date.now());
    }
    expect((await books(other)).shown).toEqual([expect.objectContaining({ reason: 'not_stated', tracking_codes: ['c-1'] })]);
  };

  it('money that was shown as not stated is no longer shown once its period is stated', async () => {
    await shownThere();
    await row(home, other, 'c-1', END - 2);
    await night(END + 11); await night(END + 12);
    const [here, there] = [await books(home), await books(other)];
    expect([here.stated, there.stated]).toEqual([1, 1]);
    expect([here.shown, there.shown]).toEqual([[], []]);
  });

  it('a period whose statement was refused here is shown as that difference, never as not stated too', async () => {
    await shownThere();
    // The home has another use of that period, so the books differ and its proposal is refused every night.
    await row(home, other, 'c-2', END - 3);
    await night(END + 11); await night(END + 12);
    expect((await books(other)).shown).toEqual([]);
    const all = (await listWorkSettlements(other.storage, home.nodeId, 1000)).mismatches;
    expect(all.length, 'one difference each night').toBe(2);
    expect(all.every(m => !!m.id && m.money === true)).toBe(true);
    // Its own use of the next period is not hidden by it.
    await row(other, home, 'c-3', END + 5);
    await night(END + 41);
    expect((await books(other)).shown).toEqual([expect.objectContaining({ reason: 'not_stated', tracking_codes: ['c-3'] })]);
  });

  /** The home proposes one statement of the 366 days before END with a use for each of `codes`, whatever its books say; the answering server refuses it. */
  let proposals = 0;
  const wrongProposal = async (codes: string[]) => {
    const rows = codes.map(id => ({ id, owed_by: 'from' as const, amount: 1000, currency: 'EUR' }));
    const signed = (await signWorkStep(home.storage, home.nodeId, {
      step: 'settlement', tracking_code: `st-2026-01-17-${String(++proposals).padStart(12, '0')}`, to_node: other.nodeId,
      settlement: { items: [], net: 0, money: { period_start: new Date((END - 366) * DAY).toISOString(), period_end: new Date(END * DAY).toISOString(), rows, net: { EUR: -1000 * rows.length } } },
    }))!;
    expect((await receiveSettlement(other.deps, home.nodeId, JSON.parse(signed.text) as WorkStep, signed)).status).toBe(409);
  };
  const listed = async () => (await listWorkSettlements(other.storage, home.nodeId, 1000)).mismatches
    .map(m => `${m.reason ?? 'differs'}:${m.differing}:${m.tracking_codes!.join('+')}`).sort();

  it('a refused statement that names none of this server\'s money leaves the report where it is', async () => {
    await shownThere();
    await wrongProposal(['c-1', 'c-9']);
    expect(await listed()).toEqual(['differs:0:', 'not_stated:1:c-1']);
  });

  it('the money a refused statement lacks is named by that difference, and the rest stays in the report', async () => {
    await row(other, home, 'c-2', END - 4);
    vi.setSystemTime((END - 1) * DAY); await runWorkSettlement(other.deps, Date.now());
    await row(other, home, 'c-1', END - 2);
    vi.setSystemTime((END + 10) * DAY + 3600_000); await runWorkSettlement(other.deps, Date.now());
    expect(await listed()).toEqual(['not_stated:2:c-2+c-1']);
    await wrongProposal(['c-2']);
    expect(await listed(), 'each use once').toEqual(['differs:1:c-1', 'not_stated:1:c-2']);
    // Later differences take the place of that one in the month's record: the money it named is in the report again.
    for (let i = 0; i < 31; i++) {
      vi.setSystemTime((END + (i < 16 ? 10 : 11)) * DAY + 7200_000 + i * 1000);
      await wrongProposal(['c-1', 'c-2', 'c-9']);
    }
    expect((await listed()).filter(x => x !== 'differs:0:')).toEqual(['not_stated:2:c-2+c-1']);
  });

  it('more uses than a difference names stay in the report, so each use is counted once', async () => {
    await other.storage.appendUsageCall(Array.from({ length: 230 }, (_, i) => ({
      id: `m-${i}-${other.nodeId}`, ts: new Date((END - 4) * DAY + i * 1000).toISOString(), ownerGhii: `alice@${other.nodeId}`, actorGaii: `alice@${other.nodeId}`,
      actorKind: 'owner', surface: 'federation', coordinate: `money:x@${home.nodeId}`, appId: '', counterpartyGhii: '', outcome: 'ok',
      reason: '', durationMs: 0, answerChars: 0, chargedUnits: 1000, unit: 'money', currency: 'EUR', entitlementId: '', runId: '',
      meta: { tracking_code: `m-${i}`, direction: 'in' },
    } as UsageCallRecord)));
    for (const d of [-1, 10]) { vi.setSystemTime((END + d) * DAY + 3600_000); await runWorkSettlement(other.deps, Date.now()); }
    await wrongProposal(['c-9']);
    const all = (await listWorkSettlements(other.storage, home.nodeId, 1)).mismatches;
    expect(all.map(m => [m.reason ?? 'differs', m.differing, m.unstated]).sort()).toEqual([['differs', 200, 200], ['not_stated', 30, undefined]]);
  });

  it('a use that arrives after its period was reported is in the report too', async () => {
    await shownThere();
    await row(other, home, 'c-3', END - 1);
    vi.setSystemTime((END + 11) * DAY + 3600_000); await runWorkSettlement(other.deps, Date.now());
    expect((await books(other)).shown).toEqual([expect.objectContaining({ reason: 'not_stated', tracking_codes: ['c-1', 'c-3'], differing: 2 })]);
  });

  it('a difference no longer asks for the use it names once that use is stated', async () => {
    await row(other, home, 'c-1', END - 2);
    await row(home, other, 'c-2', END - 3);
    await night(END - 1); await night(END);
    const named = async () => (await listWorkSettlements(other.storage, home.nodeId, 1000)).mismatches.map(m => m.unstated);
    expect(await named()).toEqual([1]);
    // Both servers correct their books.
    await row(home, other, 'c-1', END - 2);
    await row(other, home, 'c-2', END - 3);
    await night(END + 1);
    expect((await books(other)).stated).toBe(2);
    expect(await named()).toEqual([undefined]);
  });

  it('a report of late rows that has no place in the month\'s record is not marked as shown, and comes the next month', async () => {
    await both('c-1', END - 3);
    await night(END);
    expect((await books(other)).stated).toBe(1);
    const key = `work.${home.nodeId}.2026-01`;
    const month = (await other.storage.getMemory('federation-settlement', key))!;
    const at = new Date().toISOString();
    const full = Array.from({ length: 366 }, (_, i) => ({ at, id: `st-2026-01-01-${String(i).padStart(12, '0')}`, reason: 'late_rows', tracking_codes: [`x-${i}`], differing: 1, ours: { items: [] }, theirs: null }));
    expect(await other.storage.setMemoryIfVersion({ ...month, value: { ...(month.value as object), mismatches: full } }, month.version)).toBeTruthy();
    await row(other, home, 'c-2', END - 2);
    await night(END + 1);
    const c2 = async () => (await books(other)).shown.filter(m => m.tracking_codes!.includes('c-2')).length;
    expect(await c2()).toBe(0);
    await night(END + 30); await night(END + 31);
    expect(await c2()).toBe(1);
  });

  it('late rows that were not read in the first round after a long stop are read in a later one', async () => {
    await both('c-1', END - 3);
    await night(END); await night(END + 1);
    expect((await books(other)).stated).toBe(1);
    await row(other, home, 'c-2', END - 2);
    const read = vi.spyOn(other.storage, 'listFederationMoneyCalls').mockImplementation(async q => {
      if (q.node === home.nodeId) throw new Error('the database is away');
      return [];
    });
    // This server was stopped for 19 days, and its first two rounds cannot read the rows.
    for (const d of [20, 21]) { vi.setSystemTime((END + d) * DAY + 3600_000); await runWorkSettlement(other.deps, Date.now()); }
    read.mockRestore();
    expect((await books(other)).shown).toEqual([]);
    vi.setSystemTime((END + 22) * DAY + 3600_000); await runWorkSettlement(other.deps, Date.now());
    expect((await books(other)).shown).toEqual([expect.objectContaining({ reason: 'late_rows', tracking_codes: ['c-2'] })]);
  });
});
