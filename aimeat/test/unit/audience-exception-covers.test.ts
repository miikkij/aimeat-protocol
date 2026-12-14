/**
 * @file test/unit/audience-exception-covers.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whether the owner's 'audience' exception still covers an item after its label changed
 *   (services/classification/audience-cap.ts audienceExceptionCovers; coherence review 2026-12, C3),
 *   against SqliteStorage(':memory:'). The cap decides by rank alone, while the reader's stillCovers
 *   (reader.ts) also lapses an exception when the new label is stricter on any field: an exception
 *   made for Confidential (cap: the organism) keeps letting an item be shown to everyone after the
 *   owner moved it to a lower-ranked label of their own whose cap is private. The second case is
 *   marked `it.fails`: it records the question for the owner and turns red if the rule changes. The
 *   designed use, an exception letting the item be shown wider under the label it was made for,
 *   stays green.
 * @usage cd aimeat && pnpm exec vitest run test/unit/audience-exception-covers.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-14 — Initial (coherence review 2026-12, C3; proven, the owner decides).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { ContentLabelTarget } from '../../src/storage/interface.js';
import { memoryTarget, type LabelActor } from '../../src/services/classification/labels.js';
import { DEFAULT_LABELS, DEFAULT_LABEL_CAPS } from '../../src/services/classification/defaults.js';
import { NODE_POLICY_KEY } from '../../src/services/classification/policy.js';
import { writePolicy } from '../../src/services/classification/policy-admin.js';
import { addException } from '../../src/services/classification/exceptions.js';
import { audienceCapOf } from '../../src/services/classification/audience-cap.js';
import { resetClassificationAudit } from '../../src/services/classification/audit.js';

const N = 'test-node';
const ALICE = `alice@${N}`;
const config = { classificationMode: 'all' as const, nodeId: N };
const alice: LabelActor = { principal: ALICE, ownerGhii: ALICE, ownerName: 'alice', kind: 'human', roles: ['owner'] };
const T: ContentLabelTarget = memoryTarget(ALICE, 'notes.plan');
const at = '2026-12-14T00:00:00.000Z';

describe('an audience exception after the item\'s label changed (C3)', () => {
  let storage: SqliteStorage;
  const label = (id: string) => storage.putContentLabel({
    ...T, id: 'row-1', ownerGaii: ALICE, label: id, source: 'human', locked: true,
    suggestion: null, justification: null, humanSaid: null, history: [], setBy: ALICE, updatedAt: at,
  });

  beforeEach(async () => {
    storage = new SqliteStorage(':memory:');
    resetClassificationAudit();
    const labels = DEFAULT_LABELS.map(l => ({ ...l, name: { ...l.name }, maxAudience: DEFAULT_LABEL_CAPS[l.id] ?? null }));
    await storage.setMemory({
      key: NODE_POLICY_KEY, ownerGaii: `system@${N}`, value: { policy: { labels }, history: [], proposal: null },
      visibility: 'private', tags: ['classification-policy'], ttlHours: null, version: 1, createdAt: at, updatedAt: at,
    });
    // alice's own label between Internal and Confidential, shown to nobody but her.
    await writePolicy({ storage, config }, alice, 'owner', null, { labels: [{ id: 'tiukka', rank: 15, name: { en: 'Tight' }, maxAudience: 'private' }] });
    await label('luottamuksellinen');
    await addException({ storage, config }, {
      by: ALICE, byKind: 'human', scope: T.scope, target: { kind: T.kind, key: T.key }, label: 'luottamuksellinen',
      action: 'audience', reason: 'the plan is published with the press release', auto: false,
    });
  });
  afterEach(() => { storage.close(); resetClassificationAudit(); });

  it('lets the item be shown to everyone under the label the exception was made for', async () => {
    expect((await audienceCapOf({ storage, config }, T, 'public', { from: 'private' })).kind).toBe('allowed');
  });

  it.fails('no longer covers it once the item carries a lower-ranked label whose cap is narrower', async () => {
    await label('tiukka');
    expect((await audienceCapOf({ storage, config }, T, 'public', { from: 'private' })).kind).toBe('refused');
  });
});
