/**
 * @file test/unit/content-risk-restore-race.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A person restores a deleted record while the node settles its content risk entry (security
 *   review portion 41). Each of the three places that removes an entry for good asks two things, whether
 *   the record is stored and whether it is in the bin. A restore between the two answers no to both, and
 *   the entry with its hold was removed from a record that is stored. The restore runs here right after
 *   the first read, on a real SQLite storage.
 * @usage cd aimeat && pnpm exec vitest run test/unit/content-risk-restore-race.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 41).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Storage } from '../../src/storage/interface.js';
import { deleteMemoryRecord, restoreMemoryRecord, type MemoryBinRequest } from '../../src/services/memory-bin/bin.js';
import { setMemoryRemovalHooks } from '../../src/services/memory/removal-hooks.js';
import { contentAfterMemoryRemove, contentAfterMemoryRestore, flushContentIntake } from '../../src/services/content/intake.js';
import { markText } from '../../src/services/content/internal/risk-core.js';
import { riskTextOf } from '../../src/services/content-risk/risk-text.js';
import { settlePersonRisk, settleWorkspaceRisks } from '../../src/services/content/risk-bin.js';
import { getRiskMarks } from '../../src/services/content-record/risk-store.js';
import { heldFromReader } from '../../src/services/content/risk-read.js';
import { flushContentRisk } from '../../src/services/content/risk-intake.js';
import { allFacts, pruneFacts } from '../../src/services/content-record/facts-store.js';
import { INJECTION, ROOT, aiOf, ghii, makeRiskWorld, type RiskWorld } from '../helpers/content-risk-world.js';

type Deps = RiskWorld['deps'];
let w: RiskWorld;
const BOB = ghii('bob');
const NOTE = 'inbox.form-1';
const DOC = `${ROOT}.shared.notes.n1.latest`;
const HOOKS = { afterRemove: contentAfterMemoryRemove, afterRestore: contentAfterMemoryRestore };

beforeEach(async () => { w = await makeRiskWorld({ memoryDeleteGraceDays: 7 }); setMemoryRemovalHooks(HOOKS); });
afterEach(async () => { setMemoryRemovalHooks({}); await settled(); w.close(); });

const settled = async (): Promise<void> => { await flushContentIntake(); await flushContentRisk(); };
const request = (key: string): MemoryBinRequest => ({ caller: BOB, ownerName: 'bob', key, roles: ['owner'], scopes: [] });
const held = (key: string): Promise<boolean> => heldFromReader(w.deps, aiOf('carol'), { kind: 'memory', owner: BOB, key });

async function heldItem(key: string): Promise<void> {
  if (key === NOTE) {
    await w.personRisk('bob', { on_intake: 'hold' });
    await w.put(BOB, NOTE, INJECTION, { visibility: 'public' });
    await markText(w.deps, { subject: { kind: 'memory', owner: BOB, key }, text: INJECTION, point: 'intake' });
  } else {
    await w.workspaceRisk({ on_shared_write: 'hold' });
    const value = { id: 'n1', title: 'Plan', markdown: INJECTION };
    await w.publish('bob', 'n1', value);
    await markText(w.deps, { subject: { kind: 'memory', owner: BOB, key }, text: riskTextOf(value), point: 'shared-write', writer: BOB });
  }
  expect(await held(key)).toBe(true);
}

/** The node's own storage, on which bob restores the record right after the first read that did not find it. */
function restoredMeanwhile(key: string): { deps: Deps; restored: () => boolean } {
  let done = false;
  const storage = new Proxy(w.storage, { get(t, p, r) {
    const f = Reflect.get(t, p, r) as unknown;
    if (typeof f !== 'function') return f;
    const call = (f as (...a: unknown[]) => unknown).bind(t);
    if (p !== 'getMemory' && p !== 'getMemoryByKeysAnyOwner') return call;
    return async (...a: unknown[]) => {
      const got = await call(...a);
      const missed = p === 'getMemory' ? a[1] === key && !got : (a[0] as string[]).includes(key) && !(got as unknown[]).length;
      if (missed && !done) {
        done = true;
        expect(await restoreMemoryRecord(w.deps, request(key))).toMatchObject({ ok: true });
      }
      return got;
    };
  } }) as Storage;
  return { deps: { storage, config: w.config }, restored: () => done };
}

describe('a restore between the two reads keeps the hold', () => {
  for (const [name, key, settle] of [
    ['the daily run, a person\'s record', NOTE, (deps: Deps) => settlePersonRisk(deps, BOB)],
    ['the daily run, a workspace document', DOC, (deps: Deps) => settleWorkspaceRisks(deps)],
    ['the daily removal of facts whose item is gone', NOTE, (deps: Deps) => pruneFacts(deps, BOB)],
  ] as const) {
    it(name, async () => {
      await heldItem(key);
      expect(await deleteMemoryRecord(w.deps, request(key))).toMatchObject({ ok: true });
      await settled();
      const slow = restoredMeanwhile(key);
      await settle(slow.deps);
      await settled();
      expect(slow.restored()).toBe(true);
      expect(await held(key)).toBe(true);
      // The entry itself: a read finds this phrase again by the rules, and one only a model found it does not.
      const kept = await getRiskMarks(w.deps, { kind: 'memory', owner: BOB, key });
      expect([kept?.hold?.status, kept?.binned]).toEqual(['held', undefined]);
    });
  }

  it('the removal that follows the delete itself', async () => {
    await heldItem(NOTE);
    setMemoryRemovalHooks({ afterRestore: contentAfterMemoryRestore });
    expect(await deleteMemoryRecord(w.deps, request(NOTE))).toMatchObject({ ok: true });
    const slow = restoredMeanwhile(NOTE);
    contentAfterMemoryRemove(slow.deps, BOB, NOTE);
    await settled();
    expect(slow.restored()).toBe(true);
    expect(await held(NOTE)).toBe(true);
  });
});

describe('use kept: without a restore', () => {
  it('a record in the bin keeps its entry, and one that is nowhere loses it, in each of the places', async () => {
    await heldItem(NOTE);
    expect(await deleteMemoryRecord(w.deps, request(NOTE))).toMatchObject({ ok: true });
    await settled();
    for (const run of [() => settlePersonRisk(w.deps, BOB), () => pruneFacts(w.deps, BOB)]) {
      await run();
      expect((await allFacts(w.storage, BOB, { binned: true })).map((f) => f.risk?.binned)).toEqual([true]);
    }
    await w.storage.purgeDeletedMemory(new Date(Date.now() + 60_000).toISOString());
    await settlePersonRisk(w.deps, BOB);
    expect(await allFacts(w.storage, BOB, { binned: true })).toEqual([]);
  });
});
