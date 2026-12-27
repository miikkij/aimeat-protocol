/**
 * @file src/services/content-record/risk-holder.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whose record a workspace item's risk marks are about. A memory record is kept per holder
 *   and key, so several members can have a record at one workspace key: one stored beside another, or one
 *   in the deleted-memory bin while another is stored. The marks of a workspace's documents were kept per
 *   key until 2026-12-23, and one member's record then ended, took over or hid what was decided on
 *   another's.
 *
 *   THE ID. `memory:<holder>:<key>`, the form a person's own record has (facts-store.ts sourceIdOf). The
 *   people's list names the item without its holder (`subject_id`), and its `ref` with it.
 *
 *   AS STORED, the only entry at a key keeps the id `memory:<key>`, and its `holder` is a field of it: the
 *   release before finds it there, which matters while both run during a deploy. Several members' entries at
 *   one key are stored under the ids above. readRisk and updateRiskRecord are the one place that knows.
 *
 *   AN ENTRY FROM BEFORE has the id `memory:<key>` and no `holder`. It is the entry of every record whose
 *   words it was made from, and bindOld puts it under the ids of those records: on a read in memory only,
 *   and in the store at the next write of an entry of that key and in the daily run (risk-bin.ts).
 *
 *   A RECORD THAT CHANGES HOLDER takes its entry along (carryRiskEntries): a publish that puts the
 *   published copy under the person instead of their agent, a draft that another member writes over, and
 *   an organism that keeps what a departing member held. A hold and an acceptance go along; a release
 *   goes along only with the words that were released. A copy that stays behind in the bin keeps its
 *   entry too, so a restore of it ends no hold.
 *
 *   A RECORD THAT IS COPIED TO ANOTHER KEY with the same words (a published document opened again as a
 *   draft) gives the copy the same entry (copyRiskEntry).
 * @structure memoryIdOf · publicIdOf · memoryPartsOf · readRisk · updateRiskRecord · bindOld · idsAtKey ·
 *   entryOfWords · changeEntries · HolderChange · carryRiskEntries · copyRiskEntry · binGoneRiskEntries
 * @usage await bindOld(storage, items, [key]); const entry = items[memoryIdOf(holder, key)];
 * @version-history
 *   2026-12-25 — inBin finds every record of the key, also when another one is restored between two pages
 *     (security review portion 59, F-bc9dc1a667).
 *   2026-12-24 — memoryPartsOf finds the key with a plain search; the answers are the same (code scanning #1928).
 *   2026-12-24 — updateRiskRecord waits a random moment between more attempts: a workspace has one risk record,
 *     and ten publishes at once made some of them give up (security review portion 41).
 *   2026-12-23 — changeEntries is exported, for risk-publish.ts (security review portion 41).
 *   v1.1.0 — 2026-12-23 — A release goes to another holder's record only with the released words; an entry of
 *     a record that was just restored goes along with the record; an entry from before is put under every
 *     record with its words; a version copy takes the entry of a stored record before one in the bin;
 *     copyRiskEntry (security review portion 41).
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 41).
 */
import type { Storage } from '../../storage/interface.js';
import { deletedMemoryPages } from '../../storage/memory-pages.js';
import { updateRecord, UNCHANGED } from '../record-cas.js';
import { shownMemoryValue } from '../secret/records.js';
import { madeFrom } from './risk-entry.js';
import { binnedRisk, workspaceRiskKey } from '../content-risk/risk-keys.js';
import { workspaceItemOfKey } from '../place/shared-profile-key.js';
import type { RiskMarks } from '../content-risk/risk-types.js';

/** Rows of the bin, or stored records, read per page. */
const PAGE = 100;
/** How the key of a workspace's record starts. */
const KEY_START = 'organism.';

type Items = Record<string, RiskMarks>;
type Row = { ownerGaii: string; value: unknown };
const isMarks = (v: unknown): v is RiskMarks => !!v && typeof v === 'object' && (v as RiskMarks).v === 1 && Array.isArray((v as RiskMarks).marks);

/** The id the marks of one holder's record are kept under; with no holder, the id of an entry from before. */
export const memoryIdOf = (holder: string, key: string): string => (holder ? `memory:${holder}:${key}` : `memory:${key}`);

