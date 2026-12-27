/**
 * @file test/unit/work-forget-party.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The name of an erased person in finished work that another server holds (Jouni, 2026-12-24).
 *   Two servers work for each other; alice's account is erased at one, and the other puts the same pseudonym
 *   in place of her name on the work item, its dispute, its ledger line, its usage rows and the agent's task.
 *   The request names nobody. A request from another server, about a person of a third server, and a replay
 *   change nothing, and open work stays as it is. A server that does not answer, or an earlier version that
 *   does not know the request, is asked for seven days, and the operator sees which did not confirm.
 *   Runs on SQLite in memory, and on PostgreSQL too when DATABASE_URL is set (the asked server's side).
 * @usage cd aimeat && node --env-file=.env.test.postgres-kysely node_modules/vitest/vitest.mjs run test/unit/work-forget-party.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (Jouni, 2026-12-24).
 */
import { describe, it, expect, beforeEach, afterAll, afterEach, vi } from 'vitest';

vi.mock('../../src/utils/logger.js', () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } }));
vi.mock('../../src/utils/peer-fetch.js', async () => (await import('./federation-work-pair.js')).peerFetchMock());

import { requirePostgresWhenAsked } from './postgres-arm.js';
import { receiveWorkStep } from '../../src/services/federation/work/receive.js';
import { forgetStanding, runForgetAsks } from '../../src/services/federation/work/forget-party.js';
import { registerCoreHandlers } from '../../src/services/core-jobs/core-jobs.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { initUsageBuffer, recordUsageCall, resetUsageBuffer } from '../../src/services/usage/usage-buffer.js';
import { closeServers, link, makeServer, net, person, signedStep, workRow, type Server } from './federation-work-pair.js';

requirePostgresWhenAsked('work-forget-party');

