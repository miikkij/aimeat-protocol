/**
 * @file src/services/content/risk-copies.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description More than one record at one workspace key, and what was decided on each. A workspace's marks
 *   are kept per key (risk-store.ts subjectIdOf), and a memory record per holder and key, so a key can
 *   have a deleted record of one member in the bin and a record of another beside it, and after a restore
 *   both are stored. With one entry for the key, the check of the second record's words removed what was
 *   decided on the first: a delete, a clean write by anybody and a restore ended a hold without the
 *   permission a release needs.
 *
 *   So an entry keeps in `copies` the held, released and accepted entries of the other records at its key.
 *   A copy counts for its own words only, as the entry of a record in the bin does (risk-entry.ts
 *   entryFor finds the one that is about the words in hand). It stays while a record with those words is
 *   stored or in the bin, so an edit of a document still ends what was held in its earlier words. When the
 *   key's own words have no marks, the entry holds the copies and nothing else, with no hash.
 *
 *   A person's own record has no copies: its entry is per holder, and a write at a deleted record's key
 *   takes the bin's row.
 * @structure valuesAtKey · entriesOf · asCopy · isDecided · withCopies · besideNew · decidedEntry · Whereabouts · settledEntry
 * @usage const stays = await besideNew(storage, key, stored, newHash);
 *   const next = withCopies(marks, entriesOf(stored).filter(stays));
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 41).
 */
import type { Storage } from '../../storage/interface.js';
import { shownMemoryValue } from '../secret/records.js';
import { hashText, madeFrom } from './risk-entry.js';
import { riskTextOf } from './risk-text.js';
import type { RiskMarks } from './risk-types.js';

/** Rows of the bin read per page. */
const PAGE = 100;

/** The values of every record at one key, whoever holds it: those stored now, and those in the bin. */
export async function valuesAtKey(storage: Storage, key: string): Promise<{ live: unknown[]; bin: unknown[] }> {
  const live = async (): Promise<unknown[]> => (await storage.getMemoryByKeysAnyOwner([key])).map((r) => shownMemoryValue(r.key, r.value));
  // Stored records are read before and after the bin: a delete or a restore between two reads would hide one.
  const before = await live();
  const bin: unknown[] = [];
  for (let offset = 0; ; offset += PAGE) {
    // The prefix read also answers longer keys.
    const { items } = await storage.listAllDeletedMemory({ prefix: key, limit: PAGE, offset });
    for (const r of items) if (r.key === key) bin.push(shownMemoryValue(r.key, r.value));
    if (items.length < PAGE) break;
  }
  return { live: await live(), bin: [...bin, ...before] };
}

/** The entry of the key's own words, when it has one, and the copies: each by itself, and each with a hash of its own. */
export function entriesOf(entry: RiskMarks): RiskMarks[] {
  if (!entry.copies) return entry.contentHash ? [entry] : [];
  const own: RiskMarks = { ...entry };
  delete own.copies;
  return [...(own.contentHash ? [own] : []), ...entry.copies];
}

/** An entry as one of another record at the key: about its own words only. */
export function asCopy(m: RiskMarks): RiskMarks {
  const own: RiskMarks = { ...m, binned: true };
  delete own.copies;
  return own;
}

/** Whether somebody decided on the entry's words, or a hold waits for them to. */
export const isDecided = (m: RiskMarks): boolean => !!m.hold || !!m.accepted;

/** The entry to store for a key: its own words' (`main`, or null) with the copies, or null when there is nothing. */
export function withCopies(main: RiskMarks | null, copies: readonly RiskMarks[]): RiskMarks | null {
  const own = main?.contentHash ? { ...main } : null;
  if (own) delete own.copies;
  const had = new Set(own ? [own.contentHash] : []);
  const rest: RiskMarks[] = [];
  for (const c of copies) {
    if (had.has(c.contentHash)) continue;
    had.add(c.contentHash);
    rest.push(asCopy(c));
  }
  if (!rest.length) return own;
  if (own) return { ...own, copies: rest };
  const { detect, point, at } = rest[0]!;
  return { v: 1, contentHash: '', detect, point, at, marks: [], kinds: [], scan: 2, binned: true, copies: rest };
}

/**
 * Which decided entries stay when the words with `newHash` are marked at the key: those of another record
 * there, stored or in the bin. A record that has the new words is the one being marked. An entry that
 * `stored` did not have, because it was written since, stays too: the daily run settles it.
 */
export async function besideNew(storage: Storage, key: string, stored: RiskMarks | null, newHash: string | undefined): Promise<(m: RiskMarks) => boolean> {
  const seen = stored ? entriesOf(stored) : [];
  const asked = seen.filter((m) => isDecided(m) && m.contentHash !== newHash);
  const gone = new Set(seen.map((m) => m.contentHash));
  if (asked.length) {
    const { live, bin } = await valuesAtKey(storage, key);
    const others = [...live, ...bin].filter((v) => !newHash || hashText(riskTextOf(v)) !== newHash);
    for (const m of asked) if (others.some((v) => madeFrom(m, v))) gone.delete(m.contentHash);
  }
  return (m) => isDecided(m) && m.contentHash !== newHash && !gone.has(m.contentHash);
}

/**
 * The entry after a decision on one of the records at the key (`chosen` by its hash) or on each (without
 * one). `change` answers null to remove an entry and undefined to leave it; so does this function.
 */
export function decidedEntry(entry: RiskMarks, chosen: string | undefined, change: (m: RiskMarks) => RiskMarks | null | undefined): RiskMarks | null | undefined {
  let changed = false;
  const [main, ...copies] = [entry.contentHash ? entriesOf(entry)[0]! : null, ...(entry.copies ?? [])].map((m) => {
    const next = m && (chosen === undefined || m.contentHash === chosen) ? change(m) : undefined;
    if (next === undefined) return m;
    changed = true;
    return next;
  });
  return changed ? withCopies(main!, copies.filter((c) => c !== null)) : undefined;
}

/** Where the record an entry is about is now. `undefined`: not known, so the entry stays as it is. */
export type Whereabouts = (m: RiskMarks) => 'live' | 'bin' | 'gone' | undefined;

/**
 * The entry after its records were deleted, restored or purged: null to remove it, undefined when it does
 * not change. `several`: records with different words are stored at the key, so none of them is the one
 * whose decisions a read may take without its words.
 */
export function settledEntry(entry: RiskMarks, where: Whereabouts, several: boolean): RiskMarks | null | undefined {
  let main: RiskMarks | null = entry.contentHash ? entriesOf(entry)[0]! : null;
  let copies = (entry.copies ?? []).filter((c) => where(c) !== 'gone');
  const back = (m: RiskMarks): RiskMarks => { const own = { ...m }; delete own.binned; return own; };
  const at = main ? where(main) : undefined;
  if (at === 'gone') main = null;
  else if (at === 'live' && several && isDecided(main!)) { copies = [asCopy(main!), ...copies]; main = null; }
  else if (at === 'live') main = back(main!);
  if (!main && !several) {
    const one = copies.find((c) => where(c) === 'live');
    if (one) { main = back(one); copies = copies.filter((c) => c !== one); }
  }
  const next = withCopies(main, copies);
  return JSON.stringify(next) === JSON.stringify(entry) ? undefined : next;
}
