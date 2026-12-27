/**
 * @file src/services/content/risk-node-write.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The node changed a workspace item by itself: the status of a booking, the bookkeeping of a
 *   living document, the address of a file that moved, the name of an erased account. What a person decided
 *   on the item's content risk marks is about the words that came from outside, and those are unchanged,
 *   so the decision goes along to the changed value. A release covers exactly the released words
 *   (risk-entry.ts releaseCovers), so without this the person was asked to release the same words again.
 *
 *   THE NODE'S OWN WRITES ONLY. A value that a person, an agent or an app sent is never passed here, a
 *   status they set included: their write is checked as new words. A caller names the fields it changed
 *   (`own`), and the entry stays where it is when any other word of the value differs, or when the rules
 *   find a phrase in the new value that nobody decided (risk-entry.ts entryAfterNodeWrite). The item is
 *   then checked by the rule of its home, as any other new words.
 *
 *   Only a workspace's items: a person's own record holds no hold of another person's (risk-held.ts).
 *   An item whose check still waits is queued again, and its words are read from the store when its turn
 *   comes: the check of the value before made an entry for words that are not stored any more, and the item
 *   had to be released twice.
 * @structure NodeWrite · keepDecisionOverNodeWrite
 * @usage await keepDecisionOverNodeWrite(deps, [{ subject, before: body, after: next, own: ['status'] }]);
 * @version-history
 *   v1.0.2 — 2026-12-24 — An item whose check still waits is queued without a text, so a person's newer words
 *     are the ones checked (security review portion 41).
 *   v1.0.1 — 2026-12-23 — An item whose check still waits is checked as it is now (security review portion 41).
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 41).
 */
import type { Storage } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { logger } from '../../utils/logger.js';
import { shownMemoryValue } from '../secret/records.js';
import { entryAfterNodeWrite } from '../content-record/risk-entry.js';
import { bindOld, updateRiskRecord } from '../content-record/risk-holder.js';
import { contentRiskAfterWrite, contentRiskWaiting } from './risk-intake.js';
import { workspaceRiskKey } from '../content-risk/risk-keys.js';
import { entryIdOf, homeOf, keysOf, type RiskSubject } from '../content-record/risk-store.js';
import { riskTextOf } from '../content-risk/risk-text.js';
import { systemOwnerOf } from '../place/shared-profile-key.js';

type Deps = { storage: Storage; config: AimeatConfig };

/** One item whose stored value the node changed. */
export interface NodeWrite {
  subject: Extract<RiskSubject, { kind: 'memory' | 'row' }>;
  before: unknown;
  after: unknown;
  /** The top-level fields the node changed. Absent: it changed file addresses or identity fields in place. */
  own?: readonly string[];
}

/** The words of a value without these fields of it. */
function wordsBut(value: unknown, own: readonly string[]): string {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return riskTextOf(value);
  const rest = { ...(value as Record<string, unknown>) };
  for (const field of own) delete rest[field];
  return riskTextOf(rest);
}

/** Take the decision on each item along to the value the node stored. One write per workspace. Never throws: the node's write stands. */
export async function keepDecisionOverNodeWrite(deps: Deps, writes: readonly NodeWrite[]): Promise<void> {
  const byRecord = new Map<string, NodeWrite[]>();
  for (const w of writes) {
    const home = homeOf(w.subject);
    if (home.kind !== 'workspace' || (w.own && wordsBut(w.before, w.own) !== wordsBut(w.after, w.own))) continue;
    const waits = contentRiskWaiting(w.subject);
    // No text: a person can have written newer words since the node's change, and those are the ones to check.
    if (waits) contentRiskAfterWrite(deps, w.subject, waits);
    const record = workspaceRiskKey(home.org, home.ws);
    byRecord.set(record, [...(byRecord.get(record) ?? []), w]);
  }
  const owner = systemOwnerOf(deps.config.nodeId);
  for (const [record, mine] of byRecord) {
    try {
      await updateRiskRecord(deps.storage, owner, record, async (items) => {
        let changed = await bindOld(deps.storage, items, mine.flatMap((w) => keysOf(entryIdOf(w.subject))));
        for (const { subject, before, after } of mine) {
          const id = entryIdOf(subject);
          const entry = items[id];
          if (!entry || entry.binned) continue;
          const shown = (value: unknown): unknown => (subject.kind === 'memory' ? shownMemoryValue(subject.key, value) : value);
          const moved = entryAfterNodeWrite(entry, shown(before), shown(after));
          if (!moved || moved === entry) continue;
          items[id] = moved;
          changed = true;
        }
        return changed;
      });
    } catch (e) {
      logger.warn('contentrisk: a decision did not go along with the node\'s own change of an item; the item is checked again', { items: mine.length, error: String((e as Error)?.message ?? e) });
    }
  }
}
