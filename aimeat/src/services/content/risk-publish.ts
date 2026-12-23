/**
 * @file src/services/content/risk-publish.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What was decided on a draft's content risk marks, when the draft is published. A publish
 *   puts the draft's words at another key, so the published record gets the draft's entry: a hold stays
 *   until somebody releases it, and a release stays for exactly the words that were released. The publish
 *   itself is allowed as before.
 *
 *   WHY. The published record was once checked as a new write of the draft's author or its publisher. A
 *   workspace's approver is exempt from that check, so a publish ended a hold that only a release may end,
 *   and a release asks the person or the word `memory:write-reserved`, which a publish does not. A released
 *   draft of another member was held again under the same words.
 *
 *   THE RULES.
 *   - The draft's entry is about its words, held or released: the published record gets it. The node
 *     changes a value on the way (the address of a picture, a living document's status), and the entry
 *     goes along to the changed value (risk-entry.ts entryAfterNodeWrite).
 *   - It is held for earlier words of the draft: the hold stays when a phrase it was held for is still
 *     there, as for a write over a held item (risk-intake.ts writtenOverHeld).
 *   - A phrase accepted on the draft or on the published record is accepted after the publish, and a draft
 *     that is held for accepted phrases only is published with no hold.
 *   - Nothing was decided on the draft: the published record is checked as before, at the draft's own point
 *     when the check of the draft still waits.
 *
 *   The entry is stored BEFORE the published words, so no reader gets them without the hold. The draft's own
 *   entry goes into the bin with the draft afterwards (risk-holder.ts binGoneRiskEntries).
 * @structure DraftPublish · PublishedCheck · publishRiskEntries · checkPublished
 * @usage const checks = await publishRiskEntries(deps, [publish]); … checkPublished(deps, subject, checks.get(subject.key), writer);
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 41).
 */
import type { Storage } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { logger } from '../../utils/logger.js';
import { shownMemoryValue } from '../secret/records.js';
import { emitRiskChange } from './risk-core.js';
import { entryAfterNodeWrite, hashText, hasPhraseOf, madeFrom, openMarks } from './risk-entry.js';
import { changeEntries, memoryIdOf } from './risk-holder.js';
import { contentRiskAfterWrite, contentRiskWaiting, type ArrivedAt } from './risk-intake.js';
import { detectRiskRules } from './risk-rules.js';
import { homeOf, type RiskSubject } from './risk-store.js';
import { riskTextOf } from './risk-text.js';
import type { RiskAccepted, RiskMarks } from './risk-types.js';

type Deps = { storage: Storage; config: AimeatConfig };

/** One draft that is about to be published. */
export interface DraftPublish {
  draft: { owner: string; key: string; value: unknown };
  /** The published record: `from` holds it now (absent: there is none), `to` holds it after the publish. */
  latest: { key: string; from?: string; to: string; value: unknown };
}

/** How the published words are checked: `decided` when their entry says it already, else the point they came by. */
export type PublishedCheck = 'decided' | ArrivedAt;

const isMarks = (v: unknown): v is RiskMarks => !!v && typeof v === 'object' && (v as RiskMarks).v === 1 && Array.isArray((v as RiskMarks).marks);

/** Both acceptances as one, the later one's person and time. */
function bothAccepted(a: RiskAccepted | undefined, b: RiskAccepted | undefined): RiskAccepted | undefined {
  if (!a || !b) return a ?? b;
  const [first, last] = a.at <= b.at ? [a, b] : [b, a];
  const hash = last.hash ?? first.hash;
  return { fps: [...new Set([...first.fps, ...last.fps])], by: last.by, at: last.at, ...(hash ? { hash } : {}) };
}

/** The entry with this acceptance. A hold whose every phrase is accepted has nothing left to decide. */
function withAccepted(entry: RiskMarks, accepted: RiskAccepted | undefined): RiskMarks {
  const out: RiskMarks = { ...entry, ...(accepted ? { accepted } : {}) };
  if (out.hold?.status === 'held' && out.marks.length && !out.more && !out.truncatedAt && !openMarks(out.marks, accepted).length) delete out.hold;
  return out;
}

