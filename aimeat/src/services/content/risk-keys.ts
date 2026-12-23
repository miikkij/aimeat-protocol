/**
 * @file src/services/content/risk-keys.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Where the content risk marks of a person's messages and posts and of a workspace's items
 *   are kept, as keys, and the removal of one item's entry when the item is deleted. It imports only
 *   the record write helper, so the delete paths (a workspace document, a comment, a row, a message, a
 *   post) can call it without an import cycle through the content pipeline. risk-store.ts reads and
 *   writes the same records.
 *
 *   A DELETED ITEM TAKES ITS MARKS WITH IT. The marks keep no words of the content (risk-store.ts
 *   strips the excerpt), but their entry names the item and who wrote it, so it goes with the item. A
 *   memory record goes into the bin and can come back, so its entry goes there with it, marked `binned`,
 *   and is removed with the record (risk-bin.ts); a delete and a restore would else end a hold.
 * @structure personRiskKey · workspaceRiskKey · dropPersonRiskEntry · dropPersonRiskPrefix · dropWorkspaceRiskEntry ·
 *   binnedRisk · isInMemoryBin · binWorkspaceRiskEntries · binDocumentCopyRiskEntries · pruneRowRiskEntries
 * @usage await dropWorkspaceRiskEntry(storage, nodeId, org, ws, `row:${namespace}:${id}`);
 * @version-history
 *   2026-12-23 — binnedRisk keeps an entry that holds the decisions on other records at its key
 *     (risk-copies.ts; security review portion 41).
 *   2026-12-23 — The entries of a document's copy and of a comment stay with the record in the bin:
 *     binWorkspaceRiskEntries, and binDocumentCopyRiskEntries in place of dropDocumentCopyRiskEntries;
 *     binnedRisk and isInMemoryBin (security review portion 41).
 *   2026-12-23 — dropPersonRiskPrefix takes `before`, for the removal of an agent (security review portion 41).
 *   2026-12-16 — dropDocumentCopyRiskEntries: a document's draft and bare copy keep their marks in the
 *     workspace's record, so the publish that consumes a draft and the delete of a copy remove its entry
 *     (wish-content-risk-settings-of-bare-and-draft-document-keys-the-ar).
 *   v1.0.0 — 2026-11-21 — Initial (wish-sis-ll-n-riskimerkinn-t-merkit-n-metadatalla-alkuper-ist-ei-).
 */
import type { Storage } from '../../storage/interface.js';
import { updateRecord, UNCHANGED } from '../record-cas.js';
import type { RiskMarks } from './risk-types.js';

/** Rows of the bin read per page. */
const BIN_PAGE = 100;

/** A person's record of the marks of their messages, posts and agent messages. */
export const personRiskKey = 'contentclass.risk';
/** A workspace's record of the marks of its documents, comments and rows, held by the node's identity. */
export function workspaceRiskKey(org: string, ws: string): string { return `organism.${org}.w.${ws}.meta.contentrisk`; }

interface Items { v: 1; items: Record<string, unknown> }
const parse = (v: unknown): Items => ({ v: 1, items: { ...((v as Items | null)?.items ?? {}) } });

async function drop(storage: Storage, owner: string, key: string, id: string): Promise<void> {
  if (!(await storage.getMemory(owner, key))) return;
  await updateRecord(storage, owner, key, parse, (cur) => {
    if (!(id in cur.items)) return UNCHANGED;
    delete cur.items[id];
    return cur;
  }, { tag: 'contentrisk', visibility: 'private' });
}

/** Remove one entry from a person's record (`dm:<id>`, `board:<board>:<id>`, `agent-message:<agent>:<id>`). */
export async function dropPersonRiskEntry(storage: Storage, ownerGhii: string, id: string): Promise<void> {
  await drop(storage, ownerGhii, personRiskKey, id);
}

/**
 * Remove every entry of a person's record whose id starts with `prefix` (`board:<board>:` when a board
 * goes, `agent-message:<agent>:` when an agent does); with `before`, only the entries made until then.
 */
export async function dropPersonRiskPrefix(storage: Storage, ownerGhii: string, prefix: string, before?: string): Promise<void> {
  if (!(await storage.getMemory(ownerGhii, personRiskKey))) return;
  await updateRecord(storage, ownerGhii, personRiskKey, parse, (cur) => {
    const later = (id: string): boolean => before !== undefined && String((cur.items[id] as { at?: unknown } | null)?.at ?? '') > before;
    const gone = Object.keys(cur.items).filter((id) => id.startsWith(prefix) && !later(id));
    for (const id of gone) delete cur.items[id];
    return gone.length ? cur : UNCHANGED;
  }, { tag: 'contentrisk', visibility: 'private' });
}