const DAY = 24 * 3600_000;
const providers = ['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])] as const;
let n = 0;
const PSEUDONYM = `erased:${'ab12'.repeat(6)}`;

describe.each(providers)('%s: finished work after an erasure at the other server', (provider) => {
  let home: Server; let asked: Server; let third: Server;
  let alice: string; let bob: string;
  const codes: string[] = [];
  const tc = () => { const c = `tc-17661${String(process.pid).padStart(5, '0').slice(-5)}${String(100 + n++)}-abcdef12`; codes.push(c); return c; };

  beforeEach(async () => {
    await closeServers();
    resetUsageBuffer();
    const run = `${process.pid}-${provider === 'sqlite' ? 's' : 'p'}${n++}`;
    home = await makeServer(`aimeat-unit-fp-home-${run}`);
    asked = await makeServer(`aimeat-unit-fp-asked-${run}`, {}, provider === 'sqlite' ? undefined : process.env.DATABASE_URL);
    third = await makeServer(`aimeat-unit-fp-third-${run}`);
    link(home, asked);
    link(third, asked);
    alice = await person(home, 'alice', 100);
    bob = `bob@${asked.nodeId}`;
  }, 60_000);
  afterEach(async () => {
    vi.useRealTimers();
    if (provider !== 'sqlite') {
      const { db } = asked.storage as unknown as { db: { deleteFrom(t: string): { where(c: string, o: string, v: unknown): { execute(): Promise<unknown> } } } };
      if (codes.length) {
        for (const t of ['Transaction', 'Work', 'Dispute']) await db.deleteFrom(t).where('trackingCode', 'in', codes).execute();
        await db.deleteFrom('AgentTask').where('workTrackingCode', 'in', codes).execute();
      }
      await db.deleteFrom('UsageCall').where('ownerGhii', '=', bob).execute();
      await db.deleteFrom('UsageRollup').where('coordinate', 'like', `work:%@${home.nodeId}`).execute();
      codes.length = 0;
    }
  });
  afterAll(closeServers);

  /** The same finished item on both servers: alice asked for it, bob did it. */
  const both = async (code: string, status = 'delivered', requester = alice): Promise<void> => {
    const request = { step: 'request' as const, tracking_code: code, to_node: asked.nodeId, requester, provider: bob, action_id: 'a', input: { n: 1 } };
    const { signed } = await signedStep(home, request);
    const { signed: later } = await signedStep(home, { step: 'ack', tracking_code: code, to_node: asked.nodeId, of: 'x', now: status });
    await workRow(home, asked, 'requester', code, { status, requesterGaii: requester, providerGaii: bob });
    await workRow(asked, home, 'provider', code, {
      status, requesterGaii: requester, providerGaii: bob,
      federation: { side: 'provider', peerNode: home.nodeId, via: 'peer', steps: [signed, later] },
    });
  };
  const at = (s: Server, code: string) => s.storage.getWork(code);
  /** Everything the asked server stores about one item, as text. */
  const everythingAt = async (code: string): Promise<string> => {
    const work = await at(asked, code);
    const dispute = await asked.storage.getDisputeByTrackingCode(code);
    const log = dispute ? await asked.storage.getDisputeAuditLog(dispute.id) : [];
    const lines = await asked.storage.getTransactions(bob);
    const tasks = await asked.storage.listAgentTasks(`worker#${bob}`);
    const calls = await asked.storage.listUsageCalls({ ownerGhii: bob } as never);
    return JSON.stringify({ work, dispute, log, lines, tasks, calls });
  };
  const forget = async (from: Server, list: string[], pseudonym: unknown = PSEUDONYM) =>
    signedStep(from, { step: 'forget', tracking_code: list[0]!, to_node: asked.nodeId, tracking_codes: list, pseudonym } as never);
  const receive = async (from: Server, signed: unknown) => receiveWorkStep(asked.deps, { node: from.nodeId, publicKey: from.publicKey, via: 'peer' }, signed);

  it('the person\'s name leaves every record of the work at the other server, and the work stays', async () => {
    const code = tc();
    await both(code, 'delivered', `claude#${alice}`);
    const name = `claude#${alice}`;
    const now = new Date().toISOString();
    await asked.storage.createDispute({ id: `dsp-${code}`, trackingCode: code, status: 'open', openedBy: name, reason: 'late', createdAt: now, updatedAt: now } as never);
    await asked.storage.addDisputeAuditEntry(`dsp-${code}`, { sequence: 0, event: 'opened', actor: name, data: {}, timestamp: now, hash: 'h', previousHash: '' });
    await asked.storage.addTransaction({ id: `tx-${code}`, gaii: bob, type: 'work_earned', amount: 10, counterpartyGaii: name, trackingCode: code, timestamp: now } as never);
    await asked.storage.createAgentTask({
      id: `task-${code}`, agentGaii: `worker#${bob}`, ownerGaii: bob, title: 'Work', description: `Auto-created from work request ${code}. Requester: ${name}.`,
      scope: [], rules: [], verification: { userExpects: '', technicalChecks: [] }, resources: {}, todos: [], status: 'done', workTrackingCode: code, createdAt: now, updatedAt: now,
    } as never);
    // The usage row of the delivery still waits in memory when the request arrives.
    initUsageBuffer(asked.storage, 3600_000);
    recordUsageCall({ ownerGhii: bob, actorGaii: bob, surface: 'federation', coordinate: `work:a@${home.nodeId}`, counterpartyGhii: name, meta: { tracking_code: code } });
    expect(await everythingAt(code)).toContain(alice);

    await eraseOwner(home.storage, home.nodeId, 'alice', home.config);
    const pseudonym = (await at(home, code))!.requesterGaii;
    expect(pseudonym).toMatch(/^erased:[0-9a-f]{24}$/);
    // The node's own job, which runs each minute.
    const jobs = new Map<string, () => Promise<unknown>>();
    registerCoreHandlers({ registerCoreHandler: (name: string, run: () => Promise<unknown>) => { jobs.set(name, run); } } as never, home.config, home.storage);
    await jobs.get('federation-work-outbox')!();

    const left = await everythingAt(code);
    expect(left).not.toContain('alice');
    // The use kept: bob's record of the work, its amount, its result and its dispute are what they were.
    const work = (await at(asked, code))!;
    expect(work).toMatchObject({ status: 'delivered', requesterGaii: pseudonym, providerGaii: bob, input: { n: 1 }, cost: { toll: 10 } });
    expect(work.federation!.steps).toHaveLength(1);
    expect(await asked.storage.getDisputeByTrackingCode(code)).toMatchObject({ status: 'open', openedBy: pseudonym, reason: 'late' });
    expect((await asked.storage.getTransactions(bob)).filter(t => t.trackingCode === code)).toMatchObject([{ amount: 10, counterpartyGaii: pseudonym }]);
    expect((await forgetStanding(home.storage)).unanswered).toEqual([]);
    // Confirmed once, it is not asked again.
    net.seen.length = 0;
    await runForgetAsks(home.deps);
    expect(net.seen).toEqual([]);
  }, 60_000);

  it('the request names nobody, and neither does what this server keeps for asking again', async () => {
    const code = tc();
    await both(code);
    net.down.add(asked.nodeId);
    await eraseOwner(home.storage, home.nodeId, 'alice', home.config);
    await runForgetAsks(home.deps);
    const sent = net.seen.filter(s => s.step.step === 'forget');
    expect(sent).toHaveLength(1);
    expect(JSON.stringify(sent[0]!.step)).not.toContain('alice');
    expect(sent[0]!.step.tracking_codes).toEqual([code]);
    expect(JSON.stringify([await at(home, code), await home.storage.listWorkToForget(), await forgetStanding(home.storage)])).not.toContain('alice');
  }, 60_000);

  it('a summary of usage loses the name, and two agents of the person do not meet in it', async () => {
    const [one, two] = [tc(), tc()];
    await both(one, 'delivered', `claude#${alice}`);
    await both(two, 'delivered', `gpt#${alice}`);
    const row = (identity: string, calls: number) => ({
      cut: 'call.provider.coordinate', grain: 'day', bucket: '2026-12-20', ownerGhii: '', actorGaii: '', appId: '', model: '', provider: '', surface: '', outcome: 'ok',
      coordinate: `work:a@${home.nodeId}`, counterpartyGhii: identity, calls, errors: 0, refusals: 0, tokensIn: 0, tokensOut: 0, costUsd: 0, durationMsSum: 0, durationMsMax: 0, chargedUnits: 0,
    });
    await insertRollup(asked, [row(`claude#${alice}`, 3), row(`gpt#${alice}`, 4)]);
    expect((await receive(home, (await forget(home, [one, two])).signed)).status).toBe(200);
    const rows = await rollupOf(asked, `work:a@${home.nodeId}`);
    expect(rows.map(r => r.calls).sort()).toEqual([3, 4]);
    expect(JSON.stringify(rows)).not.toContain('alice');
  }, 60_000);

  it('another server\'s request, and one about a person of a third server, change nothing', async () => {
    const code = tc();
    await both(code);
    const before = JSON.stringify(await at(asked, code));
    // The third server signs with its own key and names an item this server holds with home.
    const own = await receive(third, (await forget(third, [code])).signed);
    expect(own.status).toBe(200);
    expect(JSON.stringify(own.body)).not.toContain('alice');
    expect(JSON.stringify(await at(asked, code))).toBe(before);
    // It signs a step in home's name: the signature is not home's.
    const { signed } = await forget(home, [code]);
    const { signed: forged } = await forget(third, [code]);
    expect((await receive(home, { ...signed, signature: forged.signature })).status).toBe(401);
    expect(JSON.stringify(await at(asked, code))).toBe(before);
    // A row that names a person of the third server, held with home, is not home's to change.
    const odd = tc();
    await workRow(asked, home, 'provider', odd, { requesterGaii: `carol@${third.nodeId}` });
    expect((await receive(home, (await forget(home, [odd])).signed)).status).toBe(200);
    expect((await at(asked, odd))!.requesterGaii).toBe(`carol@${third.nodeId}`);
  }, 60_000);

  it('the same signed request a second time is refused, and so is one for another server or an old one', async () => {
    const [code, second] = [tc(), tc()];
    await both(code);
    const { signed } = await forget(home, [code, second]);
    expect((await receive(home, signed)).status).toBe(200);
    // `second` came after the request was taken: a replay would reach it.
    await both(second);
    expect(await receive(home, signed)).toMatchObject({ status: 401, body: { error: { code: 'REPLAYED' } } });
    expect((await at(asked, second))!.requesterGaii).toBe(alice);
    const { signed: elsewhere } = await signedStep(home, { step: 'forget', tracking_code: second, to_node: third.nodeId, tracking_codes: [second], pseudonym: PSEUDONYM });
    expect((await receive(home, elsewhere)).status).toBe(400);
    const { signed: early } = await forget(home, [second]);
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 10 * 60_000 });
    expect((await receive(home, early)).status).toBe(400);
    vi.useRealTimers();
    expect((await at(asked, second))!.requesterGaii).toBe(alice);
  }, 60_000);

  it('a request of a wrong form changes nothing', async () => {
    const code = tc();
    await both(code);
    for (const pseudonym of [`dave@${home.nodeId}`, 'erased:dave', '', null]) expect((await receive(home, (await forget(home, [code], pseudonym)).signed)).status).toBe(400);
    const { signed } = await signedStep(home, { step: 'forget', tracking_code: code, to_node: asked.nodeId, tracking_codes: Array.from({ length: 201 }, () => code), pseudonym: PSEUDONYM });
    expect((await receive(home, signed)).status).toBe(400);
    expect((await at(asked, code))!.requesterGaii).toBe(alice);
  }, 60_000);

  it('open work keeps the name until it ends, and is asked about again', async () => {
    const [open, done] = [tc(), tc()];
    await both(done);
    await both(open);
    await asked.storage.updateWork(open, { status: 'in_progress' });
    await eraseOwner(home.storage, home.nodeId, 'alice', home.config);
    expect(await runForgetAsks(home.deps)).toEqual({ confirmed: 1, given_up: 0 });
    expect((await at(asked, open))!.requesterGaii).toBe(alice);
    expect((await at(asked, done))!.requesterGaii).toMatch(/^erased:/);
    expect((await forgetStanding(home.storage)).unanswered).toMatchObject([{ node_id: asked.nodeId, waiting: 1, given_up: 0, last: 'open_there', tracking_codes: [open] }]);
    await asked.storage.updateWork(open, { status: 'cancelled' });
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 6 * 60_000 });
    expect(await runForgetAsks(home.deps)).toEqual({ confirmed: 1, given_up: 0 });
    expect((await at(asked, open))!.requesterGaii).toMatch(/^erased:/);
  }, 60_000);
});

