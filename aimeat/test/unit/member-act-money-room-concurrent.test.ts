/**
 * @file test/unit/member-act-money-room-concurrent.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The person's money limit for forwarded calls (`federation.work.budget`
 *   `money_per_day`, Core FED-53, member-act/forward.ts and money.ts) holds for two forwarded calls of
 *   the person at the same moment: the room each call carries is read before either receipt is
 *   recorded, so each may be charged the whole room. The other server is a stub that honours the room
 *   it is sent exactly; the home's code path (forwardToolCall, moneyRoomOf, recordMoneyOut) is the
 *   real one over a real storage. A plain local run without DATABASE_URL checks SQLite only.
 * @usage cd aimeat && pnpm exec vitest run test/unit/member-act-money-room-concurrent.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-16 — Initial (change-prover run of federation phase A.3).
 */
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { rmSync, existsSync } from 'node:fs';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';

requirePostgresWhenAsked('member-act-money-room-concurrent.test.ts');

const HOME = 'aimeat-unit-home-002';
const PEER = 'aimeat-unit-visit-002';
const PRICE = 250_000;

/** The other server: it waits until two calls are in, then charges each one PRICE when its room allows. */
const waiting: Array<() => void> = [];
vi.mock('../../src/utils/peer-fetch.js', () => ({
  peerFetch: async (_url: string, init: { body: string }) => {
    const body = JSON.parse(init.body) as { request_id: string; ghii: string; agent: string; tool: string; money_room?: Record<string, number> };
    await new Promise<void>(r => { waiting.push(r); if (waiting.length === 2) for (const w of waiting.splice(0)) w(); });
    const charged = (body.money_room?.EUR ?? Infinity) >= PRICE;
    const receipt = {
      request_id: body.request_id, node: PEER, home: HOME, ghii: body.ghii, agent: body.agent, tool: body.tool,
      status: 200, result_hash: 'x', at: new Date().toISOString(),
      ...(charged ? { money: [{ id: `tc-${body.request_id}`, amount: PRICE, currency: 'EUR' }] } : {}), signature: 's',
    };
    const json = { data: { ok: charged, ...(charged ? { result: { done: true } } : { error: { code: 'SETTLEMENT_FAILED', message: 'home_money_limit' } }), status: charged ? 200 : 402, receipt } };
    return { ok: true, status: 200, headers: new Headers(), text: JSON.stringify(json), json };
  },
}));
vi.mock('../../src/services/signed-node-request.js', async (orig) => ({ ...(await orig<object>()), signNodeRequest: async () => ({ 'x-signature': 'sig' }) }));
vi.mock('../../src/services/federation/member-act/internal/consent.js', async (orig) => ({ ...(await orig<object>()), hasActConsent: async () => true }));
vi.mock('../../src/services/identity/person-store.js', async (orig) => ({ ...(await orig<object>()), homeLogOf: async () => ({ id: undefined }) }));
vi.mock('../../src/services/federation/work/requester.js', async (orig) => ({ ...(await orig<object>()), workSpentToday: async () => 0 }));
vi.mock('../../src/services/federation/member-act/memberships.js', async (orig) => ({ ...(await orig<object>()), recordMemberships: async () => {} }));
vi.mock('../../src/services/usage/usage-buffer.js', async (orig) => ({ ...(await orig<object>()), recordUsageCall: () => {} }));
vi.mock('../../src/services/federation/member-act/wire.js', async (orig) => ({ ...(await orig<object>()), receiptValid: async () => true }));

const { forwardToolCall } = await import('../../src/services/federation/member-act/forward.js');
const { USE_BUDGET_KEY } = await import('../../src/services/federation/member-act/internal/pacing.js');
const { utcDayOf } = await import('../../src/services/federation/member-act/use-counter.js');
const { updateRecord } = await import('../../src/services/record-cas.js');

const SQLITE_PATH = `./test/.money-room-${process.pid}.db`;
const PG_URL = process.env.DATABASE_URL ?? '';
const provs: Array<{ name: string; storage: Storage }> = [];

beforeAll(async () => {
  provs.push({ name: 'sqlite', storage: await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH }) });
  if (PG_URL) provs.push({ name: 'postgres-kysely', storage: await createStorage({ provider: 'postgres-kysely', dbUrl: PG_URL }) });
}, 60_000);

afterAll(async () => {
  for (const { storage } of provs) await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
  for (const suffix of ['', '-wal', '-shm']) {
    const p = SQLITE_PATH + suffix;
    if (existsSync(p)) { try { rmSync(p); } catch { /* the test's own scratch file */ } }
  }
});

describe('the person\'s money limit under two forwarded calls at once', () => {
  it('the charges of two concurrent calls stay within money_per_day', async () => {
    const charged: Record<string, number> = {};
    for (const { name, storage } of provs) {
      const person = `dave${Date.now().toString(36)}@${HOME}`;
      const at = new Date().toISOString();
      await storage.createGHII({ username: person.split('@')[0], nodeId: HOME, ghii: person, displayName: 'Dave', verificationLevel: 0, ownerName: person.split('@')[0], createdAt: at, updatedAt: at, morselBalance: 0 } as never);
      // The person allows one call's price a day in money on other servers.
      await updateRecord(storage, person, USE_BUDGET_KEY, v => v as object, () => ({ money_per_day: { EUR: PRICE } }), { tag: 'test' });
      const deps = { storage, config: { nodeId: HOME, baseUrl: 'http://localhost' } as never, peers: new Map([[PEER, { nodeId: PEER, url: 'http://peer.test', status: 'active', publicKey: 'k' }]]) as never };
      const caller = { principal: `claude#${person}`, ownerGhii: person, scopes: ['*'] };
      const call = () => forwardToolCall(deps, caller, { node: PEER, tool: 'aimeat_app_tool_invoke', input: { owner: 'alice', app: 'a.html', tool: 'sold' } });
      const [a, b] = await Promise.all([call(), call()]);
      const tally = ((await storage.getMemory(person, `federation.work.money.${utcDayOf()}`))?.value ?? {}) as Record<string, number>;
      expect([a.ok, b.ok], name).toContain(true);
      charged[name] = tally.EUR ?? 0;
    }
    expect(charged).toEqual(Object.fromEntries(provs.map(p => [p.name, PRICE])));
  });
});
