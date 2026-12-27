/**
 * @file src/services/content-record/risk-entry.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which words a kept content risk entry is about, asked by every point that compares an
 *   entry with an item: the marking (risk-core.ts), the read (risk-read.ts), the decisions
 *   (risk-hold.ts) and the queue (risk-intake.ts). An entry carries the hash of the words it was made
 *   from, and two cases need more than a comparison of the two hashes.
 *
 *   MADE FROM FEWER WORDS. Until 2026-12-23 the marks read the title and the markdown of a document and
 *   not its other fields (risk-text.ts olderRiskTextOf), so an entry of that time (no `scan`) has another
 *   hash although nobody changed the item. A hold on a phrase that only an AI model found was lost that
 *   way: the rules do not find it again. Such an entry is recognised by the older words and read as one
 *   of the present words. A hold always stays. A release or an acceptance stays unless the rules find a
 *   phrase in the added words that the entry does not have: nobody has decided that one. At a write that
 *   check is not enough: a new field can repeat the phrase that was released, or hold one that only a
 *   model finds. So a write whose value has added words is checked as new words, unless the item is held.
 *
 *   KEPT WHILE THE ITEM WAS IN THE BIN. A deleted record keeps its entry with `binned` (risk-bin.ts). It
 *   is about those words only: a record written at the same key with other words is another item, and
 *   takes neither the hold nor the acceptance.
 *
 *   THE NODE'S OWN CHANGE of an item (the status of a booking, the address of a file) makes no new words
 *   that a person must decide, so the entry goes along to the changed value (entryAfterNodeWrite).
 * @structure hashText · openMarks · marksKnownTo · releaseCovers · hasPhraseOf · itemValueOf · madeFrom · entryFor ·
 *   entryAfterNodeWrite
 * @usage const about = await entryFor(deps, subject, stored, { text, hash }, kinds);
 * @version-history
 *   2026-12-23 — entryAfterNodeWrite (security review portion 41).
 *   2026-12-23 — releaseCovers: a release covered every later text with the same phrase (security review
 *     portion 41).
 *   2026-12-23 — madeFrom and hasPhraseOf (security review portion 41).
 *   v1.0.1 — 2026-12-23 — entryFor `written`: an older entry's release covered a member's new write that
 *     added a field with an instruction (security review portion 41).
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 41). hashText, openMarks and marksKnownTo moved
 *     here from risk-core.ts, which still exports them.
 */
import { createHash } from 'node:crypto';
import type { Storage } from '../../storage/interface.js';
import { shownMemoryValue } from '../secret/records.js';
import { detectRiskRules } from './risk-rules.js';
import { olderRiskTextOf, riskTextOf } from '../content-risk/risk-text.js';
import type { RiskSubject } from './risk-store.js';
import type { RiskAccepted, RiskKind, RiskMark, RiskMarks } from '../content-risk/risk-types.js';

/** "sha256:<hex>" of a text, the way the pipeline hashes a memory record's words. */
export function hashText(text: string): string {
  return `sha256:${createHash('sha256').update(text, 'utf8').digest('hex')}`;
}

/** The marks a person has not accepted: their fingerprint is not in the item's acceptance. */
export function openMarks<M extends { fp?: string }>(marks: readonly M[], accepted: RiskAccepted | undefined): M[] {
  if (!accepted?.fps.length) return [...marks];
  const ok = new Set(accepted.fps);
  return marks.filter((m) => !m.fp || !ok.has(m.fp));
}

/**
 * Whether every phrase that is open now is one the entry has, although its hash differs. A read asks it
 * when no write waits: the hold of an item whose words changed stays then. A release stays only for the
 * words it was made on (releaseCovers). A phrase the entry does not have counts as new. A person's own
 * write of new words never asks this: it is checked at its own point.
 */
export function marksKnownTo(entry: RiskMarks, open: ReadonlyArray<{ fp?: string }>): boolean {
  if (!entry.marks.length) return false;
  const had = new Set(entry.marks.map((m) => m.fp).filter(Boolean));
  return open.every((m) => !!m.fp && had.has(m.fp));
}

/**
 * Whether the entry decides on the words with this hash when it holds nothing: a release covers exactly
 * the words that were released, so a text with the same phrase and other words around it is decided by
 * the rule of its home again. An entry from before every field was read (no `scan`) has another hash
 * although nobody changed the item, so there the phrases decide (marksKnownTo).
 */
export function releaseCovers(entry: RiskMarks, hash: string): boolean {
  return !entry.scan || (entry.hold?.forHash ?? entry.contentHash) === hash;
}

/** Whether one of these marks is of a phrase that the entry has too: the phrase is still in the item. */
export function hasPhraseOf(entry: RiskMarks, marks: ReadonlyArray<{ fp?: string }>): boolean {
  const had = new Set(entry.marks.map((m) => m.fp).filter(Boolean));
  return marks.some((m) => !!m.fp && had.has(m.fp));
}

