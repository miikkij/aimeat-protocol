/**
 * @file test/unit/living-source-labels-effective.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A living document's source copy takes the EFFECTIVE label of its sources, as a memory
 *   copy does (services/living/internal/source-labels.ts; coherence review 2026-12, C2), against
 *   SqliteStorage(':memory:'): a note with no label of its own in a workspace labelled confidential
 *   gives its copy the confidential label, and a source's own label still decides when it is the
 *   higher one.
 * @usage cd aimeat && pnpm exec vitest run test/unit/living-source-labels-effective.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-14 — Initial (coherence review 2026-12, C2).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { ContentLabelTarget } from '../../src/storage/interface.js';
import { memoryTarget } from '../../src/services/classification/labels.js';
import { workspaceTarget } from '../../src/services/classification/containers.js';
import { inheritSourceLabels } from '../../src/services/living/internal/source-labels.js';

const NODE = 'test-node';
const ALICE = `alice@${NODE}`;
const COPY = 'living-src.doc1__s-abc.latest';
const on = { classificationMode: 'all' as const, nodeId: NODE };

/** A label row as a person set it, written straight to the store. */
async function put(storage: SqliteStorage, t: ContentLabelTarget, label: string): Promise<void> {
  await storage.putContentLabel({
    ...t, id: `row-${t.kind}-${t.key}`, ownerGaii: null, label, source: 'human', locked: true,
    suggestion: null, justification: null, humanSaid: null, history: [], setBy: ALICE, updatedAt: '2026-12-14T00:00:00.000Z',
  });
}

describe('a living source copy inherits the effective label of its sources (C2)', () => {
  let storage: SqliteStorage;
  beforeEach(() => { storage = new SqliteStorage(':memory:'); });
  afterEach(() => storage.close());

  it('a note with no label of its own in a confidential workspace gives its copy the confidential label', async () => {
    await put(storage, workspaceTarget('o1', 'ws1'), 'luottamuksellinen');
    const note = memoryTarget(ALICE, 'organism.o1.w.ws1.notes.plan');
    await inheritSourceLabels({ storage, config: on }, ALICE, [{ key: COPY, sources: [note] }]);
    expect((await storage.getContentLabel(memoryTarget(ALICE, COPY)))?.label).toBe('luottamuksellinen');
  });

  it('a source\'s own higher label still decides, as before', async () => {
    await put(storage, workspaceTarget('o1', 'ws1'), 'luottamuksellinen');
    const note = memoryTarget(ALICE, 'organism.o1.w.ws1.notes.plan');
    await put(storage, note, 'erittain-luottamuksellinen');
    await inheritSourceLabels({ storage, config: on }, ALICE, [{ key: COPY, sources: [note] }]);
    expect((await storage.getContentLabel(memoryTarget(ALICE, COPY)))?.label).toBe('erittain-luottamuksellinen');
  });
});
