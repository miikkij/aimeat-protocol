/**
 * @file test/unit/memory-write-from-bin.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A write that waits for the owner's answer, over a key in the deleted-memory bin (security
 *   review portion 41). It started the key again at version 1, so the next version was one the history
 *   already had, and the value it replaced was in no history. It goes on from the binned version, as a
 *   write nobody is asked about does. Two writers on a key that is really absent still make one record
 *   each version. Through the write service on a real SQLite storage.
 * @usage cd aimeat && pnpm exec vitest run test/unit/memory-write-from-bin.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 41).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { writeMemoryRecord, type MemoryWriteInput } from '../../src/services/memory/write.js';
import { flushContentRisk } from '../../src/services/content/risk-intake.js';
import { ghii, makeRiskWorld, type RiskWorld } from '../helpers/content-risk-world.js';

let w: RiskWorld;
const BOB = ghii('bob');
const KEY = 'context.garden';
const context = (core: string) => ({ type: 'aimeat.context/v1', name: 'Garden', core });

beforeEach(async () => { w = await makeRiskWorld({ publishGate: 'agents' }); });
afterEach(async () => { await flushContentRisk(); w.close(); });

const write = (core: string, visibility: 'private' | 'public', more: Partial<MemoryWriteInput> = {}) => writeMemoryRecord(w.deps,
  { principal: `robot#${BOB}`, targetGaii: BOB, scopes: ['memory:read', 'memory:write', 'memory:write-as-owner'], roles: ['agent'] },
  { key: KEY, value: context(core), visibility, gatePublic: true, pipeline: 'rest.memory', ...more });
const history = async (): Promise<Array<[number, string]>> =>
  (await w.storage.listMemoryHistory(BOB, KEY)).map((h): [number, string] => [h.version, (h.value as { core: string }).core]).sort((a, b) => a[0] - b[0]);
const now = async (): Promise<[number, string, string]> => {
  const r = (await w.storage.getMemory(BOB, KEY))!;
  return [r.version, (r.value as { core: string }).core, r.visibility];
};
const threeAndDelete = async (): Promise<void> => {
  for (const n of [1, 2, 3]) expect(await write(`v${n}`, 'private')).toMatchObject({ ok: true, record: { version: n } });
  expect(await w.storage.deleteMemory(BOB, KEY, BOB)).toBe(true);
  expect(await w.storage.getMemory(BOB, KEY)).toBeNull();
};

describe('a write over a key in the bin', () => {
  for (const visibility of ['private', 'public'] as const) {
    it(`goes on from the binned version and every value stays in the history (asked for ${visibility})`, async () => {
      await threeAndDelete();
      const r = await write('v4', visibility);
      expect(r).toMatchObject({ ok: true, record: { version: 4, visibility: 'private' } });
      expect(r.ok && !!r.publishRequest).toBe(visibility === 'public');
      expect(await write('v5', 'private')).toMatchObject({ ok: true, record: { version: 5 } });
      expect(await now()).toEqual([5, 'v5', 'private']);
      expect(await history()).toEqual([[1, 'v1'], [2, 'v2'], [3, 'v3'], [4, 'v4']]);
    });
  }

  it('two at once: each has a version of its own, and neither value is lost', async () => {
    await threeAndDelete();
    const both = await Promise.all([write('a', 'public'), write('b', 'public')]);
    expect(both.map((r) => r.ok)).toEqual([true, true]);
    const [version, last] = await now();
    expect(version).toBe(5);
    expect((await history()).slice(-1)).toEqual([[4, last === 'a' ? 'b' : 'a']]);
  });

  it('a caller that names version 0 asks for a new record, and still gets one', async () => {
    await threeAndDelete();
    expect(await write('new', 'private', { expectedVersion: 0 })).toMatchObject({ ok: true, record: { version: 1 } });
  });
});

describe('a key that is really absent', () => {
  it('use kept: a write that asks the owner makes version 1, private, with the question', async () => {
    const r = await write('first', 'public');
    expect(r).toMatchObject({ ok: true, record: { version: 1, visibility: 'private' }, publishRequest: { status: 'awaiting_owner' } });
    expect(await now()).toEqual([1, 'first', 'private']);
  });

  it('an owner\'s record that arrives after the check is not overwritten blind: the write goes on from it', async () => {
    const restore = w.storage.restoreMemory.bind(w.storage);
    let ran = 0;
    w.storage.restoreMemory = async (...args) => {
      if (args[1] === KEY && ran++ === 0) await w.storage.setMemory({ key: KEY, ownerGaii: BOB, value: context('owner'), visibility: 'private', tags: [], ttlHours: null, version: 1, trackable: true, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
      return restore(...args);
    };
    expect(await write('agent', 'public')).toMatchObject({ ok: true, record: { version: 2 } });
    expect(ran).toBeGreaterThan(0);
    expect(await now()).toEqual([2, 'agent', 'private']);
    expect(await history()).toEqual([[1, 'owner']]);
  });

  it('two at once: one creates the record, the other goes on from it', async () => {
    const both = await Promise.all([write('a', 'public'), write('b', 'public')]);
    expect(both.map((r) => r.ok && r.record.version).sort()).toEqual([1, 2]);
    const [version, last] = await now();
    expect(version).toBe(2);
    expect(await history()).toEqual([[1, last === 'a' ? 'b' : 'a']]);
  });
});
