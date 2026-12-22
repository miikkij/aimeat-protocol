/**
 * @file test/unit/ai-allowance-service-record.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The allowance on the node's shared AI key is the operator's record, so its account may
 *   not write it (security review portion 31, F-26de5f11ee), on a real SQLite store:
 *   - DENIAL: a write of `ai-usage.allowance.<account>` through the memory routes, by the account
 *     holder in person, changes neither the allowance nor what the node's key may pay;
 *   - MOVE: the record an account has today keeps its value through the update, once, a visitor
 *     account's too, and a value nothing legitimate writes is read as 0;
 *   - OWNERSHIP: the account export carries the record and the erasure removes it;
 *   - USAGE: the starter is granted once and debits count, before and after the move.
 * @usage cd aimeat && pnpm exec vitest run test/unit/ai-allowance-service-record.test.ts
 * @version-history
 *   v1.1.0 -- 2026-12-22 -- A process stopped in the middle of the move, and a node whose id is one word.
 *   v1.0.0 -- 2026-12-22 -- Initial.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import express, { Router } from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { memoryRouter } from '../../src/routes/memory.js';
import { registerOwnerExportRoute } from '../../src/routes/owners/export.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { readAllowance, debitAllowance, nodeKeyStanding, remainingOf, moveAllowancesOnce } from '../../src/services/ai/allowance.js';
import { serviceMoveStepKey } from '../../src/services/service-records.js';
import { claimLapsed, killedDuring } from '../helpers/killed-during.js';

const N = 'aimeat-allowance-test-001';
const ALICE = `alice@${N}`;
const VISITOR = 'carol@other-node-001';
const KEY = (ghii: string) => `ai-usage.allowance.${ghii}`;
const stamp = '2026-12-01T12:00:00.000Z';

describe('the allowance on the node key is not the account\'s to write', () => {
  let storage: SqliteStorage;
  let config: AimeatConfig;
  let server: http.Server;
  let base: string;
  const s = (): Storage => storage as unknown as Storage;
  const old = async (ghii: string, value: Record<string, unknown>) => storage.setMemory({
    key: KEY(ghii), ownerGaii: ghii, value, visibility: 'private', tags: ['ai', 'allowance'], ttlHours: null, version: 3, createdAt: stamp, updatedAt: stamp,
  });
  const today = () => new Date().toISOString().slice(0, 10);

  beforeEach(async () => {
    setThisNodeId(null);
    storage = new SqliteStorage(':memory:');
    config = { ...loadConfig().config, nodeId: N, chatFreeAllowanceUsd: 1, aiNodeKeyWhenSpent: 'refuse', openrouterInstanceKey: '' } as AimeatConfig;
    await storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk', roles: ['owner'], createdAt: stamp });
    await storage.createGHII({ username: 'alice', nodeId: N, ghii: ALICE, displayName: 'alice', ownerName: 'alice', verificationLevel: 0, totpEnabled: false, createdAt: stamp, updatedAt: stamp } as never);
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { req.auth = { sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] } as never; next(); });
    app.use(memoryRouter(config, s()));
    const owners = Router();
    registerOwnerExportRoute(owners, config, s());
    app.use(owners);
    server = http.createServer(app);
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterEach(async () => { await new Promise<void>(r => server.close(() => r())); storage.close(); });

  const write = async (value: unknown) => {
    const res = await fetch(`${base}/v1/memory`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key: KEY(ALICE), value }) });
    return { status: res.status, text: await res.text() };
  };

  it('DENIAL: an account that spent its allowance and writes itself a new one is still refused on the node key', async () => {
    await moveAllowancesOnce(s(), config);
    await debitAllowance(s(), config, ALICE, 1);
    expect(await nodeKeyStanding(s(), config, ALICE)).toMatchObject({ mayPay: false, reason: 'allowance-spent' });
    await write({ granted_usd: 1000, spent_usd: 0, free_granted: true, updated_at: stamp });
    expect(await nodeKeyStanding(s(), config, ALICE)).toMatchObject({ mayPay: false, reason: 'allowance-spent' });
    expect(await readAllowance(s(), config, ALICE)).toMatchObject({ granted_usd: 1, spent_usd: 1 });
  });

  it('DENIAL: a daily count the account set to nothing does not open the operator\'s daily limit', async () => {
    const limits = { ...config, chatFreeAllowanceUsd: 0, aiNodeKeyWhenSpent: 'limits', aiNodeKeyAccountDailyUsd: 1, aiNodeKeyNodeDailyUsd: 100 } as AimeatConfig;
    await moveAllowancesOnce(s(), limits);
    await debitAllowance(s(), limits, ALICE, 2);
    await write({ granted_usd: 0, spent_usd: 0, free_granted: true, updated_at: stamp, day: today(), day_spent_usd: 0 });
    expect(await nodeKeyStanding(s(), limits, ALICE)).toMatchObject({ mayPay: false, reason: 'account-daily-limit' });
  });

  it('MOVE: today\'s standing survives the update, a visitor\'s too; the old row is gone; it runs once', async () => {
    await old(ALICE, { granted_usd: 1, spent_usd: 0.75, free_granted: true, updated_at: stamp, day: today(), day_spent_usd: 0.25 });
    await old(VISITOR, { granted_usd: 1, spent_usd: 1, free_granted: true, updated_at: stamp });
    expect(await moveAllowancesOnce(s(), config)).toMatchObject({ ran: true, moved: 2, kept: 0 });
    expect(await storage.getMemory(ALICE, KEY(ALICE))).toBeNull();
    expect(await storage.getMemory(VISITOR, KEY(VISITOR))).toBeNull();
    const rec = await readAllowance(s(), config, ALICE);
    expect(rec).toMatchObject({ granted_usd: 1, spent_usd: 0.75, day_spent_usd: 0.25 });
    expect(remainingOf(await readAllowance(s(), config, VISITOR))).toBe(0);
    expect(await moveAllowancesOnce(s(), config)).toMatchObject({ ran: false });
  });

  it('MOVE: until the step has run the old record still counts, and a debit continues from it', async () => {
    await old(ALICE, { granted_usd: 1, spent_usd: 0.6, free_granted: true, updated_at: stamp });
    expect((await readAllowance(s(), config, ALICE)).spent_usd).toBe(0.6);
    await debitAllowance(s(), config, ALICE, 0.3);
    expect((await readAllowance(s(), config, ALICE)).spent_usd).toBeCloseTo(0.9, 9);
  });

  it('MOVE: an amount no call and no grant can write (negative, not a number) counts as 0', async () => {
    await old(ALICE, { granted_usd: 1, spent_usd: -500, free_granted: true, updated_at: stamp });
    await moveAllowancesOnce(s(), config);
    expect(remainingOf(await readAllowance(s(), config, ALICE))).toBe(1);
  });

  it('DENIAL: a visitor account\'s own memory is not read for its allowance, before the move either', async () => {
    await old(VISITOR, { granted_usd: 1000, spent_usd: 0, free_granted: true, updated_at: stamp });
    expect(remainingOf(await readAllowance(s(), config, VISITOR))).toBe(1);
  });

  it('OWNERSHIP: the account export carries the record, and the erasure removes it', async () => {
    await debitAllowance(s(), config, ALICE, 0.25);
    const exp = await (await fetch(`${base}/v1/owners/alice/export`)).json() as { data: { memories: Array<{ key: string; value: { spent_usd?: number } }> } };
    expect(exp.data.memories.find(m => m.key === KEY(ALICE))?.value.spent_usd).toBe(0.25);
    await eraseOwner(s(), N, 'alice', config);
    expect((await storage.listAllMemory({ prefix: 'ai-usage.allowance.', archived: 'include' })).items.filter(r => r.ownerGaii.includes(ALICE))).toEqual([]);
  });

  it('USAGE: the starter is granted once and debits count on an account with no record', async () => {
    await moveAllowancesOnce(s(), config);
    expect(remainingOf(await readAllowance(s(), config, ALICE))).toBe(1);
    await Promise.all(Array.from({ length: 10 }, () => debitAllowance(s(), config, ALICE, 0.05)));
    expect(remainingOf(await readAllowance(s(), config, ALICE))).toBeCloseTo(0.5, 9);
    expect(await nodeKeyStanding(s(), config, ALICE)).toMatchObject({ mayPay: true });
  });

  describe('a process that stops in the middle of the move', () => {
    const BOB = `bob@${N}`;
    const toService = (rec: { ownerGaii: string }) => rec.ownerGaii.startsWith('svc:');
    const move = () => moveAllowancesOnce(s(), config);
    const lapse = () => claimLapsed(s(), N, serviceMoveStepKey('ai-usage.allowance.'));

    it.each([false, true])('DENIAL: an allowance the account writes itself while the claim stands is worth no more than the starter (after 15 minutes: %s)', async (later) => {
      await old(BOB, { granted_usd: 1, spent_usd: 0.2, free_granted: true, updated_at: stamp });
      await killedDuring(s(), move, 'createMemoryIfAbsent', toService);
      expect(await move()).toMatchObject({ ran: false });
      expect((await write({ granted_usd: 1000, spent_usd: 0, free_granted: true, updated_at: stamp })).status).toBeLessThan(300);
      if (later) { await lapse(); expect(await move()).toMatchObject({ ran: true }); }
      expect((await nodeKeyStanding(s(), config, ALICE)).headroomUsd).toBeLessThanOrEqual(1);
      await debitAllowance(s(), config, ALICE, 0.9);
      expect(remainingOf(await readAllowance(s(), config, ALICE))).toBeCloseTo(0.1, 6);
      if (!later) { await lapse(); expect(await move()).toMatchObject({ ran: true }); }
      expect(remainingOf(await readAllowance(s(), config, ALICE))).toBeCloseTo(0.1, 6);
    });

    it.each([false, true])('DENIAL: a spent allowance rewritten while the claim stands gives at most one starter (after 15 minutes: %s)', async (later) => {
      await old(ALICE, { granted_usd: 1, spent_usd: 1, free_granted: true, updated_at: stamp });
      await killedDuring(s(), move, 'createMemoryIfAbsent', toService);
      await write({ granted_usd: 1000, spent_usd: 1, free_granted: false, updated_at: stamp, day: today(), day_spent_usd: 0 });
      if (later) { await lapse(); await move(); }
      expect(remainingOf(await readAllowance(s(), config, ALICE))).toBeLessThanOrEqual(1);
      await debitAllowance(s(), config, ALICE, 1);
      if (!later) { await lapse(); await move(); }
      // Once: what it wrote is read one time, and the debit after it holds.
      await write({ granted_usd: 1000, spent_usd: 0, free_granted: true, updated_at: stamp });
      expect(await nodeKeyStanding(s(), config, ALICE)).toMatchObject({ mayPay: false, reason: 'allowance-spent' });
    });

    it.each([['createMemoryIfAbsent', false], ['createMemoryIfAbsent', true], ['deleteMemory', false], ['deleteMemory', true]] as const)(
      'KEPT: today\'s standing survives a stop at %s, at the next start and when the step runs (after 15 minutes: %s)', async (method, later) => {
        await old(ALICE, { granted_usd: 1, spent_usd: 0.75, free_granted: true, updated_at: stamp });
        await killedDuring(s(), move, method, ((first: unknown) => (typeof first === 'string' ? first === ALICE : toService(first as { ownerGaii: string }))) as never);
        if (later) { await lapse(); expect(await move()).toMatchObject({ ran: true }); }
        expect(remainingOf(await readAllowance(s(), config, ALICE))).toBeCloseTo(0.25, 9);
        await debitAllowance(s(), config, ALICE, 0.1);
        if (!later) { await lapse(); await move(); }
        expect(remainingOf(await readAllowance(s(), config, ALICE))).toBeCloseTo(0.15, 9);
      });
  });

  describe.each(['mynode', 'localhost'])('on a node whose id is one word (%s)', (nodeId) => {
    const ghii = `alice@${nodeId}`;
    beforeEach(() => { config = { ...config, nodeId }; });

    it('DENIAL: the starter is granted once and debits count, before and after the boot step', async () => {
      expect(remainingOf(await readAllowance(s(), config, ghii))).toBe(1);
      expect(await debitAllowance(s(), config, ghii, 0.3)).toMatchObject({ spent_usd: 0.3 });
      expect(await moveAllowancesOnce(s(), config)).toMatchObject({ ran: true });
      expect(remainingOf(await readAllowance(s(), config, ghii))).toBeCloseTo(0.7, 9);
      await debitAllowance(s(), config, ghii, 0.7);
      expect(await nodeKeyStanding(s(), config, ghii)).toMatchObject({ mayPay: false, reason: 'allowance-spent' });
    });
  });
});
