/**
 * @file src/services/content/risk-holder.ts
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
 *   AN ENTRY FROM BEFORE has the id `memory:<key>` and no `holder`. It is the entry of the record whose
 *   words it was made from, and bindOld puts it under that record's id: on a read in memory only, and in
 *   the store at the next write of an entry of that key and in the daily run (risk-bin.ts).
 *
 *   A RECORD THAT CHANGES HOLDER takes its entry along (carryRiskEntries): a publish that puts the
 *   published copy under the person instead of their agent, a draft that another member writes over, and
 *   an organism that keeps what a departing member held. A copy that stays behind in the bin keeps its
 *   entry too, so a restore of it ends no hold.
 * @structure memoryIdOf · publicIdOf · memoryPartsOf · readRisk · updateRiskRecord · bindOld · idsAtKey ·
 *   entryOfWords · HolderChange · carryRiskEntries · binGoneRiskEntries
 * @usage await bindOld(storage, items, [key]); const entry = items[memoryIdOf(holder, key)];
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 41).
 */
import type { Storage } from '../../storage/interface.js';
import { updateRecord, UNCHANGED } from '../record-cas.js';
import { shownMemoryValue } from '../secret/records.js';
import { madeFrom } from './risk-entry.js';
import { binnedRisk, workspaceRiskKey } from './risk-keys.js';
import { workspaceItemOfKey } from './shared-profile-key.js';
import type { RiskMarks } from './risk-types.js';

/** Rows of the bin, or stored records, read per page. */
const PAGE = 100;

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
  // A holder can have a colon of its own (`eco:shop#alice@n`, `organism:<id>`); a workspace's key starts with `organism.`.
  const m = /^memory:(?:(?!organism\.)(.+?):)?(organism\..+)$/su.exec(id);
  return m ? { holder: m[1] ?? '', key: m[2]! } : null;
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

/** Change the entries of one risk record, on the version that was read. `change` answers whether it changed any. */
export async function updateRiskRecord(
  storage: Storage, owner: string, key: string, change: (items: Items) => boolean | Promise<boolean>,
): Promise<void> {
  await updateRecord(storage, owner, key, readRisk,
    async (cur) => (await change(cur.items) ? { v: 1 as const, items: storedForm(cur.items) } : UNCHANGED), { tag: 'contentrisk', visibility: 'private' });
}

/** Every record at one key in the deleted-memory bin. */
async function inBin(storage: Storage, key: string): Promise<Row[]> {
  const out: Row[] = [];
  for (let offset = 0; ; offset += PAGE) {
    // The prefix read also answers longer keys.
    const { items } = await storage.listAllDeletedMemory({ prefix: key, limit: PAGE, offset });
    out.push(...items.filter((r) => r.key === key));
    if (items.length < PAGE) return out;
  }
}

/**
 * The holder of the record an entry from before is about: the one whose words it was made from, stored
 * or in the bin, or else the only one there is, whose words changed since. Null when it is about none.
 */
async function holderOfOld(storage: Storage, key: string, entry: RiskMarks, stored: readonly Row[]): Promise<string | null> {
  const isOf = (r: Row): boolean => madeFrom(entry, shownMemoryValue(key, r.value));
  const same = stored.find(isOf);
  if (same) return same.ownerGaii;
  const bin = await inBin(storage, key);
  const deleted = bin.find(isOf);
  if (deleted) return deleted.ownerGaii;
  // An entry of a record in the bin counts for its own words only, so it is not another stored record's.
  if (stored.length) return stored.length === 1 && !entry.binned ? stored[0]!.ownerGaii : null;
  return bin.length === 1 ? bin[0]!.ownerGaii : null;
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
    for (const r of await storage.getMemoryByKeysAnyOwner(page)) stored.set(r.key, [...(stored.get(r.key) ?? []), r]);
    for (const key of page) {
      const was = memoryIdOf('', key);
      const entry = items[was]!;
      const holder = await holderOfOld(storage, key, entry, stored.get(key) ?? []);
      if (!holder && !opts.drop) continue;
      delete items[was];
      changed = true;
      // An entry the record has under its own id is newer.
      if (holder) items[memoryIdOf(holder, key)] ??= entry;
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
 * is held by whoever published it, who need not hold the published one. An entry with this hash first, a
 * held one before the others; then one that was made from fewer words (risk-entry.ts).
 */
export function entryOfWords(items: Items, key: string, hash: string): string | null {
  const rank = (m: RiskMarks): number => (m.contentHash === hash ? 4 : m.scan ? 0 : 2) + (m.hold?.status === 'held' ? 1 : 0);
  const ids = idsAtKey(items, key).filter((id) => isMarks(items[id]) && rank(items[id]!) > 1);
  return ids.sort((a, b) => rank(items[b]!) - rank(items[a]!))[0] ?? null;
}

/** One write per workspace's risk record, for `keys` of any workspace; one with no entry at them is passed over. */
async function changeEntries(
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
 * record of their own at the key stays: it was decided on their words.
 */
export async function carryRiskEntries(storage: Storage, nodeId: string, moves: readonly HolderChange[]): Promise<void> {
  const byKey = new Map(moves.filter((m) => m.from !== m.to).map((m) => [m.key, m]));
  if (!byKey.size) return;
  await changeEntries(storage, nodeId, byKey.keys(), (items, keys) => {
    let changed = false;
    for (const key of keys) {
      const { from, to, gone } = byKey.get(key)!;
      const id = memoryIdOf(from, key);
      const entry = items[id];
      if (!isMarks(entry) || entry.binned) continue;
      const own = items[memoryIdOf(to, key)];
      if (gone || !isMarks(own) || own.binned) items[memoryIdOf(to, key)] = entry;
      if (gone) delete items[id]; else toBin(items, id);
      changed = true;
    }
    return changed;
  });
}

/**
 * Copies of workspace documents went (`keys`: a consumed or deleted draft, a deleted bare key or published
 * copy). The entry of every holder with no record stored there now stays with the record in the bin, and
 * goes when a restore needs nothing of it. The entry of a record that is still stored stays as it is.
 */
export async function binGoneRiskEntries(storage: Storage, nodeId: string, keys: readonly string[]): Promise<void> {
  await changeEntries(storage, nodeId, keys, async (items, mine) => {
    const stored = new Set<string>();
    for (const r of await storage.getMemoryByKeysAnyOwner([...mine])) { stored.add(r.key); stored.add(memoryIdOf(r.ownerGaii, r.key)); }
    let changed = false;
    for (const id of Object.keys(items)) {
      const at = memoryPartsOf(id);
      if (!at || !mine.has(at.key) || stored.has(at.holder ? id : at.key)) continue;
      if (toBin(items, id)) changed = true;
    }
    return changed;
  });
}
