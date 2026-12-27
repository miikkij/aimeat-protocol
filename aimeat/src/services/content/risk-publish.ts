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
 *   hold. When the write of the words fails, the published record gets its earlier entry back (`write`). When
 *   it succeeds, the entry is confirmed beside the words: another publish of the same draft that failed at the
 *   same time can have taken it back. The draft's own entry goes into the bin with the draft afterwards
 *   (risk-holder.ts binGoneRiskEntries).
 * @structure DraftPublish · PublishedCheck · PublishedRisk · publishRiskEntries · checkPublished
 * @usage const risk = await publishRiskEntries(deps, [publish]); await risk.write(() => store()); checkPublished(deps, subject, risk.checks.get(subject.key), writer);
 * @version-history
 *   v1.1.0 — 2026-12-26 — `takeBack`: a record another publish got to first was not stored, while the rest of
 *     its batch was, and the published record had the entry of the words that lost (security review portion 65).
 *   v1.0.3 — 2026-12-24 — When the entries cannot be stored, the published words are checked at the point their
 *     draft came by, with its writer: they were checked as words from outside, which a workspace that holds
 *     shared writes only marks (security review portion 41).
 *   v1.0.2 — 2026-12-24 — `write` confirms the entries after the words are stored: another publish of the same
 *     draft that failed had taken the entry back (security review portion 41).
 *   v1.0.1 — 2026-12-23 — A release of earlier words of the draft does not decide on its new ones; a publish
 *     whose write fails puts the entry of the published words back (security review portion 41).
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 41).
 */
import type { Storage } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { logger } from '../../utils/logger.js';
import { canonicalJson } from '../../utils/memory-content.js';
import { shownMemoryValue } from '../secret/records.js';
import { emitRiskChange } from './internal/risk-core.js';
import { entryAfterNodeWrite, hashText, hasPhraseOf, madeFrom, openMarks, releaseCovers } from '../content-record/risk-entry.js';
import { changeEntries, memoryIdOf, updateRiskRecord } from '../content-record/risk-holder.js';
import { contentRiskAfterWrite, contentRiskWaiting, type ArrivedAt } from './risk-intake.js';
import { detectRiskRules } from '../content-record/risk-rules.js';
import { workspaceRiskKey } from '../content-risk/risk-keys.js';
import { getRiskMarks, homeOf, type RiskSubject } from '../content-record/risk-store.js';
import { riskTextOf } from '../content-risk/risk-text.js';
import type { RiskAccepted, RiskMarks } from '../content-risk/risk-types.js';

type Deps = { storage: Storage; config: AimeatConfig };

/** One draft that is about to be published. */
export interface DraftPublish {
  draft: { owner: string; key: string; value: unknown };
  /** The published record: `from` holds it now (absent: there is none), `to` holds it after the publish. */
  latest: { key: string; from?: string; to: string; value: unknown };
}

/** How the published words are checked: `decided` when their entry says it already, else the point they came by. */
export type PublishedCheck = 'decided' | ArrivedAt;