/**
 * The holder and the key that an id in a workspace's risk record names; the holder is empty in an id from
 * before. Null for another kind of item.
 */
export function memoryPartsOf(id: string): { holder: string; key: string } | null {
  if (!id.startsWith('memory:')) return null;
  const rest = id.slice('memory:'.length);
  // A holder can have a colon of its own (`eco:shop#alice@n`, `organism:<id>`); a workspace's key starts with `organism.`.
  const at = rest.startsWith(KEY_START) ? 0 : rest.indexOf(`:${KEY_START}`, 1) + 1;
  if (at === 0 && !rest.startsWith(KEY_START)) return null;
  const key = rest.slice(at);
  return key.length > KEY_START.length ? { holder: rest.slice(0, Math.max(0, at - 1)), key } : null;
}

/** An id of a workspace's risk record as the people's list and the notices give it: without the holder. */
export function publicIdOf(id: string): string {
  const at = memoryPartsOf(id);
  return at ? memoryIdOf('', at.key) : id;
}

/** The entries of a stored risk record, each under its own id: an entry stored with its `holder` as a field too. */
export function readRisk(value: unknown): { v: 1; items: Items } {
  const stored = (value as { items?: unknown } | null | undefined)?.items;
  const items: Items = stored && typeof stored === 'object' ? { ...(stored as Items) } : {};
  for (const [id, entry] of Object.entries(items)) {
    if (!isMarks(entry) || !entry.holder) continue;
    const { holder, ...marks } = entry;
    delete items[id];
    const at = memoryPartsOf(id);
    if (at) items[memoryIdOf(at.holder || holder, at.key)] ??= marks;
  }
  return { v: 1, items };
}

/** The entries as they are stored: the only one at its key without its holder in the id. */
function storedForm(items: Items): Items {
  const atKey = new Map<string, number>();
  for (const id of Object.keys(items)) { const at = memoryPartsOf(id); if (at) atKey.set(at.key, (atKey.get(at.key) ?? 0) + 1); }
  return Object.fromEntries(Object.entries(items).map(([id, entry]) => {
    const at = memoryPartsOf(id);
    return at?.holder && atKey.get(at.key) === 1 && isMarks(entry) ? [memoryIdOf('', at.key), { ...entry, holder: at.holder }] : [id, entry];
  }));
}

/** One record holds the marks of a whole workspace, so writers meet: 30 attempts, some seconds at most. */
const BUSY = { attempts: 30, waitMs: 8 };

/** Change the entries of one risk record, on the version that was read. `change` answers whether it changed any. */
export async function updateRiskRecord(
  storage: Storage, owner: string, key: string, change: (items: Items) => boolean | Promise<boolean>,
): Promise<void> {
  await updateRecord(storage, owner, key, readRisk,
    async (cur) => (await change(cur.items) ? { v: 1 as const, items: storedForm(cur.items) } : UNCHANGED), { tag: 'contentrisk', visibility: 'private', busy: BUSY });
}

/** Every stored record at these keys, whoever holds it. */
async function storedAt(storage: Storage, keys: Iterable<string>): Promise<Array<Row & { key: string }>> {
  const all = [...keys];
  const out: Array<Row & { key: string }> = [];
  for (let i = 0; i < all.length; i += PAGE) out.push(...await storage.getMemoryByKeysAnyOwner(all.slice(i, i + PAGE)));
  return out;
}

/** Every record at one key in the deleted-memory bin. */
async function inBin(storage: Storage, key: string): Promise<Row[]> {
  const out: Row[] = [];
  // The prefix read also answers longer keys.
  for await (const items of deletedMemoryPages(storage, { prefix: key }, PAGE)) out.push(...items.filter((r) => r.key === key));
  return out;
}

/**
 * The holders of the records an entry from before is about: every stored record whose words it was made
 * from, since it covered each of them; else those in the bin with these words; else the only record
 * there is, whose words changed since. Empty when it is about none.
 */
