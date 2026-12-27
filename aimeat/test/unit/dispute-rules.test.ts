/**
 * @file test/unit/dispute-rules.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The rules of a work dispute on one node (security review portion 43), on the real routes
 *   over a real storage of both providers:
 *   1. an escalated dispute stays with the operator when the provider answers it;
 *   2. a new delivery keeps the output it replaces, and is written only while the dispute is active;
 *   3. a refund whose requester's account is gone changes nothing and says so;
 *   4. a person reads and answers a dispute about their own agent's work, another person does not;
 *   5. one writer of the log: writes at the same moment make one whole chain, the timeout job's entries
 *      included, and a resolution writes its ruling, its trust score and its entry with the move;
 *   6. accepting names the offer, and one party writes a bounded number of statements;
 *   7. the provider is told once when a dispute opens and once when it goes to the operator;
 *   10. the operator's list comes in pages, oldest first, at the size a busy node has.
 *
 *   Runs on SQLite in memory, and on PostgreSQL too when DATABASE_URL is set (names carry a run tag).
 * @usage cd aimeat && pnpm exec vitest run test/unit/dispute-rules.test.ts
 *   cd aimeat && node --env-file=.env.test.postgres-kysely --import tsx node_modules/vitest/vitest.mjs run test/unit/dispute-rules.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 43).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { DisputeAuditEntry, Storage, WorkRecord } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { initNodeKeys, initRevocationStorage, issueJWT } from '../../src/auth/jwt.js';
import { initSessionAuth } from '../../src/auth/middleware.js';
import { initStats } from '../../src/services/stats.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { requestIdMiddleware } from '../../src/middleware/request-id.js';
import { disputesRouter } from '../../src/routes/disputes.js';
import { runDisputeTimeoutJob } from '../../src/services/core-jobs/core-jobs.js';
import { computeAuditHash } from '../../src/services/disputes-record/audit.js';
import * as audit from '../../src/services/disputes-record/audit.js';

requirePostgresWhenAsked('dispute-rules');

type TestStorage = Storage & { close(): void | Promise<void> };
const names = ['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])] as const;
const RUN = randomUUID().slice(0, 8);
const NODE_ID = `dispute-rules-${RUN}`;
const DAY = 86_400_000;

/** Every entry's number, link and hash, recomputed from the log as it is read back. */
function faults(log: DisputeAuditEntry[]): string[] {
  const out: string[] = [];
  log.forEach((e, i) => {
    const { hash, ...content } = e;
    if (e.sequence !== i + 1) out.push(`${e.event}: number ${e.sequence} at place ${i + 1}`);
    if (e.previousHash !== (i ? log[i - 1].hash : '0'.repeat(64))) out.push(`${e.event}: link`);
    if (computeAuditHash(content, e.previousHash) !== hash) out.push(`${e.event}: hash`);
  });
  return out;
}

