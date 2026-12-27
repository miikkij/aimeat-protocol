/**
 * @file test/unit/dispute-opening-lost-deadlock.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Opening a dispute, and one entry added to its log alone, when PostgreSQL ends their
 *   transaction to break a deadlock: the write runs again by itself, lands once, and answers as usual.
 *   SQLite has one writer and no deadlock, so there the cases hold the plain write and that the transaction
 *   asks to be run again. Kept: two openings at one moment make one dispute, only the requester opens one,
 *   and another failure is not tried again and leaves nothing.
 * @usage cd aimeat && pnpm exec vitest run test/unit/dispute-opening-lost-deadlock.test.ts
 *   PostgreSQL too: node --env-file=.env.test.postgres-kysely node_modules/vitest/vitest.mjs run test/unit/dispute-opening-lost-deadlock.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion U3).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, people, now, NODE, type People, type TestStorage } from './erasure-test-kit.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { appendAuditEntry } from '../../src/services/disputes-record/audit.js';
import { openDispute } from '../../src/services/disputes/moves.js';
import type { WorkRecord } from '../../src/storage/interface.js';

requirePostgresWhenAsked('dispute-opening-lost-deadlock');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const config: AimeatConfig = { ...loadConfig().config, nodeId: NODE };

describe.each(names)('opening a dispute: %s', which => {
  let s: TestStorage;
  let p: People;
  let w: WorkRecord;

  beforeEach(async () => {
    setThisNodeId(NODE);
    s = storageOf(which);
    p = await people(s);
    const at = now();
    w = await s.createWork({
      trackingCode: `tc-${randomUUID().slice(0, 12)}`, status: 'delivered', actionId: 'a', providerGaii: p.bobGhii, requesterGaii: p.star,
      input: {}, cost: { toll: 10, networkFee: 1, total: 11, inEscrow: 0 }, ttlExpiresAt: at, createdAt: at, updatedAt: at,
    } as unknown as WorkRecord);
  });
  afterEach(() => { vi.restoreAllMocks(); });

  const open = (me = p.star, reason = 'late') => openDispute({ storage: s, config, me, isParty: identity => identity === me }, w.trackingCode, reason);
  const disputeNow = async () => (await s.getDisputeByTrackingCode(w.trackingCode))!;
  const log = async () => (await s.getDisputeAuditLog((await disputeNow()).id)).map(e => [e.sequence, e.event]);
  /** The next log entry is written, and then its transaction ends with `err`. */
  const endOnce = (err: Error): { times: number } => {
    const lost = { times: 0 };
    const real = s.addDisputeAuditEntry.bind(s);
    vi.spyOn(s, 'addDisputeAuditEntry').mockImplementation(async (...a) => {
      const stored = await real(...a);
      if (lost.times++) return stored;
      throw err;
    });
    return lost;
  };
  const deadlock = () => Object.assign(new Error('deadlock detected'), { code: '40P01' });
  /** Whether the outermost transaction of `work` asks to be run again after a lost deadlock. */
  const asksAgain = async (work: () => Promise<unknown>): Promise<boolean> => {
    const spy = vi.spyOn(s, 'transaction');
    await work();
    const first = spy.mock.calls[0]?.[1];
    spy.mockRestore();
    return first?.againOnDeadlock === true;
  };

  it('the opening runs again after a lost deadlock and makes one dispute with one entry', async () => {
    if (which === 'sqlite') {
      expect(await asksAgain(open)).toBe(true);
    } else {
      const lost = endOnce(deadlock());
      expect(await open()).toMatchObject({ ok: true, status: 201, data: { status: 'open', reason: 'late' } });
      expect(lost.times, 'ended once, then run again').toBe(2);
    }
    expect(await disputeNow()).toMatchObject({ status: 'open', openedBy: p.star, reason: 'late' });
    expect(await log()).toEqual([[1, 'dispute_opened']]);
    expect((await s.getWork(w.trackingCode))?.status).toBe('disputed');
  });

  it('one entry added alone runs again after a lost deadlock and lands once', async () => {
    await open();
    const { id } = await disputeNow();
    const add = () => appendAuditEntry(s, id, 'message', p.star, { text: 'hello' });
    if (which === 'sqlite') {
      expect(await asksAgain(add)).toBe(true);
    } else {
      const lost = endOnce(deadlock());
      expect(await add()).toMatchObject({ sequence: 2, event: 'message' });
      expect(lost.times).toBe(2);
    }
    expect(await log()).toEqual([[1, 'dispute_opened'], [2, 'message']]);
  });

  it('kept: two openings at one moment make one dispute, and somebody else opens none', async () => {
    const refused = await open(p.bobGhii);
    expect(refused).toMatchObject({ ok: false, status: 403, code: 'ACCESS_DENIED' });
    const both = await Promise.all([open(), open(p.star, 'also late')]);
    expect(both.map(r => r.status).sort()).toEqual([201, 409]);
    expect(await log()).toEqual([[1, 'dispute_opened']]);
  });

  it('another failure is not tried again, and leaves no dispute', async () => {
    const lost = endOnce(new Error('the disk is full'));
    await expect(open()).rejects.toThrow('the disk is full');
    expect(lost.times).toBe(1);
    expect(await s.getDisputeByTrackingCode(w.trackingCode)).toBeNull();
    expect((await s.getWork(w.trackingCode))?.status).toBe('delivered');
  });
});