async function holdersOfOld(storage: Storage, key: string, entry: RiskMarks, stored: readonly Row[]): Promise<string[]> {
  const withItsWords = (rows: readonly Row[]): string[] => rows.filter((r) => madeFrom(entry, shownMemoryValue(key, r.value))).map((r) => r.ownerGaii);
  const same = withItsWords(stored);
  if (same.length) return same;
  const bin = await inBin(storage, key);
  const deleted = withItsWords(bin);
  if (deleted.length) return deleted;
  // An entry of a record in the bin counts for its own words only, so it is not another stored record's.
  if (stored.length) return stored.length === 1 && !entry.binned ? [stored[0]!.ownerGaii] : [];
  return bin.length === 1 ? [bin[0]!.ownerGaii] : [];
}

/**
 * Put the entries from before (those at `keys`, or every one) under the ids of their records, in `items`.
 * With `drop`, one that is about no record goes. Answers whether anything changed. Reads no record when
 * there is no entry from before.
 */
export async function bindOld(storage: Storage, items: Items, keys?: Iterable<string>, opts: { drop?: boolean } = {}): Promise<boolean> {
  const ids = keys ? [...new Set(keys)].map((k) => memoryIdOf('', k)) : Object.keys(items);
  const old = ids.filter((id) => isMarks(items[id]) && memoryPartsOf(id)?.holder === '').map((id) => id.slice('memory:'.length));
  let changed = false;
  for (let i = 0; i < old.length; i += PAGE) {
    const page = old.slice(i, i + PAGE);
    const stored = new Map<string, Row[]>();
    for (const r of await storedAt(storage, page)) stored.set(r.key, [...(stored.get(r.key) ?? []), r]);
    for (const key of page) {
      const was = memoryIdOf('', key);
      const entry = items[was]!;
      const holders = await holdersOfOld(storage, key, entry, stored.get(key) ?? []);
      if (!holders.length && !opts.drop) continue;
      delete items[was];
      changed = true;
      // An entry the record has under its own id is newer.
      for (const holder of holders) items[memoryIdOf(holder, key)] ??= entry;
    }
  }
  return changed;
}

/** The ids of every entry at one key, whoever holds the record. */
export function idsAtKey(items: Items, key: string): string[] {
  return Object.keys(items).filter((id) => memoryPartsOf(id)?.key === key);
}

/**
 * The id of the entry at a published copy's key that is about these words, for a version copy: that copy
 * is held by whoever published it, who need not hold the published one. An entry with this hash first,
 * then one that was made from fewer words (risk-entry.ts). Of either, the entry of a stored record goes
 * before one of a record in the bin, which nobody can release, and a held one before the others.
 */
export function entryOfWords(items: Items, key: string, hash: string): string | null {
  const rank = (m: RiskMarks): number => (m.contentHash === hash ? 8 : m.scan ? 0 : 4) + (m.binned ? 0 : 2) + (m.hold?.status === 'held' ? 1 : 0);
  const ids = idsAtKey(items, key).filter((id) => isMarks(items[id]) && rank(items[id]!) >= 4);
  return ids.sort((a, b) => rank(items[b]!) - rank(items[a]!))[0] ?? null;
}

/** One write per workspace's risk record, for `keys` of any workspace; one with no entry at them is passed over. */
export async function changeEntries(
  storage: Storage, nodeId: string, keys: Iterable<string>, change: (items: Items, keys: ReadonlySet<string>) => boolean | Promise<boolean>,
): Promise<void> {
  const owner = `system@${nodeId}`;
  const byRecord = new Map<string, Set<string>>();
  for (const key of keys) {
    const at = workspaceItemOfKey(key);
    if (!at) continue;
    const record = workspaceRiskKey(at.organismId, at.ws);
    byRecord.set(record, (byRecord.get(record) ?? new Set<string>()).add(key));
  }
  for (const [record, mine] of byRecord) {
    const rec = await storage.getMemory(owner, record);
    if (!rec || !Object.keys(readRisk(rec.value).items).some((id) => mine.has(memoryPartsOf(id)?.key ?? ''))) continue;
    await updateRiskRecord(storage, owner, record, async (items) => {
      const bound = await bindOld(storage, items, mine);
      return (await change(items, mine)) || bound;
    });
  }
}

