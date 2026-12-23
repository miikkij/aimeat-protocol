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
 *   The entry is stored BEFORE the published words and their version copy, so no reader gets them without the
 *   hold. When the write of the words fails, the published record gets its earlier entry back (`write`). The
 *   draft's own entry goes into the bin with the draft afterwards (risk-holder.ts binGoneRiskEntries).
 * @structure DraftPublish · PublishedCheck · PublishedRisk · publishRiskEntries · checkPublished
 * @usage const risk = await publishRiskEntries(deps, [publish]); await risk.write(() => store()); await checkPublished(deps, subject, risk.checks.get(subject.key), writer);
 * @version-history
 *   v1.0.2 — 2026-12-24 — checkPublished asks after the write whether the decision still stands beside the
 *     words: another publish of the same draft that failed had taken it back (security review portion 41).
 *   v1.0.1 — 2026-12-23 — A release of earlier words of the draft does not decide on its new ones; a publish
 *     whose write fails puts the entry of the published words back (security review portion 41).
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 41).
 */
import type { Storage } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { logger } from '../../utils/logger.js';
import { canonicalJson } from '../../utils/memory-content.js';
import { shownMemoryValue } from '../secret/records.js';
import { emitRiskChange } from './risk-core.js';
import { entryAfterNodeWrite, hashText, hasPhraseOf, itemValueOf, madeFrom, openMarks, releaseCovers } from './risk-entry.js';
import { changeEntries, memoryIdOf } from './risk-holder.js';
import { contentRiskAfterWrite, contentRiskWaiting, type ArrivedAt } from './risk-intake.js';
import { detectRiskRules } from './risk-rules.js';
import { getRiskMarks, homeOf, type RiskSubject } from './risk-store.js';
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

/** What a publish does about the marks: how each record is checked, and the write that takes the entries back when it fails. */
export interface PublishedRisk {
  checks: ReadonlyMap<string, PublishedCheck>;
  /** Store the published words: when `store` throws, the published records keep the entries they had. */
  write<T>(store: () => Promise<T>): Promise<T>;
}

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
  // A release of earlier words that a read or a request took along decides nothing about these.
  const decides = moved?.hold && (moved.hold.status === 'held' || releaseCovers(moved, hashText(riskTextOf(now))));
  if (moved && decides) return { entry: withAccepted(moved, bothAccepted(before?.accepted, moved.accepted)), decided: true };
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
 * and before it writes. `checks` says by the published record's key how checkPublished marks it; a record
 * that is not in it is a shared write of the draft's author. Never throws.
 */
export async function publishRiskEntries(deps: Deps, publishes: readonly DraftPublish[]): Promise<PublishedRisk> {
  const checks = new Map<string, PublishedCheck>();
  /** The entries this publish replaced, by the published record's key. */
  const replaced = new Map<string, Replaced>();
  const write = async <T>(store: () => Promise<T>): Promise<T> => {
    try {
      return await store();
    } catch (e) {
      await putBack(deps, replaced).catch((err: unknown) =>
        logger.warn('contentrisk: a publish failed and the published record did not get its earlier entry back', { records: replaced.size, error: String((err as Error)?.message ?? err) }));
      throw e;
    }
  };
  if (!publishes.length) return { checks, write };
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
        replaced.delete(p.latest.key);
        const stored = items[memoryIdOf(p.draft.owner, p.draft.key)];
        if (!isMarks(stored) || (stored.binned && !madeFrom(stored, shownMemoryValue(p.draft.key, p.draft.value)))) continue;
        const draft = { ...stored };
        delete draft.binned;
        const own = [p.latest.from, p.latest.to].map((holder) => (holder && p.latest.from ? items[memoryIdOf(holder, p.latest.key)] : undefined))
          .find((e): e is RiskMarks => isMarks(e) && !e.binned) ?? null;
        const out = published(draft, p, own);
        if (out.decided) decided.add(p.latest.key);
        if (!out.entry || out.entry === own) continue;
        const id = memoryIdOf(p.latest.to, p.latest.key);
        if (p.latest.from) replaced.set(p.latest.key, { id, owner: p.latest.to, was: isMarks(items[id]) ? items[id] : undefined, now: out.entry });
        items[id] = out.entry;
        changed = true;
      }
      return changed;
    });
    for (const key of decided) checks.set(key, 'decided');
  } catch (e) {
    // The draft can be held, and its publisher can be an approver, whose own write is not checked: the
    // published words are checked as words from outside.
    logger.warn('contentrisk: what was decided on a draft did not go to its published record; the record is checked as new', { drafts: publishes.length, error: String((e as Error)?.message ?? e) });
    replaced.clear();
    for (const p of publishes) checks.set(p.latest.key, { point: 'intake' });
  }
  return { checks, write };
}

interface Replaced { id: string; owner: string; was: RiskMarks | undefined; now: RiskMarks }

/**
 * The words were not stored: each published record gets the entry it had. An entry that somebody changed
 * since stays, and so does one whose words are published after all, by another publish of the same draft.
 */
async function putBack(deps: Deps, replaced: ReadonlyMap<string, Replaced>): Promise<void> {
  if (!replaced.size) return;
  await changeEntries(deps.storage, deps.config.nodeId, replaced.keys(), async (items, keys) => {
    let changed = false;
    for (const key of keys) {
      const { id, owner, was, now } = replaced.get(key)!;
      if (!items[id] || canonicalJson(items[id]) !== canonicalJson(now)) continue;
      const stands = await deps.storage.getMemory(owner, key);
      if (stands && madeFrom(now, shownMemoryValue(key, stands.value))) continue;
      if (was) items[id] = was; else delete items[id];
      changed = true;
    }
    return changed;
  });
}

type Published = Extract<RiskSubject, { kind: 'memory' }>;

/** Whether the entry beside a published record is about the words that stand there now. */
async function decisionStands(deps: Deps, subject: Published): Promise<boolean> {
  const [entry, value] = [await getRiskMarks(deps, subject), await itemValueOf(deps.storage, subject)];
  return value === undefined || (!!entry && (madeFrom(entry, value) || entry.hold?.forHash === hashText(riskTextOf(value))));
}

/**
 * A published record was stored: mark its words, unless its entry decides on them already. The marking is
 * not awaited. An entry that is not there any more (another publish of the same draft failed at the same
 * time and took it back) decides nothing: the words are checked as words from outside. Never throws.
 */
export async function checkPublished(deps: Deps, subject: Published, check: PublishedCheck | undefined, writer: string): Promise<void> {
  if (check !== 'decided') { contentRiskAfterWrite(deps, subject, check ?? { point: 'shared-write', writer }); return; }
  try {
    // A later write that waits is checked at its own point.
    if (!contentRiskWaiting(subject) && !await decisionStands(deps, subject)) { contentRiskAfterWrite(deps, subject, { point: 'intake' }); return; }
    await emitRiskChange(deps, homeOf(subject));
  } catch (e) {
    logger.warn('contentrisk: a published record\'s decision was not confirmed, or its live change was not sent', { error: String((e as Error)?.message ?? e) });
  }
}
