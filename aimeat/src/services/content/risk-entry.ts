/**
 * @file src/services/content/risk-entry.ts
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
 * @structure hashText · openMarks · marksKnownTo · itemValueOf · madeFrom · entryFor
 * @usage const about = await entryFor(deps, subject, stored, { text, hash }, kinds);
 * @version-history
 *   v1.1.0 — 2026-12-23 — entryFor finds the entry of another record at the same workspace key
 *     (risk-copies.ts); madeFrom (security review portion 41).
 *   v1.0.1 — 2026-12-23 — entryFor `written`: an older entry's release covered a member's new write that
 *     added a field with an instruction (security review portion 41).
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 41). hashText, openMarks and marksKnownTo moved
 *     here from risk-core.ts, which still exports them.
 */
import { createHash } from 'node:crypto';
import type { Storage } from '../../storage/interface.js';
import { shownMemoryValue } from '../secret/records.js';
import { detectRiskRules } from './risk-rules.js';
import { olderRiskTextOf, riskTextOf } from './risk-text.js';
import type { RiskSubject } from './risk-store.js';
import type { RiskAccepted, RiskKind, RiskMark, RiskMarks } from './risk-types.js';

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
 * Whether an entry covers the item in hand although its hash differs: it had marks, and every mark that
 * is open now is one of them. A read asks it when no write waits: the entry is from before every string
 * of a value was read, or the node changed the item itself (a booking's status), and a release or a hold
 * a person decided then stays. A phrase the entry does not have counts as new. A person's own write of
 * new words never asks this: it is checked at its own point.
 */
export function marksKnownTo(entry: RiskMarks, open: ReadonlyArray<{ fp?: string }>): boolean {
  if (!entry.marks.length) return false;
  const had = new Set(entry.marks.map((m) => m.fp).filter(Boolean));
  return open.every((m) => !!m.fp && had.has(m.fp));
}

/**
 * The stored value whose words are the item's: a memory record's, or a row's body. A record that holds a
 * credential is given as every read shows it. Undefined when there is none, or the item is of another kind.
 * Without an owner, several records can stand at the key: `is` chooses one, and the first is given when
 * it chooses none.
 */
export async function itemValueOf(storage: Storage, s: RiskSubject, is?: (value: unknown) => boolean): Promise<unknown> {
  if (s.kind === 'row') return (await storage.getWorkspaceRow(s.org, s.ws, s.space, s.id))?.body;
  if (s.kind !== 'memory') return undefined;
  const found = s.owner ? [await storage.getMemory(s.owner, s.key)] : await storage.getMemoryByKeysAnyOwner([s.key]);
  const values = found.flatMap((rec) => (rec ? [shownMemoryValue(rec.key, rec.value)] : []));
  return (is && values.find(is)) ?? values[0];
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
 * a write now, so words the entry did not read are new ones, and only a hold covers them. The entry of
 * another record at the key is found among the `copies` (risk-copies.ts).
 */
export async function entryFor(
  deps: { storage: Storage }, subject: RiskSubject, entry: RiskMarks | null, words: { text: string; hash: string }, kinds: readonly RiskKind[],
  opts: { written?: boolean } = {},
): Promise<RiskMarks | null> {
  const own = await oneEntryFor(deps, subject, entry, words, kinds, opts);
  if (own?.contentHash === words.hash) return own;
  for (const copy of entry?.copies ?? []) {
    const about = await oneEntryFor(deps, subject, copy, words, kinds, opts);
    if (about) return about;
  }
  return own;
}

async function oneEntryFor(
  deps: { storage: Storage }, subject: RiskSubject, entry: RiskMarks | null, words: { text: string; hash: string }, kinds: readonly RiskKind[],
  opts: { written?: boolean },
): Promise<RiskMarks | null> {
  if (!entry || entry.contentHash === words.hash) return entry;
  const other = entry.binned ? null : entry;
  if (entry.scan) return other;
  const value = await itemValueOf(deps.storage, subject, (v) => hashText(riskTextOf(v)) === words.hash);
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