/** What a publish does about the marks: how each record is checked, and the write that confirms the entries or takes them back. */
export interface PublishedRisk {
  checks: ReadonlyMap<string, PublishedCheck>;
  /** Store the published words: when `store` throws, the published records keep the entries they had. */
  write<T>(store: () => Promise<T>): Promise<T>;
  /** These published records were not stored, because another publish came first: they keep the entries they had. */
  takeBack(keys: ReadonlySet<string>): Promise<void>;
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
 * How the published words are checked when the draft's entry did not go along: at the point the draft came
 * by, with its writer, so the workspace's rule holds what it held. Undefined: the draft has no entry.
 */
async function originOf(deps: Deps, p: DraftPublish): Promise<ArrivedAt | undefined> {
  try {
    const entry = await getRiskMarks(deps, { kind: 'memory', owner: p.draft.owner, key: p.draft.key });
    if (!entry) return undefined;
    return entry.point === 'shared-write' ? { point: 'shared-write', writer: entry.writtenBy ?? p.draft.owner } : { point: 'intake' };
  } catch (e) {
    logger.warn('contentrisk: a draft\'s entry was not read; its published words are checked as words from outside', { error: String((e as Error)?.message ?? e) });
    return { point: 'intake' };
  }
}

/**
 * Give each published record what was decided on its draft. Called when the publish is past every refusal
 * and before it writes. `checks` says by the published record's key how checkPublished marks it; a record
 * that is not in it is a shared write of the draft's author. Never throws.
 */
export async function publishRiskEntries(deps: Deps, publishes: readonly DraftPublish[]): Promise<PublishedRisk> {
  const checks = new Map<string, PublishedCheck>();
  /** The entries this publish gave, by the published record's key. */
  const given = new Map<string, Given>();
  const write = async <T>(store: () => Promise<T>): Promise<T> => {
    let out: T;
    try {
      out = await store();
    } catch (e) {
      await putBack(deps, given).catch((err: unknown) =>
        logger.warn('contentrisk: a publish failed and the published record did not get its earlier entry back', { records: given.size, error: String((err as Error)?.message ?? err) }));
      throw e;
    }
    await confirm(deps, given).catch((err: unknown) =>
      logger.warn('contentrisk: the entries of published records were not confirmed after their words were stored', { records: given.size, error: String((err as Error)?.message ?? err) }));
    return out;
  };
  const takeBack = async (keys: ReadonlySet<string>): Promise<void> => {
    // A first publish too: the record stands now, with the words of the publish that came first.
    const mine = new Map([...given].filter(([key]) => keys.has(key)).map(([key, g]) => [key, { ...g, first: false }]));
    if (mine.size) await putBack(deps, mine).catch((err: unknown) =>
      logger.warn('contentrisk: a publish came second and the published record did not get its earlier entry back', { records: mine.size, error: String((err as Error)?.message ?? err) }));
  };
  if (!publishes.length) return { checks, write, takeBack };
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
        given.delete(p.latest.key);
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
        given.set(p.latest.key, { id, owner: p.latest.to, first: !p.latest.from, was: isMarks(items[id]) ? items[id] : undefined, now: out.entry });
        items[id] = out.entry;
        changed = true;
      }
      return changed;
    });
    for (const key of decided) checks.set(key, 'decided');
  } catch (e) {
    // The draft can be held, and its publisher can be an approver, whose own write is not checked: the
    // published words are checked as the draft was.
    logger.warn('contentrisk: what was decided on a draft did not go to its published record; the record is checked as new', { drafts: publishes.length, error: String((e as Error)?.message ?? e) });
    given.clear();
    for (const p of publishes) {
      const origin = checks.get(p.latest.key) ?? await originOf(deps, p);
      if (origin) checks.set(p.latest.key, origin);
    }
  }
  return { checks, write, takeBack };
}

/** The entry a publish gave a published record, and the one it had. `first`: there was no published record. */
interface Given { id: string; owner: string; first: boolean; was: RiskMarks | undefined; now: RiskMarks }

/**
 * The words are stored: the entry about them stands beside them, whatever another publish did meanwhile. The
 * risk record is written also when the entry is still there, so that a publish which takes its entry back at
 * this moment finds a newer record, reads again and sees the published words (putBack).
 */
async function confirm(deps: Deps, given: ReadonlyMap<string, Given>): Promise<void> {
  const byRecord = new Map<string, Array<[string, Given]>>();
  for (const [key, g] of given) {
    const home = homeOf({ kind: 'memory', owner: g.owner, key });
    if (home.kind !== 'workspace') continue;
    const record = workspaceRiskKey(home.org, home.ws);
    byRecord.set(record, [...(byRecord.get(record) ?? []), [key, g]]);
  }
  for (const [record, mine] of byRecord) {
    await updateRiskRecord(deps.storage, `system@${deps.config.nodeId}`, record, async (items) => {
      let ours = false;
      for (const [key, { id, owner, now }] of mine) {
        const stands = await deps.storage.getMemory(owner, key);
        const value = stands && shownMemoryValue(key, stands.value);
        // Somebody wrote other words since, or the entry is about earlier words: nothing to confirm.
        if (!stands || !madeFrom(now, value)) continue;
        const cur = items[id];
        if (!isMarks(cur) || !madeFrom(cur, value)) items[id] = now;
        ours = true;
      }
      return ours;
    });
  }
}

/**
 * The words were not stored: each published record gets the entry it had. An entry that somebody changed
 * since stays, and so does one whose words are published after all, by another publish of the same draft.
 */
async function putBack(deps: Deps, given: ReadonlyMap<string, Given>): Promise<void> {
  const replaced = new Map([...given].filter(([, g]) => !g.first));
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

/** A published record was stored: mark its words, unless its entry decides on them already. Returns at once. */
export function checkPublished(deps: Deps, subject: Extract<RiskSubject, { kind: 'memory' }>, check: PublishedCheck | undefined, writer: string): void {
  if (check === 'decided') {
    void emitRiskChange(deps, homeOf(subject)).catch((e: unknown) => logger.warn('contentrisk: the live change was not sent', { error: String((e as Error)?.message ?? e) }));
    return;
  }
  contentRiskAfterWrite(deps, subject, check ?? { point: 'shared-write', writer });
}