describe('a server that does not confirm', () => {
  let home: Server; let asked: Server;
  const start = Date.now();
  const clock = (ms: number) => { vi.useFakeTimers({ toFake: ['Date'], now: start + ms }); };
  beforeEach(async () => {
    vi.useRealTimers();
    await closeServers();
    const run = `${process.pid}-${n++}`;
    home = await makeServer(`aimeat-unit-fq-home-${run}`);
    asked = await makeServer(`aimeat-unit-fq-asked-${run}`);
    link(home, asked);
    await person(home, 'alice', 100);
  }, 60_000);
  afterEach(() => { vi.useRealTimers(); });
  afterAll(closeServers);
  const erased = async (code: string) => {
    const row = { requesterGaii: `alice@${home.nodeId}`, providerGaii: `bob@${asked.nodeId}` };
    await workRow(home, asked, 'requester', code, row);
    await workRow(asked, home, 'provider', code, row);
    await eraseOwner(home.storage, home.nodeId, 'alice', home.config);
  };
  const CODE = 'tc-1766100000777-abcdef12';

  it('is asked with growing waits for seven days, and the operator then sees that it did not confirm', async () => {
    await erased(CODE);
    net.down.add(asked.nodeId);
    net.seen.length = 0;
    // The job runs each minute; every tenth run of it here, for eight days.
    for (let ms = 0; ms <= 8 * DAY; ms += 600_000) { clock(ms); await runForgetAsks(home.deps); }
    const tries = net.seen.length;
    expect(tries).toBeGreaterThan(70);
    expect(tries).toBeLessThan(100);
    const { unanswered, note } = await forgetStanding(home.storage);
    expect(unanswered).toMatchObject([{ node_id: asked.nodeId, waiting: 0, given_up: 1, last: 'no_answer', tracking_codes: [CODE] }]);
    expect(note).toContain(asked.nodeId);
    expect(note).not.toContain('alice');
    // Given up: a server that comes back later is not asked by itself.
    net.down.clear();
    clock(9 * DAY);
    await runForgetAsks(home.deps);
    expect(net.seen).toHaveLength(tries);
  }, 60_000);

  it('that comes back on the sixth day confirms it', async () => {
    await erased(CODE);
    net.down.add(asked.nodeId);
    for (let ms = 0; ms <= 6 * DAY; ms += 3600_000) { clock(ms); await runForgetAsks(home.deps); }
    expect((await forgetStanding(home.storage)).unanswered).toMatchObject([{ waiting: 1, given_up: 0 }]);
    net.down.clear();
    clock(6 * DAY + 3 * 3600_000);
    expect(await runForgetAsks(home.deps)).toEqual({ confirmed: 1, given_up: 0 });
    expect((await asked.storage.getWork(CODE))!.requesterGaii).toMatch(/^erased:/);
    expect((await forgetStanding(home.storage)).unanswered).toEqual([]);
  }, 60_000);

  it('of an earlier version answers that it does not know the step; it is asked again and confirms after its update', async () => {
    await erased(CODE);
    // The answer of a server whose list of steps does not have `forget`: unsigned, 400.
    net.instead.set(asked.nodeId, step => step.step === 'forget'
      ? { status: 400, body: { success: false, error: { code: 'VALIDATION_ERROR', message: 'The step is not an aimeat.work-step/v1 document with its id, tracking code, nodes and time.' } } } : null);
    clock(0);
    expect(await runForgetAsks(home.deps)).toEqual({ confirmed: 0, given_up: 0 });
    expect((await forgetStanding(home.storage)).unanswered).toMatchObject([{ waiting: 1, last: 'not_confirmed' }]);
    net.instead.clear();
    clock(6 * 60_000);
    expect(await runForgetAsks(home.deps)).toEqual({ confirmed: 1, given_up: 0 });
  }, 60_000);

  it('an unsigned 200 in its place does not count as a confirmation', async () => {
    await erased(CODE);
    net.instead.set(asked.nodeId, () => ({ status: 200, body: { success: true, data: {} } }));
    clock(0);
    expect(await runForgetAsks(home.deps)).toEqual({ confirmed: 0, given_up: 0 });
    expect((await asked.storage.getWork(CODE))!.requesterGaii).toBe(`alice@${home.nodeId}`);
  }, 60_000);

  it('nobody is asked about work whose person is still here', async () => {
    await workRow(home, asked, 'requester', CODE, { requesterGaii: `alice@${home.nodeId}`, providerGaii: `bob@${asked.nodeId}` });
    net.seen.length = 0;
    await runForgetAsks(home.deps);
    expect(net.seen).toEqual([]);
  }, 60_000);

  it('many items go in steps of at most 200, and one try serves them all when the server is away', async () => {
    const row = { requesterGaii: `alice@${home.nodeId}`, providerGaii: `bob@${asked.nodeId}` };
    const codes = Array.from({ length: 450 }, (_, i) => `tc-17661000${String(10000 + i)}-abcdef12`);
    for (const code of codes) { await workRow(home, asked, 'requester', code, row); await workRow(asked, home, 'provider', code, row); }
    await eraseOwner(home.storage, home.nodeId, 'alice', home.config);
    net.down.add(asked.nodeId);
    net.seen.length = 0;
    clock(0);
    await runForgetAsks(home.deps);
    expect(net.seen).toHaveLength(1);
    expect((await forgetStanding(home.storage)).unanswered).toMatchObject([{ waiting: 450 }]);
    net.down.clear();
    clock(6 * 60_000);
    expect(await runForgetAsks(home.deps)).toEqual({ confirmed: 450, given_up: 0 });
    expect(net.seen.slice(1).map(s => s.step.tracking_codes!.length)).toEqual([200, 200, 50]);
  }, 60_000);
});