/** Keep of an entry what stays while its record is in the bin (risk-keys.ts binnedRisk). Answers whether it changed. */
function toBin(items: Items, id: string): boolean {
  if (!(id in items) || (items[id] as RiskMarks | null)?.binned) return false;
  const kept = binnedRisk(items[id]);
  if (kept) items[id] = kept; else delete items[id];
  return true;
}

/** A record that has another holder now. `gone`: nothing of it stays with the one it came from, in the bin either. */
export interface HolderChange { key: string; from: string; to: string; gone?: true }

/**
 * The entry of each record goes with it to its new holder. An entry that the new holder has for a stored
 * record of their own at the key stays: it was decided on their words. A release goes along only when the
 * new record has exactly the entry's words (risk-entry.ts releaseCovers); a hold and an acceptance always.
 *
 * An entry still marked `binned` belongs to the record that moves when it was made from its words: the
 * record was restored, and the restore is not settled yet (risk-bin.ts).
 */
export async function carryRiskEntries(storage: Storage, nodeId: string, moves: readonly HolderChange[]): Promise<void> {
  const byKey = new Map(moves.filter((m) => m.from !== m.to).map((m) => [m.key, m]));
  if (!byKey.size) return;
  await changeEntries(storage, nodeId, byKey.keys(), async (items, keys) => {
    const stored = new Map((await storedAt(storage, keys)).map((r) => [memoryIdOf(r.ownerGaii, r.key), r]));
    const hasWordsOf = (entry: RiskMarks, key: string, r: Row | undefined): boolean => !!r && madeFrom(entry, shownMemoryValue(key, r.value));
    let changed = false;
    for (const key of keys) {
      const { from, to, gone } = byKey.get(key)!;
      const [id, toId] = [memoryIdOf(from, key), memoryIdOf(to, key)];
      const entry = items[id];
      if (!isMarks(entry)) continue;
      if (entry.binned) {
        const moved = gone ? stored.get(toId) : (await inBin(storage, key)).find((r) => r.ownerGaii === from);
        if (!hasWordsOf(entry, key, moved)) {
          // Of an earlier record of theirs, which the one that moved had replaced.
          if (gone) { delete items[id]; changed = true; }
          continue;
        }
      }
      const own = items[toId];
      if (gone || !isMarks(own) || own.binned) {
        const goes = { ...entry };
        delete goes.binned;
        if (goes.scan && goes.hold?.status === 'released' && !hasWordsOf(goes, key, stored.get(toId))) delete goes.hold;
        items[toId] = goes;
      }
      if (gone) delete items[id]; else toBin(items, id);
      changed = true;
    }
    return changed;
  });
}

/** One record of a workspace document, by its holder and key. */
export interface RecordAt { owner: string; key: string }

/** A record was stored with the words of another one of the same document: what was decided on them holds for both. */
export async function copyRiskEntry(storage: Storage, nodeId: string, from: RecordAt, to: RecordAt): Promise<void> {
  await changeEntries(storage, nodeId, [from.key, to.key], (items) => {
    const entry = items[memoryIdOf(from.owner, from.key)];
    if (!isMarks(entry) || entry.binned) return false;
    items[memoryIdOf(to.owner, to.key)] = entry;
    return true;
  });
}

/**
 * Copies of workspace documents went (`keys`: a consumed or deleted draft, a deleted bare key or published
 * copy, the other members' copies when a write leaves one). The entry of every holder with no record stored there now stays with the record in the bin, and
 * goes when a restore needs nothing of it. The entry of a record that is still stored stays as it is.
 */
export async function binGoneRiskEntries(storage: Storage, nodeId: string, keys: readonly string[]): Promise<void> {
  await changeEntries(storage, nodeId, keys, async (items, mine) => {
    const stored = new Set<string>();
    for (const r of await storedAt(storage, mine)) { stored.add(r.key); stored.add(memoryIdOf(r.ownerGaii, r.key)); }
    let changed = false;
    for (const id of Object.keys(items)) {
      const at = memoryPartsOf(id);
      if (!at || !mine.has(at.key) || stored.has(at.holder ? id : at.key)) continue;
      if (toBin(items, id)) changed = true;
    }
    return changed;
  });
}
