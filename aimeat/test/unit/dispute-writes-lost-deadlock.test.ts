/**
 * @file test/unit/dispute-writes-lost-deadlock.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a dispute's writes do when PostgreSQL ends their transaction to break a deadlock, for
 *   example with an account erasure, which takes the work first and the dispute after it: the write runs
 *   again, lands once and answers as usual (security review portion 58). SQLite has one writer and no
 *   deadlock; there the same cases hold the plain write. And a statement that runs beside the erasure of
 *   the account that writes it leaves that account's identity in no log.
 * @usage cd aimeat && pnpm exec vitest run test/unit/dispute-writes-lost-deadlock.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { holdFirst, twoProviders, people, settledOrWaiting, now, NODE, type People, type TestStorage } from './erasure-test-kit.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { escalateDispute, writeCounter, writeOffer, writeRedelivery, writeRejection } from '../../src/services/disputes-record/statements.js';
import { runDisputeTimeoutJob } from '../../src/services/disputes/timeout.js';
import { keepOwed, owedRefund } from '../../src/services/disputes-record/across-records.js';
import { takeOwedRefund } from '../../src/services/federation/work/dispute-refund.js';
import type { DisputeRecord, WorkRecord } from '../../src/storage/interface.js';

requirePostgresWhenAsked('dispute-writes-lost-deadlock');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const config: AimeatConfig = { ...loadConfig().config, nodeId: NODE };

describe.each(names)('a write to a dispute: %s', which => {
  let s: TestStorage;
  let p: People;
  let w: WorkRecord;
  let d: DisputeRecord;
  const restores: Array<() => void> = [];

  /** Bob provided the work, alice's agent asked for it and disputes it. */
  const disputed = async (status: DisputeRecord['status'], daysOld = 0): Promise<void> => {
    const at = new Date(Date.now() - daysOld * 86_400_000).toISOString();
    w = await s.createWork({
      trackingCode: `tc-${randomUUID().slice(0, 12)}`, status: status === 'open' ? 'disputed' : status, actionId: 'a', providerGaii: p.bobGhii, requesterGaii: p.star,
      input: {}, cost: { toll: 10, networkFee: 1, total: 11, inEscrow: 0 }, ttlExpiresAt: at, createdAt: at, updatedAt: at,
    } as unknown as WorkRecord);
    await s.updateWork(w.trackingCode, { output: { text: 'first' } });
    d = await s.createDispute({ id: `dsp-${randomUUID().slice(0, 12)}`, trackingCode: w.trackingCode, status, openedBy: p.star, reason: 'late', createdAt: at, updatedAt: at });
  };
  /** The next log entry is written and then its transaction is ended as PostgreSQL ends the loser of a deadlock. */
  const loseOnce = (): { times: number } => {
    const lost = { times: 0 };
    if (which === 'sqlite') return lost;
    const real = s.addDisputeAuditEntry.bind(s);
    s.addDisputeAuditEntry = async (...a: Parameters<typeof real>) => {
      const stored = await real(...a);
      if (a[0] !== d.id || lost.times++) return stored;
      throw Object.assign(new Error('deadlock detected'), { code: '40P01' });
    };
    restores.push(() => { delete (s as Partial<TestStorage>).addDisputeAuditEntry; });
    return lost;
  };
  const log = async () => (await s.getDisputeAuditLog(d.id)).map(e => e.event);

  beforeEach(async () => {
    setThisNodeId(NODE);
    s = storageOf(which);
    p = await people(s);
  });
  afterEach(() => { for (const r of restores.splice(0)) r(); });

  const STATEMENTS: Record<string, { event: string; write: () => Promise<unknown>; status: string }> = {
    'a counter-statement': { event: 'counter_dispute', write: () => writeCounter(s, d, p.bobGhii, { reason: 'it was on time' }), status: 'contested' },
    'a new delivery': { event: 're_delivery', write: () => writeRedelivery(s, d, p.bobGhii, { text: 'second' }), status: 'open' },
    'an offer': { event: 'partial_offer', write: () => writeOffer(s, d, p.bobGhii, { refund_morsels: 4 }), status: 'open' },
    'a rejection': { event: 'partial_rejected', write: () => writeRejection(s, d, p.star), status: 'open' },
    'an escalation': { event: 'escalated', write: () => escalateDispute(s, d, p.star, {}), status: 'escalated' },
  };

  it.each(Object.entries(STATEMENTS))('%s lands once after a lost deadlock', async (_name, c) => {
    await disputed('open');
    const lost = loseOnce();
    const out = await c.write();
    if (c.event === 'escalated') expect(out).toBe('escalated');
    else expect(out).toMatchObject({ kind: 'written', status: c.status, entry: { event: c.event, sequence: 1 } });
    if (which !== 'sqlite') expect(lost.times, 'ended once, then run again').toBe(2);
    expect(await log()).toEqual([c.event]);
    expect((await s.getDispute(d.id))?.status).toBe(c.status);
    if (c.event === 're_delivery') {
      expect((await s.getWork(w.trackingCode))?.output).toEqual({ text: 'second' });
      expect((await s.getDisputeAuditLog(d.id))[0]?.data.replaced_output, 'the output before the first run, not the one it wrote').toEqual({ text: 'first' });
    }
  });

  it('a timed-out dispute that waits for the operator gets its log entry once after a lost deadlock', async () => {
    await disputed('escalated', 31);
    // The job reads every dispute of the database; this round sees this one only.
    const page = s.listDisputesPage.bind(s);
    s.listDisputesPage = async opts => (await page(opts)).filter(r => r.dispute.id === d.id);
    restores.push(() => { delete (s as Partial<TestStorage>).listDisputesPage; });
    const lost = loseOnce();
    await runDisputeTimeoutJob(config, s);
    if (which !== 'sqlite') expect(lost.times).toBe(2);
    expect(await log()).toEqual(['timeout_waiting_operator']);
    await runDisputeTimeoutJob(config, s);
    expect(await log(), 'a later round is silent').toEqual(['timeout_waiting_operator']);
  });

  it('a refund still owed is taken once after a lost deadlock', async () => {
    await disputed('open');
    await s.creditBalance(p.bobGhii, 10);
    const owed = { dispute_id: d.id, tracking_code: w.trackingCode, peer: 'their-node-001', morsels: 10, since: now() };
    await keepOwed(s, owed);
    const [mine, theirs] = [(await s.getGHII(p.aliceGhii))!.morselBalance ?? 0, (await s.getGHII(p.bobGhii))!.morselBalance ?? 0];
    const lost = loseOnce();
    await takeOwedRefund({ storage: s, config }, owed);
    if (which !== 'sqlite') expect(lost.times).toBe(2);
    expect(await log()).toEqual(['refund_taken']);
    expect((await s.getGHII(p.bobGhii))?.morselBalance).toBe(theirs - 10);
    expect((await s.getGHII(p.aliceGhii))?.morselBalance).toBe(mine + 10);
    expect(await owedRefund(s, d.id)).toBeNull();
    await takeOwedRefund({ storage: s, config }, owed);
    expect((await s.getGHII(p.bobGhii))?.morselBalance, 'nothing is owed any more').toBe(theirs - 10);
  });

  // The counter-statement holds the dispute and wants the work, the erasure the other way round. The
  // erasure waits past PostgreSQL's deadlock check (1 s) first, so the statement is the one ended.
  it('a counter-statement beside the erasure of the other party\'s account is written, and the erasure ends', async () => {
    await disputed('open');
    const held = holdFirst(s, 'transitionWorkStatus', 'before', a => a[0] === w.trackingCode);
    restores.push(held.restore);
    const wrote = writeCounter(s, d, p.bobGhii, { reason: 'it was on time' });
    await held.began;
    const erased = eraseOwner(s, NODE, p.alice, config);
    await settledOrWaiting(erased);
    if (which !== 'sqlite') await new Promise(r => setTimeout(r, 1_500));
    held.release();
    const [out] = await Promise.all([wrote, erased]);
    expect(out).toMatchObject({ kind: 'written', status: 'contested' });
    expect(await log()).toEqual(['counter_dispute']);
    expect((await s.getWork(w.trackingCode))?.status).toBe('contested');
    expect(await s.getOwner(p.alice)).toBeNull();
    expect(JSON.stringify(await s.getDispute(d.id))).not.toContain(p.alice);
  }, 60_000);

  it.each(Object.entries(STATEMENTS))('%s beside the erasure of its own writer leaves no name of them', async (_name, c) => {
    await disputed('open');
    const writer = c.event === 'partial_rejected' || c.event === 'escalated' ? p.alice : p.bob;
    const held = holdFirst(s, 'lockDispute', 'before', a => a[0] === d.id);
    restores.push(held.restore);
    const wrote = c.write().catch((err: Error & { code?: string }) => err.code);
    await held.began;
    const erased = eraseOwner(s, NODE, writer, config);
    await settledOrWaiting(erased);
    held.release();
    await Promise.all([wrote, erased]);
    expect(JSON.stringify(await s.getDisputeAuditLog(d.id))).not.toContain(writer);
  }, 60_000);
});
