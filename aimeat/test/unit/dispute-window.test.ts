/**
 * @file test/unit/dispute-window.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A dispute about delivered work is opened within the operator's number of days from the
 *   delivery (work.dispute_open_days, 30 by default; Jouni, 2026-12-24):
 *   1. work delivered 31 days ago is refused, and nothing is written;
 *   2. the count starts at the delivery, and a later rating does not move it;
 *   3. work delivered 29 days ago is disputed as before, and so is work of a node that sets 0 days;
 *   4. an open dispute goes on, whatever the age of the delivery.
 *
 *   Runs on SQLite in memory, and on PostgreSQL too when DATABASE_URL is set (names carry a run tag).
 * @usage cd aimeat && pnpm exec vitest run test/unit/dispute-window.test.ts
 *   cd aimeat && node --env-file=.env.test.postgres-kysely --import tsx node_modules/vitest/vitest.mjs run test/unit/dispute-window.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage, WorkRecord } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { deliverWork } from '../../src/services/work/lifecycle.js';
import { acceptRedelivery, counterDispute, openDispute, redeliver, type MoveContext } from '../../src/services/disputes/moves.js';

requirePostgresWhenAsked('dispute-window');

type TestStorage = Storage & { close(): void | Promise<void> };
const names = ['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])] as const;
const RUN = randomUUID().slice(0, 8);
const NODE_ID = `dispute-window-${RUN}`;
const DAY = 86_400_000;
const daysAgo = (n: number): string => new Date(Date.now() - n * DAY).toISOString();

describe.each(names)('%s: how long a delivery can be disputed', (provider) => {
  let storage: TestStorage;
  let config: AimeatConfig;
  const tag = provider === 'sqlite' ? 's' : 'p';
  const ALICE = `alice${RUN}${tag}@${NODE_ID}`;
  const WORKER = `worker#bob${RUN}${tag}@${NODE_ID}`;
  const made: string[] = [];

  const as = (who: string, over: Partial<AimeatConfig> = {}): MoveContext =>
    ({ storage, config: { ...config, ...over }, me: who, isParty: (id) => id === who });

  /** Work of bob's agent for alice, as the store holds it. */
  async function work(over: Partial<WorkRecord>): Promise<string> {
    const tc = `tc-${randomUUID()}`;
    await storage.createWork({
      trackingCode: tc, status: 'delivered', actionId: `act-${RUN}`, providerGaii: WORKER, requesterGaii: ALICE, input: {},
      cost: { toll: 10, networkFee: 1, total: 11, inEscrow: 11 }, ttlExpiresAt: new Date(Date.now() + DAY).toISOString(),
      createdAt: daysAgo(60), updatedAt: daysAgo(60), ...over,
    });
    made.push(tc);
    return tc;
  }

  beforeAll(async () => {
    storage = await createStorage({
      provider: provider === 'sqlite' ? 'sqlite' : 'postgres-kysely', sqlitePath: ':memory:', dbUrl: process.env.DATABASE_URL,
    }) as TestStorage;
    setThisNodeId(NODE_ID);
    config = { ...loadConfig().config, nodeId: NODE_ID, baseUrl: 'https://node.test' } as AimeatConfig;
  }, 60_000);

  afterAll(async () => {
    if (provider === 'postgres-kysely') {
      type Db = { deleteFrom(t: string): { where(c: string, o: string, v: unknown): { execute(): Promise<unknown> } } };
      const { db } = storage as unknown as { db: Db };
      await db.deleteFrom('Dispute').where('trackingCode', 'in', made).execute();
      await db.deleteFrom('Work').where('trackingCode', 'in', made).execute();
    }
    await storage.close();
  });

  it('30 days is the default', () => {
    expect(config.disputeOpenDays).toBe(30);
  });

  it('refuses work delivered 31 days ago, and writes nothing', async () => {
    const tc = await work({ deliveredAt: daysAgo(31), updatedAt: daysAgo(31) });
    const out = await openDispute(as(ALICE), tc, 'It was wrong.');
    expect(out).toMatchObject({ ok: false, status: 409, code: 'DISPUTE_WINDOW_CLOSED', details: { open_days: 30 } });
    expect((await storage.getWork(tc))!.status).toBe('delivered');
    expect(await storage.getDisputeByTrackingCode(tc)).toBeNull();
  });

  it('a rating given today does not open the window again', async () => {
    const tc = await work({ status: 'rated', deliveredAt: daysAgo(31), updatedAt: daysAgo(0), rating: { score: 2 } });
    expect(await openDispute(as(ALICE), tc, 'It was wrong.')).toMatchObject({ ok: false, code: 'DISPUTE_WINDOW_CLOSED' });
  });

  it('work stored before deliveries had a time counts from its last change', async () => {
    const old = await work({ updatedAt: daysAgo(31) });
    expect(await openDispute(as(ALICE), old, 'It was wrong.')).toMatchObject({ ok: false, code: 'DISPUTE_WINDOW_CLOSED' });
    const fresh = await work({ updatedAt: daysAgo(2) });
    expect(await openDispute(as(ALICE), fresh, 'It was wrong.')).toMatchObject({ ok: true, status: 201 });
  });

  it('a delivery writes its own time', async () => {
    const tc = await work({ status: 'accepted' });
    const before = Date.now();
    const out = await deliverWork({ storage, config }, WORKER, tc, { version: 'first' });
    expect(out.ok).toBe(true);
    const at = (await storage.getWork(tc))!.deliveredAt!;
    expect(Date.parse(at)).toBeGreaterThanOrEqual(before - 1);
    await storage.updateWork(tc, { status: 'rated', rating: { score: 1 }, updatedAt: new Date(Date.now() + DAY).toISOString() });
    expect((await storage.getWork(tc))!.deliveredAt).toBe(at);
  });

  it('use kept: work delivered 29 days ago is disputed as before', async () => {
    const tc = await work({ deliveredAt: daysAgo(29), updatedAt: daysAgo(29) });
    expect(await openDispute(as(ALICE), tc, 'It was wrong.')).toMatchObject({ ok: true, status: 201 });
    expect((await storage.getWork(tc))!.status).toBe('disputed');
  });

  it('the operator sets the number of days, and 0 leaves the time open', async () => {
    const tc = await work({ deliveredAt: daysAgo(10), updatedAt: daysAgo(10) });
    expect(await openDispute(as(ALICE, { disputeOpenDays: 7 }), tc, 'It was wrong.')).toMatchObject({ ok: false, details: { open_days: 7 } });
    const old = await work({ deliveredAt: daysAgo(400), updatedAt: daysAgo(400) });
    expect(await openDispute(as(ALICE, { disputeOpenDays: 0 }), old, 'It was wrong.')).toMatchObject({ ok: true });
  });

  it('use kept: an open dispute goes on after the days, to its end', async () => {
    const tc = await work({ status: 'disputed', deliveredAt: daysAgo(90), updatedAt: daysAgo(90), output: { version: 'first' } });
    await storage.createDispute({ id: `dispute-${randomUUID()}`, trackingCode: tc, status: 'open', openedBy: ALICE, reason: 'Late.', createdAt: daysAgo(80), updatedAt: daysAgo(80) });
    expect(await counterDispute(as(WORKER), tc, 'It was right.')).toMatchObject({ ok: true });
    expect(await redeliver(as(WORKER), tc, { version: 'second' })).toMatchObject({ ok: true });
    expect(await acceptRedelivery(as(ALICE), tc)).toMatchObject({ ok: true });
    expect((await storage.getWork(tc))!).toMatchObject({ status: 'settled', output: { version: 'second' } });
  });
});