/** Remove one entry from a workspace's record (`memory:<key>`, `comment:<key>`, `row:<namespace>:<id>`). */
export async function dropWorkspaceRiskEntry(storage: Storage, nodeId: string, org: string, ws: string, id: string): Promise<void> {
  await drop(storage, `system@${nodeId}`, workspaceRiskKey(org, ws), id);
}

/**
 * What is kept of an entry while its record is in the deleted-memory bin: the entry with `binned`
 * (risk-entry.ts), or null when it says nothing a restore must bring back.
 */
export function binnedRisk(entry: unknown): RiskMarks | null {
  const m = entry as RiskMarks | null | undefined;
  if (!m || typeof m !== 'object' || m.v !== 1 || !Array.isArray(m.marks)) return null;
  return m.marks.length || m.hold || m.accepted || m.copies?.length ? { ...m, binned: true } : null;
}

/** Whether a record of this key is in the deleted-memory bin, under `owner` or, without it, under anyone. */
export async function isInMemoryBin(storage: Storage, key: string, owner?: string): Promise<boolean> {
  // The prefix read also answers longer keys, newest first, so every page is read until the key is found.
  for (let offset = 0; ; offset += BIN_PAGE) {
    const { items } = await storage.listAllDeletedMemory({ prefix: key, limit: BIN_PAGE, offset, ...(owner ? { ownerPrefix: owner } : {}) });
    if (items.some((r) => r.key === key && (!owner || r.ownerGaii === owner))) return true;
    if (items.length < BIN_PAGE) return false;
  }
}

/**
 * The entries of records of a workspace that went into the deleted-memory bin (`memory:<key>`,
 * `comment:<key>`): a hold, an acceptance and a release go with the record, so a restore brings them back,
 * and an entry with none of them goes. The entry goes for good with the record (risk-bin.ts).
 */
export async function binWorkspaceRiskEntries(storage: Storage, nodeId: string, org: string, ws: string, ids: readonly string[]): Promise<void> {
  const owner = `system@${nodeId}`;
  const key = workspaceRiskKey(org, ws);
  if (!(await storage.getMemory(owner, key))) return;
  await updateRecord(storage, owner, key, parse, (cur) => {
    let changed = false;
    for (const id of ids) {
      if (!(id in cur.items) || (cur.items[id] as RiskMarks | null)?.binned) continue;
      const kept = binnedRisk(cur.items[id]);
      if (kept) cur.items[id] = kept; else delete cur.items[id];
      changed = true;
    }
    return changed ? cur : UNCHANGED;
  }, { tag: 'contentrisk', visibility: 'private' });
}

/**
 * The same for workspace document copies whose rows went (`memory:<key>` for a consumed or deleted
 * `.draft`, a deleted bare key or `.latest`), one write per workspace record. A key outside a workspace
 * is passed over. The caller names only keys it removed.
 */
export async function binDocumentCopyRiskEntries(storage: Storage, nodeId: string, keys: readonly string[]): Promise<void> {
  const byWs = new Map<string, { org: string; ws: string; ids: string[] }>();
  for (const key of keys) {
    const m = /^organism\.([^.]+)\.w\.([^.]+)\./.exec(key);
    if (!m) continue;
    const k = `${m[1]}\0${m[2]}`;
    const entry = byWs.get(k) ?? { org: m[1], ws: m[2], ids: [] };
    entry.ids.push(`memory:${key}`);
    byWs.set(k, entry);
  }
  for (const { org, ws, ids } of byWs.values()) await binWorkspaceRiskEntries(storage, nodeId, org, ws, ids);
}

/**
 * After rows of one space were removed in bulk (a retention sweep, a cutoff): remove the entries of
 * the space's rows that `existing` no longer finds. One lookup for every marked row of the space.
 */
export async function pruneRowRiskEntries(
  storage: Storage, nodeId: string, org: string, ws: string, namespace: string,
  existing: (rowIds: string[]) => Promise<Set<string>>,
): Promise<void> {
  const owner = `system@${nodeId}`;
  const key = workspaceRiskKey(org, ws);
  const rec = await storage.getMemory(owner, key);
  if (!rec) return;
  const prefix = `row:${namespace}:`;
  const ids = Object.keys(parse(rec.value).items).filter((id) => id.startsWith(prefix)).map((id) => id.slice(prefix.length));
  if (!ids.length) return;
  const still = await existing(ids);
  const gone = ids.filter((id) => !still.has(id));
  if (!gone.length) return;
  await updateRecord(storage, owner, key, parse, (cur) => {
    let changed = false;
    for (const id of gone) if (`${prefix}${id}` in cur.items) { delete cur.items[`${prefix}${id}`]; changed = true; }
    return changed ? cur : UNCHANGED;
  }, { tag: 'contentrisk', visibility: 'private' });
}