/**
 * The stored value whose words are the item's: a memory record's, or a row's body. A record that holds a
 * credential is given as every read shows it. Undefined when there is none, or the item is of another kind.
 */
export async function itemValueOf(storage: Storage, s: RiskSubject): Promise<unknown> {
  if (s.kind === 'row') return (await storage.getWorkspaceRow(s.org, s.ws, s.space, s.id))?.body;
  if (s.kind !== 'memory') return undefined;
  const rec = s.owner ? await storage.getMemory(s.owner, s.key) : (await storage.getMemoryByKeysAnyOwner([s.key]))[0];
  return rec ? shownMemoryValue(rec.key, rec.value) : undefined;
}

/** Whether an entry was made from this value: from its words, or from the fewer words an older entry read. */
export function madeFrom(entry: Pick<RiskMarks, 'contentHash' | 'scan'>, value: unknown): boolean {
  return hashText(riskTextOf(value)) === entry.contentHash || (!entry.scan && hashText(olderRiskTextOf(value).text) === entry.contentHash);
}

/** A mark made on the older words, with its place in the present ones. */
function movedTo(text: string, older: string, m: RiskMark): RiskMark {
  if (text.startsWith(older)) return m;
  const phrase = older.slice(m.start, m.end);
  const at = phrase ? text.indexOf(phrase) : -1;
  return at < 0 ? m : { ...m, start: at, end: at + phrase.length };
}

/**
 * The entry as it stands for these words: with their `hash` when it is about them, as it is when it is
 * about earlier words of the same item, and null when it is about another item that had the same key.
 * `kinds` are the kinds in force, for the words an older entry did not read. `written`: the words come from
 * a write now, so words the entry did not read are new ones, and only a hold covers them.
 */
export async function entryFor(
  deps: { storage: Storage }, subject: RiskSubject, entry: RiskMarks | null, words: { text: string; hash: string }, kinds: readonly RiskKind[],
  opts: { written?: boolean } = {},
): Promise<RiskMarks | null> {
  if (!entry || entry.contentHash === words.hash) return entry;
  const other = entry.binned ? null : entry;
  if (entry.scan) return other;
  const value = await itemValueOf(deps.storage, subject);
  const older = value === undefined ? null : olderRiskTextOf(value);
  // The value in the store must be the words in hand too: a write can come between.
  if (!older || hashText(older.text) !== entry.contentHash || hashText(riskTextOf(value)) !== words.hash) return other;
  if (entry.hold?.status !== 'held' && older.added) {
    if (opts.written) return other;
    const more = detectRiskRules(older.added, kinds);
    const open = openMarks(more.marks, entry.accepted);
    if (more.truncatedAt || more.more || (open.length && !marksKnownTo(entry, open))) return other;
  }
  return {
    ...entry, contentHash: words.hash, marks: entry.marks.map((m) => movedTo(words.text, older.text, m)),
    ...(entry.accepted?.hash === entry.contentHash ? { accepted: { ...entry.accepted, hash: words.hash } } : {}),
  };
}

/**
 * The entry for the value that the node itself put in the place of `before`: it changed a field it owns
 * or the address of a file, and nobody wrote new words. What a person decided goes along. Null when the
 * entry is not about `before`, and when it holds nothing and the rules find a phrase in `after` that it
 * does not have: nobody has decided that one. Never for the value a person, an agent or an app wrote.
 */
export function entryAfterNodeWrite(entry: RiskMarks, before: unknown, after: unknown): RiskMarks | null {
  const words = (v: unknown): string => (entry.scan ? riskTextOf(v) : olderRiskTextOf(v).text);
  const [older, text] = [words(before), words(after)];
  const [was, hash] = [hashText(older), hashText(text)];
  const about = entry.contentHash === was;
  // The entry can be about other words that a read marked, and its release about these.
  const released = entry.hold?.status === 'released' && entry.hold.forHash === was;
  if (!about && !released) return null;
  if (was === hash) return entry;
  if (entry.hold?.status !== 'held') {
    const found = detectRiskRules(riskTextOf(after), entry.kinds);
    const open = openMarks(found.marks, entry.accepted);
    if ((found.truncatedAt && !entry.truncatedAt) || (found.more && !entry.more) || (open.length && !marksKnownTo(entry, open))) return null;
  }
  return {
    ...entry,
    ...(released ? { hold: { ...entry.hold!, forHash: hash } } : {}),
    ...(about ? { contentHash: hash, marks: entry.marks.map((m) => movedTo(text, older, m)) } : {}),
    ...(entry.accepted?.hash === was ? { accepted: { ...entry.accepted, hash } } : {}),
  };
}
