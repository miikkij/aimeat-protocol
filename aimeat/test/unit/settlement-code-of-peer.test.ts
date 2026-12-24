/**
 * @file test/unit/settlement-code-of-peer.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A settlement's tracking code belongs to the node that sent it (security review portion
 *   43, F-8b7cb52944), and a peer's texts are cut to a fixed length (F-707d1268a3), on the real route
 *   with signed settlements of two peers: the same code of two peers credits both, a repeated one of
 *   one peer credits once, a code that carries another node's id is refused, and codes with and without
 *   a prefix go on working. Runs on SQLite in memory, and on PostgreSQL too when DATABASE_URL is set.
 * @usage cd aimeat && pnpm exec vitest run test/unit/settlement-code-of-peer.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 43).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';

const lines: string[] = [];
vi.mock('../../src/utils/logger.js', () => {
  const keep = (m: unknown, x?: unknown) => { lines.push(`${String(m)} ${JSON.stringify(x ?? '')}`); };
  return { logger: { warn: keep, info: keep, error: keep, debug: () => undefined } };
});

import { requirePostgresWhenAsked } from './postgres-arm.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { generateKeyPair, sign } from '../../src/auth/keypair.js';
import { requestIdMiddleware } from '../../src/middleware/request-id.js';
import { federationSettlementsRouter } from '../../src/routes/federation-settlements.js';
import type { PeerInfo } from '../../src/services/federation.js';
import { NS_SETTLEMENT, writePeerSettlementCeiling } from '../../src/services/settlement-ceiling.js';

requirePostgresWhenAsked('settlement-code-of-peer');

type TestStorage = Storage & { close(): void | Promise<void> };
const providers = ['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])] as const;

describe.each(providers)('%s: settlements of two peers', (provider) => {
  const RUN = randomUUID().slice(0, 8);
  const NODE = `settle-here-${RUN}`;
  const ONE = `settle-one-${RUN}`;
  const TWO = `settle-two-${RUN}`;
  const BOB = `bob${RUN}@${NODE}`;
  const keys = new Map<string, string>();
  let storage: TestStorage;
  let server: http.Server;
  let base = '';
  let before = 0;

  const settle = async (from: string, trackingCode: string, over: Record<string, unknown> = {}) => {
    const body: Record<string, unknown> = { from_node: from, to_node: NODE, gaii: BOB, amount: 10, tracking_code: trackingCode, reason: 'work done', timestamp: new Date().toISOString(), ...over };
    body.signature = await sign(keys.get(from)!, JSON.stringify(body));
    const res = await fetch(`${base}/v1/federation/settle`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { status: res.status, body: await res.json() as any };
  };
  const balance = async () => (await storage.getGHII(BOB))!.morselBalance!;
  const settled = async () => (await storage.getTransactions(BOB)).filter(t => t.type === 'federation_settlement');

  beforeAll(async () => {
    storage = await createStorage({ provider: provider === 'sqlite' ? 'sqlite' : 'postgres-kysely', sqlitePath: ':memory:', dbUrl: process.env.DATABASE_URL }) as TestStorage;
    const config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://here.test' } as AimeatConfig;
    const now = new Date().toISOString();
    const peers = new Map<string, PeerInfo>();
    for (const id of [ONE, TWO]) {
      const k = await generateKeyPair();
      keys.set(id, k.privateKey);
      peers.set(id, { nodeId: id, url: `https://${id}.test`, publicKey: k.publicKey, status: 'active', addedAt: now, lastSeen: now, allowSettlement: true, allowRouting: true, peerMode: 'federation' } as unknown as PeerInfo);
      // Their own ceiling, so what other tests of this database settled today does not count here.
      await writePeerSettlementCeiling(storage, id, 1000, 'test');
    }
    await storage.createOwner({ name: `bob${RUN}`, displayName: 'bob', publicKey: 'x', roles: ['owner'], createdAt: now } as never);
    await storage.createGHII({ username: `bob${RUN}`, nodeId: NODE, ghii: BOB, displayName: 'bob', verificationLevel: 0, ownerName: `bob${RUN}`, totpEnabled: false, morselBalance: 0, loginCount: 0, createdAt: now, updatedAt: now } as never);
    const app = express();
    app.use(express.json());
    app.use(requestIdMiddleware());
    app.use(federationSettlementsRouter(config, storage, peers));
    server = await new Promise<http.Server>((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }, 60_000);
  beforeEach(async () => { before = await balance(); lines.length = 0; });

  afterAll(async () => {
    server?.closeAllConnections();
    await new Promise((r) => server.close(() => r(null)));
    for (const m of await storage.listMemory(NS_SETTLEMENT, { limit: 500 })) if (m.key.includes(RUN)) await storage.deleteMemory(NS_SETTLEMENT, m.key);
    if (provider === 'postgres-kysely') {
      const { db } = storage as unknown as { db: { deleteFrom(t: string): { where(c: string, o: string, v: unknown): { execute(): Promise<unknown> } } } };
      await db.deleteFrom('Transaction').where('gaii', '=', BOB).execute();
    }
    await storage.deleteGHII(BOB).catch(() => false);
    await storage.deleteOwner(`bob${RUN}`).catch(() => false);
    await storage.close();
  });

  it('two peers use the same code: the person gets both, and each repeats as processed', async () => {
    const code = `invoice-1-${RUN}`;
    expect((await settle(ONE, code)).status).toBe(200);
    expect((await settle(TWO, code)).status).toBe(200);
    expect(await balance()).toBe(before + 20);
    for (const from of [ONE, TWO]) {
      const again = await settle(from, code);
      expect([again.status, again.body.error.code]).toEqual([409, 'CONFLICT']);
    }
    expect(await balance()).toBe(before + 20);
    expect((await settled()).filter(t => t.trackingCode?.endsWith(code)).map(t => t.counterpartyGaii).sort()).toEqual([ONE, TWO].sort());
  });

  it('the same moment: two peers with one code, three copies each, credit each peer once', async () => {
    const code = `invoice-2-${RUN}`;
    const answers = await Promise.all([ONE, TWO, ONE, TWO, ONE, TWO].map(from => settle(from, code)));
    expect(answers.map(a => a.status).sort()).toEqual([200, 200, 409, 409, 409, 409]);
    expect(await balance()).toBe(before + 20);
  });

  it('a code that carries another node\'s id is refused, and that node\'s own settlement still arrives', async () => {
    const code = `${TWO}/invoice-3-${RUN}`;
    const taken = await settle(ONE, code);
    expect([taken.status, taken.body.error.code]).toEqual([400, 'INVALID_INPUT']);
    const mine = await settle(ONE, `${NODE}/invoice-3-${RUN}`);
    expect([mine.status, mine.body.error.code]).toEqual([400, 'INVALID_INPUT']);
    expect(await balance()).toBe(before);
    expect((await settle(TWO, code)).status).toBe(200);
    expect(await balance()).toBe(before + 10);
  });

  it('use kept: a code with the sender\'s own id, one without, and one with a slash of its own are credited and filed as before', async () => {
    for (const code of [`${ONE}/tc-4-${RUN}`, `tc-5-${RUN}`, `2026/6-${RUN}`]) {
      expect((await settle(ONE, code)).status).toBe(200);
      expect((await settled()).some(t => t.trackingCode === `settle:${code}`)).toBe(true);
      expect((await settle(ONE, code)).status).toBe(409);
    }
    expect(await balance()).toBe(before + 30);
  });

  it('a code past 500 characters is refused, and one of 500 is taken', async () => {
    const at = `t-${RUN}-`.padEnd(500, 'x');
    const long = await settle(ONE, `${at}x`);
    expect([long.status, long.body.error.code]).toEqual([400, 'INVALID_INPUT']);
    expect(await balance()).toBe(before);
    expect((await settle(ONE, at)).status).toBe(200);
    expect(await balance()).toBe(before + 10);
  });

  it('a refused settlement keeps the peer\'s texts cut and on one line, in the record and in the log', async () => {
    const text = `for bob\nSECOND LINE ${'y'.repeat(5000)}`;
    const over = await settle(ONE, `tc-7-${RUN}-${'z'.repeat(400)}`, { amount: 5000, reason: text });
    expect([over.status, over.body.error.code]).toEqual([429, 'QUOTA_EXCEEDED']);
    expect(await balance()).toBe(before);
    const day = new Date().toISOString().slice(0, 10);
    const kept = (await storage.getMemory(NS_SETTLEMENT, `refused.${ONE}.${day}`))!.value as { items: Array<{ tracking_code: string; reason: string }> };
    const item = kept.items.at(-1)!;
    expect(item.reason).toBe(`for bob SECOND LINE ${'y'.repeat(480)}…`);
    expect(item.tracking_code).toHaveLength(201);
    for (const l of lines) expect(l.length).toBeLessThan(2000);
    expect(lines.some(l => l.includes('refused by the daily ceiling'))).toBe(true);
  });
});