describe.each(names)('%s: the rules of a dispute', (provider) => {
  let storage: TestStorage;
  let config: AimeatConfig;
  let server: http.Server;
  let base = '';
  const tag = provider === 'sqlite' ? 's' : 'p';
  const alice = `alice${RUN}${tag}`;      // asked for the work
  const bob = `bob${RUN}${tag}`;          // whose agent did it
  const carol = `carol${RUN}${tag}`;      // nobody in it
  const ghii = (n: string) => `${n}@${NODE_ID}`;
  const WORKER = `worker#${bob}@${NODE_ID}`;
  const HELPER = `helper#${bob}@${NODE_ID}`;
  const STRANGER = `helper#${carol}@${NODE_ID}`;
  const tokens: Record<string, string> = {};
  const disputeIds: string[] = [];
  const pageIds: string[] = [];

  const call = async (who: string, method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> => {
    const res = await fetch(`${base}${path}`, {
      method, headers: { Authorization: `Bearer ${tokens[who]}`, 'Content-Type': 'application/json' },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    let parsed: unknown = text;
    try { parsed = JSON.parse(text); } catch { /* the test server's own page for a thrown error */ }
    return { status: res.status, body: parsed };
  };
  const balance = async (name: string): Promise<number> => (await storage.getGHII(ghii(name)))?.morselBalance ?? 0;
  const setBalance = async (name: string, n: number): Promise<void> => {
    const cur = await balance(name);
    if (cur > n) await storage.debitBalance(ghii(name), cur - n);
    if (cur < n) await storage.creditBalance(ghii(name), n - cur);
  };
  const logOf = (id: string) => storage.getDisputeAuditLog(id);
  const eventsOf = async (id: string) => (await logOf(id)).map(e => e.event);
  const notices = async (name: string, type: string) => (await storage.listMemory(ghii(name), { prefix: 'notif.', limit: 500 }))
    .map(m => m.value as { type: string; title: string; body: string }).filter(n => n.type === type);

  /** Delivered work of bob's agent for alice (toll 10), with an open dispute on it. */
  async function disputed(): Promise<{ tc: string; id: string }> {
    const tc = `tc-${randomUUID().slice(0, 12)}`;
    const now = new Date().toISOString();
    await storage.createWork({
      trackingCode: tc, status: 'delivered', actionId: `act-${RUN}`, providerGaii: WORKER, requesterGaii: ghii(alice), input: {},
      cost: { toll: 10, networkFee: 1, total: 11, inEscrow: 11 }, ttlExpiresAt: new Date(Date.now() + DAY).toISOString(), createdAt: now, updatedAt: now,
    } as WorkRecord);
    await storage.updateWork(tc, { output: { version: 'first' } });
    const opened = await call(alice, 'POST', `/v1/work/${tc}/dispute`, { reason: 'The output is wrong.' });
    expect(opened.status).toBe(201);
    const id = opened.body.data.dispute_id as string;
    disputeIds.push(id);
    return { tc, id };
  }
  /** An open dispute that is `days` old, as the store holds it. */
  const agedBy = async (days: number, requesterGaii = ghii(alice)) => {
    const old = new Date(Date.now() - days * DAY).toISOString();
    const tc = `tc-${randomUUID().slice(0, 12)}`;
    const id = `dispute-${randomUUID().slice(0, 16)}`;
    await storage.createWork({
      trackingCode: tc, status: 'disputed', actionId: 'a', providerGaii: WORKER, requesterGaii, input: {},
      cost: { toll: 10, networkFee: 1, total: 11, inEscrow: 11 }, ttlExpiresAt: old, createdAt: old, updatedAt: old,
    } as WorkRecord);
    await storage.createDispute({ id, trackingCode: tc, status: 'open', openedBy: ghii(alice), reason: 'Late.', createdAt: old, updatedAt: old });
    disputeIds.push(id);
    return { tc, id };
  };

  beforeAll(async () => {
    storage = await createStorage({
      provider: provider === 'sqlite' ? 'sqlite' : 'postgres-kysely', sqlitePath: ':memory:', dbUrl: process.env.DATABASE_URL,
    }) as TestStorage;
    setThisNodeId(NODE_ID);
    config = { ...loadConfig().config, nodeId: NODE_ID, baseUrl: 'https://node.test' } as AimeatConfig;
    const nodeKeys = await generateKeyPair();
    await initNodeKeys(nodeKeys.publicKey, nodeKeys.privateKey);
    initSessionAuth(storage, config);
    initRevocationStorage(storage, NODE_ID);
    await initStats();
    const now = new Date();
    const mint = async (key: string, sub: string, owner: string, claims: Record<string, unknown>) => {
      const sessionId = `sess-${RUN}${tag}-${key}`;
      await storage.createSession({ sessionId, gaii: sub, owner, issuedAt: now.toISOString(), expiresAt: new Date(now.getTime() + 3_600_000).toISOString() });
      tokens[key] = await issueJWT({ sub, owner, node: NODE_ID, ...claims } as never, 3600, sessionId);
    };
    for (const name of [alice, bob, carol]) {
      const keys = await generateKeyPair();
      const roles = name === carol ? ['owner', 'operator'] : ['owner'];
      await storage.createOwner({ name, displayName: name, publicKey: keys.publicKey, roles, createdAt: now.toISOString() } as never);
      await storage.createGHII({
        username: name, nodeId: NODE_ID, ghii: ghii(name), displayName: name, verificationLevel: 0,
        ownerName: name, morselBalance: 100, createdAt: now.toISOString(), updatedAt: now.toISOString(),
      } as never);
      await mint(name, name, name, { roles });
    }
    for (const [key, gaii, owner] of [['worker', WORKER, bob], ['helper', HELPER, bob], ['stranger', STRANGER, carol]] as const) {
      const keys = await generateKeyPair();
      await storage.createAgent({
        name: gaii.split('#')[0], owner, gaii, capabilities: [], publicKey: keys.publicKey, trustScore: 50, morselBalance: 0,
        defaultScopes: ['work:read', 'work:request', 'work:accept'], createdAt: now.toISOString(), lastSeen: now.toISOString(),
      } as never);
      await mint(key, gaii, owner, { roles: ['agent'], scopes: ['work:read', 'work:request', 'work:accept'] });
    }
    const app = express();
    app.use(express.json());
    app.use(requestIdMiddleware());
    app.use(disputesRouter(config, storage));
    server = await new Promise<http.Server>((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }, 60_000);

  beforeEach(async () => { for (const n of [alice, bob]) await setBalance(n, 100); });

  afterAll(async () => {
    server?.closeAllConnections();
    await new Promise((r) => server.close(() => r(null)));
    for (const name of [alice, bob, carol]) {
      await storage.deleteGHII(ghii(name)).catch(() => false);
      await storage.deleteOwner(name).catch(() => false);
    }
    // The PostgreSQL database outlives the run: the rows this run wrote go with it.
    if (provider === 'postgres-kysely') {
      type Db = { deleteFrom(t: string): { where(c: string, o: string, v: unknown): { execute(): Promise<unknown> } } };
      const { db } = storage as unknown as { db: Db };
      const ids = [...disputeIds, ...pageIds];
      await db.deleteFrom('DisputeAudit').where('disputeId', 'in', ids).execute();
      await db.deleteFrom('Dispute').where('disputeId', 'in', ids).execute();
      await db.deleteFrom('Work').where('requesterGaii', 'in', [ghii(alice), `gone${RUN}@${NODE_ID}`]).execute();
    }
    setThisNodeId(null);
    await storage.close();
  });

  describe('1. an escalated dispute stays with the operator', () => {
    it('a counter-dispute is a statement in the log, and the operator still sees the dispute', async () => {
      const { tc, id } = await disputed();
      expect((await call(alice, 'POST', `/v1/work/${tc}/escalate`)).status).toBe(200);
      const counter = await call('worker', 'POST', `/v1/work/${tc}/counter-dispute`, { reason: 'It follows the order.' });
      expect(counter.status).toBe(200);
      expect(counter.body.data.status).toBe('escalated');
      expect((await storage.getDispute(id))?.status).toBe('escalated');
      expect((await storage.getWork(tc))?.status).toBe('escalated');
      const said = (await logOf(id)).find(e => e.event === 'counter_dispute');
      expect(said?.data.reason).toBe('It follows the order.');
      const list = await call(carol, 'GET', '/v1/admin/disputes?status=escalated&limit=200');
      expect(list.body.data.disputes.map((d: { id: string }) => d.id)).toContain(id);
    });

    it('use kept: a counter-dispute of an open dispute makes it contested', async () => {
      const { tc, id } = await disputed();
      const counter = await call('worker', 'POST', `/v1/work/${tc}/counter-dispute`, { reason: 'It follows the order.' });
      expect(counter.body.data.status).toBe('contested');
      expect((await storage.getDispute(id))?.status).toBe('contested');
      expect((await storage.getWork(tc))?.status).toBe('contested');
    });

    it('a second escalation answers that it waits there already, and writes nothing', async () => {
      const { tc, id } = await disputed();
      await call(alice, 'POST', `/v1/work/${tc}/escalate`);
      const again = await call('worker', 'POST', `/v1/work/${tc}/escalate`);
      expect(again.status).toBe(200);
      expect(again.body.data.already_escalated).toBe(true);
      expect((await eventsOf(id)).filter(e => e === 'escalated')).toHaveLength(1);
    });
  });

  describe('2. a new delivery', () => {
    it('keeps the output it replaces, readable for both parties and the operator', async () => {
      const { tc } = await disputed();
      expect((await call('worker', 'POST', `/v1/work/${tc}/redeliver`, { output: { version: 'second' } })).status).toBe(200);
      expect((await storage.getWork(tc))?.output).toEqual({ version: 'second' });
      for (const who of [alice, bob, carol]) {
        const thread = await call(who, 'GET', `/v1/work/${tc}/dispute`);
        expect(thread.status, who).toBe(200);
        const entry = thread.body.data.messages.find((m: { event: string }) => m.event === 're_delivery');
        expect(entry.data.replaced_output, who).toEqual({ version: 'first' });
      }
    });

    it('is refused once the dispute ended, and the output does not change', async () => {
      const { tc } = await disputed();
      await call(alice, 'POST', `/v1/work/${tc}/withdraw-dispute`);
      const late = await call('worker', 'POST', `/v1/work/${tc}/redeliver`, { output: { version: 'second' } });
      expect(late.status).toBe(404);
      expect(late.body.error.code).toBe('DISPUTE_CLOSED');
      expect((await storage.getWork(tc))?.output).toEqual({ version: 'first' });
    });
  });

  describe('3. a refund needs a receiver', () => {
    it('an accepted fault whose requester has no account here changes nothing and says so', async () => {
      const { tc, id } = await agedBy(1, `gone${RUN}@${NODE_ID}`);
      const out = await call('worker', 'POST', `/v1/work/${tc}/accept-fault`);
      expect(out.status).toBe(409);
      expect(out.body.error.code).toBe('REQUESTER_GONE');
      expect(await balance(bob)).toBe(100);
      expect((await storage.getDispute(id))?.status).toBe('open');
    });

    it('use kept: an accepted fault moves the toll back to the requester', async () => {
      const { tc, id } = await disputed();
      const out = await call('worker', 'POST', `/v1/work/${tc}/accept-fault`);
      expect(out.status).toBe(200);
      expect(out.body.data.refund_morsels).toBe(10);
      expect([await balance(alice), await balance(bob)]).toEqual([110, 90]);
      expect((await storage.getDispute(id))?.ruling?.ruling).toBe('requester_wins');
    });
  });

  describe('4. a person and their agents', () => {
    it('the person reads and answers a dispute about the work of their own agent', async () => {
      const { tc } = await disputed();
      expect((await call(bob, 'GET', `/v1/work/${tc}/dispute`)).status).toBe(200);
      expect((await call(bob, 'POST', `/v1/work/${tc}/counter-dispute`, { reason: 'Mine to answer.' })).status).toBe(200);
      expect((await call(bob, 'POST', `/v1/work/${tc}/offer-partial`, { refund_morsels: 3 })).status).toBe(200);
      expect((await call('helper', 'GET', `/v1/work/${tc}/dispute`)).status).toBe(200);
    });

    it('another person\'s agent, and the other party, are refused the provider\'s moves', async () => {
      const { tc } = await disputed();
      const read = await call('stranger', 'GET', `/v1/work/${tc}/dispute`);
      expect(read.status).toBe(403);
      expect(read.body.error.code).toBe('ACCESS_DENIED');
      for (const who of ['stranger', alice]) {
        const out = await call(who, 'POST', `/v1/work/${tc}/accept-fault`);
        expect(out.status, who).toBe(403);
        expect(out.body.error.code, who).toBe('ACCESS_DENIED');
      }
      expect((await call(bob, 'POST', `/v1/work/${tc}/withdraw-dispute`)).status).toBe(403);
    });
  });

  describe('5. one writer of the log', () => {
    it('ten statements at the same moment make one whole chain', async () => {
      const { tc, id } = await disputed();
      const out = await Promise.all(Array.from({ length: 10 }, (_, i) => call(i % 2 ? 'worker' : bob, 'POST', `/v1/work/${tc}/counter-dispute`, { reason: `Statement ${i}` })));
      expect(out.map(o => o.status)).toEqual(Array(10).fill(200));
      const log = await logOf(id);
      expect(log).toHaveLength(11);
      expect(faults(log)).toEqual([]);
    });

    it('the timeout job writes the same chain, and moves the refund with its ruling and entry', async () => {
      const { tc, id } = await agedBy(31);
      await runDisputeTimeoutJob(config, storage);
      expect((await storage.getDispute(id))?.status).toBe('escalated');
      await runDisputeTimeoutJob(config, storage);
      expect((await storage.getDispute(id))?.status).toBe('resolved');
      expect((await storage.getWork(tc))?.status).toBe('settled');
      expect([await balance(alice), await balance(bob)]).toEqual([110, 90]);
      const log = await logOf(id);
      expect(log.map(e => e.event)).toEqual(['escalated', 'timeout_resolved']);
      expect(faults(log)).toEqual([]);
    });

    it('a log entry that cannot be written leaves the refund and the ruling unwritten', async () => {
      const { tc, id } = await disputed();
      const add = storage.addDisputeAuditEntry.bind(storage);
      storage.addDisputeAuditEntry = async (d, e) => { if (e.event === 'accept_fault') throw new Error('disk full'); return add(d, e); };
      const out = await call('worker', 'POST', `/v1/work/${tc}/accept-fault`);
      storage.addDisputeAuditEntry = add;
      expect(out.status).toBe(500);
      expect([await balance(alice), await balance(bob)]).toEqual([100, 100]);
      const d = await storage.getDispute(id);
      expect(d?.status).toBe('open');
      expect(d?.ruling ?? null).toBeNull();
    });

    it('the check names an entry that does not hold and says from where the chain is whole', async () => {
      const { tc, id } = await disputed();
      // An entry as the timeout job wrote it before 2026-12-23: a hash of its own, not over the canonical form.
      const last = (await logOf(id)).at(-1)!;
      await storage.addDisputeAuditEntry(id, { sequence: 2, event: 'escalated', actor: 'system', timestamp: new Date().toISOString(), data: {}, previousHash: last.hash, hash: 'f'.repeat(64) });
      await call('worker', 'POST', `/v1/work/${tc}/counter-dispute`, { reason: 'After it.' });
      const one = await call(carol, 'GET', `/v1/admin/disputes/${id}`);
      expect(one.body.data.chain).toEqual({ whole: false, whole_from: 3, broken: [{ sequence: 2, event: 'escalated', reasons: ['content'] }] });
      expect(audit.checkAuditChain(await logOf(disputeIds[0])).whole).toBe(true);
    });
  });

  describe('6. offers and the limit on statements', () => {
    it('an acceptance names the offer it read: a lowered offer is refused, and the open one is accepted by its number', async () => {
      const { tc } = await disputed();
      const first = await call('worker', 'POST', `/v1/work/${tc}/offer-partial`, { refund_morsels: 8 });
      const second = await call('worker', 'POST', `/v1/work/${tc}/offer-partial`, { refund_morsels: 1 });
      const byOld = await call(alice, 'POST', `/v1/work/${tc}/accept-partial`, { offer: first.body.data.offer.number });
      expect(byOld.status).toBe(409);
      expect(byOld.body.error.code).toBe('OFFER_CHANGED');
      const unnamed = await call(alice, 'POST', `/v1/work/${tc}/accept-partial`);
      expect(unnamed.status).toBe(409);
      expect(unnamed.body.error.code).toBe('OFFER_CHANGED');
      expect(await balance(alice)).toBe(100);
      const thread = await call(alice, 'GET', `/v1/work/${tc}/dispute`);
      expect(thread.body.data.open_offer).toEqual({ number: second.body.data.offer.number, refund_morsels: 1 });
      const taken = await call(alice, 'POST', `/v1/work/${tc}/accept-partial`, { offer: second.body.data.offer.number });
      expect(taken.status).toBe(200);
      expect(taken.body.data.refund_morsels).toBe(1);
      expect([await balance(alice), await balance(bob)]).toEqual([101, 99]);
    });

    it('use kept: one offer that did not change is accepted without its number', async () => {
      const { tc } = await disputed();
      await call('worker', 'POST', `/v1/work/${tc}/offer-partial`, { refund_morsels: 4 });
      const taken = await call(alice, 'POST', `/v1/work/${tc}/accept-partial`);
      expect(taken.status).toBe(200);
      expect([await balance(alice), await balance(bob)]).toEqual([104, 96]);
    });

    it('a rejected offer cannot be accepted, and an acceptance without an offer ends nothing', async () => {
      const { tc, id } = await disputed();
      expect((await call(alice, 'POST', `/v1/work/${tc}/accept-partial`)).body.error.code).toBe('NO_OPEN_OFFER');
      const offer = await call('worker', 'POST', `/v1/work/${tc}/offer-partial`, { refund_morsels: 4 });
      expect((await call(alice, 'POST', `/v1/work/${tc}/reject-partial`)).status).toBe(200);
      const late = await call(alice, 'POST', `/v1/work/${tc}/accept-partial`, { offer: offer.body.data.offer.number });
      expect(late.status).toBe(409);
      expect(late.body.error.code).toBe('NO_OPEN_OFFER');
      expect((await storage.getDispute(id))?.status).toBe('open');
      expect(await balance(alice)).toBe(100);
    });

    it('one party writes 20 statements; the next is refused, the other party still writes, and the dispute can end', async () => {
      const { tc, id } = await disputed();
      for (let i = 0; i < 20; i++) expect((await call('worker', 'POST', `/v1/work/${tc}/offer-partial`, { refund_morsels: 1 })).status).toBe(200);
      const over = await call('worker', 'POST', `/v1/work/${tc}/counter-dispute`, { reason: 'One more.' });
      expect(over.status).toBe(409);
      expect(over.body.error.code).toBe('DISPUTE_ENTRY_LIMIT');
      expect(await logOf(id)).toHaveLength(21);
      expect((await call(alice, 'POST', `/v1/work/${tc}/reject-partial`)).status).toBe(200);
      expect((await call('worker', 'POST', `/v1/work/${tc}/accept-fault`)).status).toBe(200);
    });
  });

  it('7. the provider\'s person is told once when the dispute opens and once when it goes to the operator', async () => {
    const { tc } = await disputed();
    await call(alice, 'POST', `/v1/work/${tc}/escalate`);
    await call(alice, 'POST', `/v1/work/${tc}/escalate`);
    const about = (list: { title: string }[]) => list.filter(n => n.title.includes(tc));
    const opened = about(await notices(bob, 'dispute_opened')) as { title: string; body: string }[];
    expect(opened).toHaveLength(1);
    expect(opened[0].body).toContain('The output is wrong.');
    expect(about(await notices(bob, 'dispute_escalated'))).toHaveLength(1);
    expect(about(await notices(alice, 'dispute_opened'))).toHaveLength(0);
  });

  it('10. the operator\'s list comes in pages, oldest dispute first, at 1200 disputes', async () => {
    const start = Date.parse('2026-01-01T00:00:00.000Z');
    const made = pageIds;
    for (let i = 0; i < 1200; i++) {
      // Written newest first, and every tenth pair shares its moment, so the order comes from the list.
      const at = new Date(start + Math.floor((1199 - i) / 2) * 1000).toISOString();
      const id = `dispute-pg-${RUN}${tag}-${String(i).padStart(4, '0')}`;
      await storage.createWork({
        trackingCode: `tc-pg-${RUN}${tag}-${i}`, status: 'escalated', actionId: 'a', providerGaii: WORKER, requesterGaii: ghii(alice), input: {},
        cost: { toll: i % 7, networkFee: 0, total: i % 7, inEscrow: 0 }, ttlExpiresAt: at, createdAt: at, updatedAt: at,
      } as WorkRecord);
      await storage.createDispute({ id, trackingCode: `tc-pg-${RUN}${tag}-${i}`, status: 'escalated', openedBy: ghii(alice), reason: 'r', createdAt: at, updatedAt: at });
      made.push(id);
    }
    const seen: { id: string; created_at: string; paid_morsels: number; provider: string }[] = [];
    let cursor = ''; let pages = 0;
    do {
      const page = await call(carol, 'GET', `/v1/admin/disputes?limit=200${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
      expect(page.status).toBe(200);
      expect(page.body.data.disputes.length).toBeLessThanOrEqual(200);
      seen.push(...page.body.data.disputes);
      cursor = page.body.data.next_cursor ?? '';
      pages++;
    } while (cursor && pages < 40);
    const mine = seen.filter(d => made.includes(d.id));
    expect(mine).toHaveLength(1200);
    expect(new Set(seen.map(d => d.id)).size).toBe(seen.length);
    const order = seen.map(d => `${d.created_at}|${d.id}`);
    expect(order).toEqual([...order].sort());
    expect(mine.every(d => d.provider === WORKER && d.paid_morsels === Number(d.id.slice(-4)) % 7)).toBe(true);
    // The default answers one page, not the whole table.
    expect((await call(carol, 'GET', '/v1/admin/disputes')).body.data.disputes).toHaveLength(100);
    for (const bad of ['limit=0', 'limit=201', 'limit=x', 'cursor=nonsense']) {
      const out = await call(carol, 'GET', `/v1/admin/disputes?${bad}`);
      expect(out.status, bad).toBe(400);
      expect(out.body.error.code, bad).toBe('INVALID_INPUT');
    }
  }, 120_000);
});
