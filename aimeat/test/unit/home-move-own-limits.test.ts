/**
 * @file test/unit/home-move-own-limits.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A home move to an account that the operator of the new home gave more room: the bound on the
 *   pages of the move counts from that account's number, for the records and for the files
 *   (services/identity/internal/move-copy.ts, move-files.ts pageBudget). Two nodes in one process. The
 *   pages hold items this node keeps back, so a test sends hundreds of megabytes and stores none.
 *   Use kept: with no number of its own, and with a smaller one, the bound is the node's.
 * @usage cd aimeat && pnpm exec vitest run test/unit/home-move-own-limits.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial (security review portion 87).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';

vi.mock('../../src/utils/logger.js', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
const hub = vi.hoisted(() => ({ fn: null as null | ((...a: unknown[]) => Promise<unknown>) }));
vi.mock('../../src/services/identity-record/move-wire.js', async (orig) => {
  const real = await orig<typeof import('../../src/services/identity-record/move-wire.js')>();
  return { ...real, sendMove: (...a: unknown[]) => hub.fn!(...a) };
});

import { moveWorld, type MovePerson, type MoveWorld } from '../helpers/home-move-nodes.js';
import { confirmMoveOut } from '../../src/services/identity/move-home.js';
import { startMoveIn } from '../../src/services/identity/move-new.js';
import { getMoveIn } from '../../src/services/identity-record/move-store.js';
import { setAccountLimits } from '../../src/services/operator/account-limits.js';

let w: MoveWorld;
beforeAll(async () => {
  w = await moveWorld('ownroom', { n: { storageMaxFileSizeMb: 1, storageQuotaMb: 1, memoryQuotaMb: 1 } });
  hub.fn = w.route;
}, 60_000);
afterAll(async () => { await w.close(); });
beforeEach(() => { for (const k of Object.keys(w.between)) delete w.between[k]; });

const BIG = 'x'.repeat(1_000_000);
/** More megabytes than the least bound of a move (200 MB), far less than ten times 500 MB. */
const PAGES = 250;

/** The old home sends PAGES pages of 1 MB in one kind of message, and then what it really has. */
function sendMuch(kind: 'move-records' | 'move-files'): () => number {
  let sent = 0;
  w.between[kind] = async (body, handler) => {
    if (sent >= PAGES) return handler({ ...body, source: 0, after: null, key: null, offset: 0 });
    sent++;
    const at = `k${String(sent).padStart(9, '0')}`;
    const data = kind === 'move-records'
      ? { records: [{ owner: 'nobody@nowhere', key: at, value: BIG }], next: { source: 0, after: at } }
      : { files: [{ owner: 'nobody@nowhere', key: at, size: 10, mime_type: 'text/plain', visibility: 'private', tags: [], created_at: '2026-12-01T00:00:00Z', start: 0, data: BIG }], next: { source: 0, after: at, key: null, offset: 0 } };
    return { ok: true, data };
  };
  return () => sent;
}
const limits = async (p: MovePerson, changes: Record<string, number>) => {
  const { storage, config } = w.depsN();
  const op = `opal@${w.N}`;
  expect((await setAccountLimits({ storage, config } as never, { operatorGhii: op, actorGaii: op }, p.nName, changes)).ok).toBe(true);
};
/** The move, until the copy ended: done, or stopped with an error. */
async function copyEnds(p: MovePerson): Promise<{ state: string; error?: string }> {
  const start = await startMoveIn(w.depsN(), p.n);
  if (!start.ok) throw new Error(start.code);
  expect((await confirmMoveOut(w.depsH(), p.h, { request_id: start.move.request_id })).ok).toBe(true);
  return vi.waitFor(async () => {
    const m = await getMoveIn(w.n, p.id);
    if (!m || (m.state !== 'done' && !m.error)) throw new Error('the copy still runs');
    return { state: m.state, ...(m.error ? { error: m.error } : {}) };
  }, { timeout: 80_000, interval: 50 });
}

describe('the bound on the pages of a move', () => {
  it('counts from the memory the operator gave the account, and the person\'s own records arrive', async () => {
    const alice = await w.person('alice');
    await w.put(w.h, alice.h, 'notes.own', { t: 'mine' });
    await limits(alice, { memory_mb: 500 });
    const sent = sendMuch('move-records');
    expect(await copyEnds(alice)).toEqual({ state: 'done' });
    expect(sent()).toBe(PAGES);
    expect((await w.n.getMemory(alice.n, 'notes.own'))?.value).toEqual({ t: 'mine' });
  }, 90_000);

  it('counts from the files the operator gave the account, and the person\'s own file arrives', async () => {
    const bob = await w.person('bob');
    await w.file(w.h, bob.h, 'docs/own.txt', Buffer.from('mine'));
    await limits(bob, { files_mb: 500 });
    const sent = sendMuch('move-files');
    expect(await copyEnds(bob)).toEqual({ state: 'done' });
    expect(sent()).toBe(PAGES);
    expect((await w.n.getStorageFile(bob.n, 'docs/own.txt'))?.data.toString()).toBe('mine');
  }, 90_000);

  it.each(['move-records', 'move-files'] as const)('use kept: with no number of its own the same %s stop the copy', async (kind) => {
    const erin = await w.person(`erin${kind.slice(5, 7)}`);
    const sent = sendMuch(kind);
    expect((await copyEnds(erin)).error).toMatch(/MOVE_TOO_LARGE/);
    expect(sent()).toBeLessThan(PAGES);
  }, 90_000);
});

describe('an account the operator gave less than the node', () => {
  it('use kept: the bound does not go under the node\'s', async () => {
    const big = await moveWorld('lessroom', { n: { memoryQuotaMb: 100, storageQuotaMb: 100 } });
    const before = w;
    try {
      w = big;
      hub.fn = big.route;
      const dave = await big.person('dave');
      await limits(dave, { memory_mb: 1, files_mb: 1 });
      const sent = sendMuch('move-records');
      expect(await copyEnds(dave)).toEqual({ state: 'done' });
      expect(sent()).toBe(PAGES);
    } finally {
      w = before;
      hub.fn = before.route;
      await big.close();
    }
  }, 90_000);
});