/** An entry that holds an item for earlier words of it, as it stands for these; null when no phrase it was held for is left. */
function heldForNewWords(entry: RiskMarks, value: unknown, accepted: RiskAccepted | undefined): RiskMarks | null {
  const text = riskTextOf(value);
  const { marks, truncatedAt, more } = detectRiskRules(text, entry.kinds);
  if (!hasPhraseOf(entry, openMarks(marks, accepted))) return null;
  const { hold, writtenBy, kinds, point } = entry;
  return {
    v: 1, contentHash: hashText(text), detect: 'rules', point, at: new Date().toISOString(), marks, kinds, scan: 2, hold,
    ...(truncatedAt ? { truncatedAt } : {}), ...(more ? { more } : {}), ...(accepted ? { accepted } : {}), ...(writtenBy ? { writtenBy } : {}),
  };
}

/**
 * The entry of the published record, made from its draft's, and whether that decides on the published
 * words. `before` is the entry the published record has now.
 */
function published(draft: RiskMarks, p: DraftPublish, before: RiskMarks | null): { entry: RiskMarks | null; decided: boolean } {
  const [was, now] = [shownMemoryValue(p.draft.key, p.draft.value), shownMemoryValue(p.latest.key, p.latest.value)];
  const accepted = bothAccepted(before?.accepted, draft.accepted);
  const moved = entryAfterNodeWrite(draft, was, now);
  if (moved?.hold) return { entry: withAccepted(moved, bothAccepted(before?.accepted, moved.accepted)), decided: true };
  const held = !moved && draft.hold?.status === 'held' ? heldForNewWords(draft, now, accepted) : null;
  if (held) return { entry: held, decided: true };
  // Nothing was decided but the phrases: the published record keeps its own entry, or gets the draft's marks.
  if (!draft.accepted || !accepted) return { entry: before, decided: false };
  if (before) return { entry: { ...before, accepted }, decided: false };
  const marksOnly = { ...(moved ?? draft), accepted };
  delete marksOnly.hold;
  return { entry: marksOnly, decided: false };
}

/**
 * Give each published record what was decided on its draft. Called when the publish is past every refusal
 * and before it writes. Answers by the published record's key how checkPublished marks it; a record that is
 * not in the answer is a shared write of the draft's author. Never throws.
 */
export async function publishRiskEntries(deps: Deps, publishes: readonly DraftPublish[]): Promise<Map<string, PublishedCheck>> {
  const checks = new Map<string, PublishedCheck>();
  if (!publishes.length) return checks;
  for (const p of publishes) {
    const waits = contentRiskWaiting({ kind: 'memory', owner: p.draft.owner, key: p.draft.key });
    if (waits) checks.set(p.latest.key, waits);
  }
  try {
    const decided = new Set<string>();
    await changeEntries(deps.storage, deps.config.nodeId, publishes.flatMap((p) => [p.draft.key, p.latest.key]), (items, keys) => {
      let changed = false;
      for (const p of publishes) {
        if (!keys.has(p.latest.key)) continue;
        decided.delete(p.latest.key);
        const stored = items[memoryIdOf(p.draft.owner, p.draft.key)];
        if (!isMarks(stored) || (stored.binned && !madeFrom(stored, shownMemoryValue(p.draft.key, p.draft.value)))) continue;
        const draft = { ...stored };
        delete draft.binned;
        const own = [p.latest.from, p.latest.to].map((holder) => (holder && p.latest.from ? items[memoryIdOf(holder, p.latest.key)] : undefined))
          .find((e): e is RiskMarks => isMarks(e) && !e.binned) ?? null;
        const out = published(draft, p, own);
        if (out.decided) decided.add(p.latest.key);
        if (!out.entry || out.entry === own) continue;
        items[memoryIdOf(p.latest.to, p.latest.key)] = out.entry;
        changed = true;
      }
      return changed;
    });
    for (const key of decided) checks.set(key, 'decided');
  } catch (e) {
    // The draft can be held, and its publisher can be an approver, whose own write is not checked: the
    // published words are checked as words from outside.
    logger.warn('contentrisk: what was decided on a draft did not go to its published record; the record is checked as new', { drafts: publishes.length, error: String((e as Error)?.message ?? e) });
    for (const p of publishes) checks.set(p.latest.key, { point: 'intake' });
  }
  return checks;
}

/** A published record was stored: mark its words, unless its entry decides on them already. Returns at once. */
export function checkPublished(deps: Deps, subject: Extract<RiskSubject, { kind: 'memory' }>, check: PublishedCheck | undefined, writer: string): void {
  if (check === 'decided') {
    void emitRiskChange(deps, homeOf(subject)).catch((e: unknown) => logger.warn('contentrisk: the live change was not sent', { error: String((e as Error)?.message ?? e) }));
    return;
  }
  contentRiskAfterWrite(deps, subject, check ?? { point: 'shared-write', writer });
}