type AnyDb = { prepare(sql: string): { run(...a: unknown[]): unknown; all(...a: unknown[]): unknown[] } } & {
  insertInto(t: string): { values(v: unknown): { execute(): Promise<unknown> } };
  selectFrom(t: string): { selectAll(): { where(c: string, o: string, v: unknown): { execute(): Promise<unknown[]> } } };
};
const dbOf = (s: Server): AnyDb => (s.storage as unknown as { db: AnyDb }).db;

async function insertRollup(s: Server, rows: Array<Record<string, unknown>>): Promise<void> {
  const db = dbOf(s);
  for (const r of rows) {
    const full: Record<string, unknown> = { id: `r-${n++}-${process.pid}`, ...r, updatedAt: new Date().toISOString() };
    if (typeof db.prepare !== 'function') { await db.insertInto('UsageRollup').values(full).execute(); continue; }
    const cols = Object.keys(full);
    db.prepare(`INSERT INTO usage_rollup (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).run(...cols.map(c => full[c]));
  }
}

async function rollupOf(s: Server, coordinate: string): Promise<Array<{ calls: number; counterpartyGhii: string }>> {
  const db = dbOf(s);
  const rows = typeof db.prepare === 'function'
    ? db.prepare('SELECT * FROM usage_rollup WHERE coordinate = ?').all(coordinate)
    : await db.selectFrom('UsageRollup').selectAll().where('coordinate', '=', coordinate).execute();
  return (rows as Array<Record<string, unknown>>).map(r => ({ calls: Number(r.calls), counterpartyGhii: String(r.counterpartyGhii) }));
}
