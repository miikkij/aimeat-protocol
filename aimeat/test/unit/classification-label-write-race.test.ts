/**
 * @file test/unit/classification-label-write-race.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A label row is written on the row the decision read (labels.ts putLabel through storage
 *   putContentLabel with `unchangedSince`), so a rule's raise decided on the older row no longer overwrites a
 *   person's locked label written in between: the rule decides again on the fresh row and leaves a
 *   suggestion (secaudit 2026-12, F-4c6e9c46a1). Before the fix the rule's write replaced the person's
 *   row with an unlocked one. The sequential use beside it is the designed one.
 * @usage cd aimeat && pnpm exec vitest run test/unit/classification-label-write-race.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-14 — The race is closed: a normal test, red on the old source.
 *   v1.0.0 — 2026-12-14 — Initial (secaudit 2026-12, F-4c6e9c46a1).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { setLabel, reviewLabel, memoryTarget, type LabelActor } from '../../src/services/classification/labels.js';

const N = 'test-node';
const ALICE = `alice@${N}`;
const config = { classificationMode: 'all' as const, nodeId: N };
const person: LabelActor = { principal: ALICE, ownerGhii: ALICE, ownerName: 'alice', kind: 'human' };
const rule: LabelActor = { principal: `system@${N}`, ownerGhii: ALICE, ownerName: 'alice', kind: 'rule' };
const T = memoryTarget(ALICE, 'notes.contract');

describe('a label write overlapping another (F-4c6e9c46a1)', () => {
  let storage: SqliteStorage;
  const deps = () => ({ storage, config });
  beforeEach(() => { storage = new SqliteStorage(':memory:'); });
  afterEach(() => storage.close());

  /** Run `between` once, right after the next read of T's row returned, before its caller writes. */
  function landBetween(between: () => Promise<unknown>): void {
    const get = storage.getContentLabel.bind(storage);
    let raced = false;
    storage.getContentLabel = (async t => {
      const row = await get(t);
      if (!raced && t.key === T.key) {
        raced = true;
        await between();
      }
      return row;
    }) as typeof storage.getContentLabel;
  }

  it("a rule's raise decided on the older row keeps a person's locked label written in between", async () => {
    landBetween(() => setLabel(deps(), person, T, { label: 'erittain-luottamuksellinen' }));
    const r = await setLabel(deps(), rule, T, { label: 'luottamuksellinen', reason: 'IBAN' });
    expect(r.pending).toBe('HUMAN_LABEL');
    const row = await storage.getContentLabel(T);
    expect(row).toMatchObject({ label: 'erittain-luottamuksellinen', locked: true, source: 'human' });
    expect(row?.suggestion).toMatchObject({ label: 'luottamuksellinen', source: 'rule' });
  });

  it("a person's review decided on the older row does not undo a person's change written in between", async () => {
    await setLabel(deps(), person, T, { label: 'sisainen' });
    await setLabel(deps(), rule, T, { label: 'erittain-luottamuksellinen', reason: 'IBAN' });
    // Between the review's read and its write, the person raises the label themselves (which clears the suggestion).
    landBetween(() => setLabel(deps(), person, T, { label: 'luottamuksellinen' }));
    const out = await reviewLabel(deps(), person, T, { decision: 'reject' }).catch(e => e as Error);
    expect((out as { code?: string }).code).toBe('NO_SUGGESTION');
    expect(await storage.getContentLabel(T)).toMatchObject({ label: 'luottamuksellinen', locked: true });
  });

  it("one after the other, a person's locked label stands and the rule leaves a suggestion", async () => {
    await setLabel(deps(), person, T, { label: 'erittain-luottamuksellinen' });
    const r = await setLabel(deps(), rule, T, { label: 'luottamuksellinen', reason: 'IBAN' });
    expect(r.pending).toBe('HUMAN_LABEL');
    expect(await storage.getContentLabel(T)).toMatchObject({ label: 'erittain-luottamuksellinen', locked: true });
  });
});
