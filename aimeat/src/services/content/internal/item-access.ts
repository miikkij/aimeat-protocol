/**
 * @file src/services/content/internal/item-access.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description May this caller see what the node knows of an item now. What is kept about a file or a
 *   memory record (facts, kept text, classes, fingerprint, risk phrases, a proposal's reason, a scan's
 *   current key) is made from the item's own words, so it is shown under the rule of the item itself,
 *   asked at the moment of the read and never at the moment the facts were made.
 *
 *   THE RULE, in this order, for a stored file or a memory record:
 *     1. the word that reads the kind (storage:read for a file, memory:read for a memory record);
 *     2. the place: the caller's own item; for the account holder also an item of one of their agents;
 *        for an agent its owner's memory record, under the owner-scope read rule
 *        (owner-scope/scope-read.ts: memory:read-as-owner, or a record kept at owner, members or public);
 *     3. the item is still stored;
 *     4. the classification reader shows it (classification/reader.ts), asked with `whole`, because
 *        what is kept is served as it is.
 *   A caller that fails 2, 3 or 4 gets the answer an item that does not exist gets.
 *
 *   The marked items a person decides (messages, posts, rows, comments) have reads of their own; they
 *   are asked in marked-item-access.ts, which asks this file for the files and memory records.
 * @structure readWord · ownsPlace · readsRecord · itemsSeen · seesItem · keptBackWhole · seesWholeAccount
 * @usage if (!(await seesItem(deps, caller, { kind: 'file', owner, key }))) refuse('NOT_FOUND', 404, …);
 * @version-history
 *   v1.1.0 — 2026-12-29 — keptBackWhole: point 4 alone, for an inspection's answer (service.ts).
 *   v1.0.1 — 2026-12-24 — Items seen as the owner are noted for the person's feed line (security review, item 49.5).
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 41, F-833d3bb048, F-311bc316f7, F-c559e30b7b,
 *     F-d52d69b5cf): factsFor, textFor, listFactsFor, correctFor, the proposals and the scan state ask it.
 */
import type { Storage } from '../../../storage/interface.js';
import type { AimeatConfig } from '../../../config.js';
import type { CallerContext } from '../../caller-context.js';
import { ownerGhiiOf } from '../../../utils/gaii.js';
import { readsAsOwner, visibleToSameOwnerReader, READ_AS_OWNER_SCOPE } from '../../owner-scope/scope-read.js';
import { noteServiceRead } from '../../operator-services/read-log.js';
import { readerFor } from '../../classification/reader.js';
import { fileTarget, memoryTarget } from '../../classification/labels.js';
import type { ContentSource } from '../../content-record/types.js';

type Deps = { storage: Storage; config: AimeatConfig };

/** The word that reads the item itself. */
export function readWord(source: Pick<ContentSource, 'kind'>): 'storage:read' | 'memory:read' {
  return source.kind === 'file' ? 'storage:read' : 'memory:read';
}

/** The place alone: the caller's own item, or for the account holder an item of one of their own agents. */
export function ownsPlace(caller: CallerContext, source: Pick<ContentSource, 'owner'>): boolean {
  return source.owner === caller.principal || (caller.inPerson && ownerGhiiOf(source.owner) === caller.ownerGhii);
}

/** The owner-scope read rule for one memory record of the caller's own account. */
export function readsRecord(caller: CallerContext, rec: { ownerGaii: string; visibility: string }): boolean {
  return ownsPlace(caller, { owner: rec.ownerGaii }) || readsAsOwner(caller) || visibleToSameOwnerReader(rec, caller.principal);
}

/** Past this many files of one question, the accounts' file lists are read instead of one record per file. */
const FILES_ONE_BY_ONE = 50;

interface Stored { workspaceRef?: string | null }

async function filesOf(storage: Storage, sources: readonly ContentSource[]): Promise<Map<string, Stored>> {
  const out = new Map<string, Stored>();
  const at = (owner: string, key: string) => `${owner}\u0000${key}`;
  if (sources.length > FILES_ONE_BY_ONE) {
    const byOwner = await storage.listStorageFilesForOwners([...new Set(sources.map((s) => s.owner))]);
    for (const [owner, files] of Object.entries(byOwner)) for (const f of files) out.set(at(owner, f.key), f);
    return out;
  }
  await Promise.all(sources.map(async (s) => {
    const meta = await storage.getStorageFileMeta(s.owner, s.key);
    if (meta) out.set(at(s.owner, s.key), meta);
  }));
  return out;
}

async function recordsOf(storage: Storage, sources: readonly ContentSource[]): Promise<Map<string, { ownerGaii: string; visibility: string }>> {
  const out = new Map<string, { ownerGaii: string; visibility: string }>();
  const byOwner = new Map<string, string[]>();
  for (const s of sources) byOwner.set(s.owner, [...(byOwner.get(s.owner) ?? []), s.key]);
  await Promise.all([...byOwner].map(async ([owner, keys]) => {
    for (const r of await storage.getMemoryByKeys(owner, [...new Set(keys)])) out.set(`${owner}\u0000${r.key}`, { ownerGaii: r.ownerGaii, visibility: r.visibility });
  }));
  return out;
}

/** For each item, in order: may this caller see what is known about it now. */
export async function itemsSeen(deps: Deps, caller: CallerContext, sources: readonly ContentSource[]): Promise<boolean[]> {
  const asked = sources.map((s, i) => ({ s, i })).filter(({ s }) => caller.has(readWord(s)));
  const [files, records] = await Promise.all([
    filesOf(deps.storage, asked.filter(({ s }) => s.kind === 'file' && ownsPlace(caller, s)).map(({ s }) => s)),
    recordsOf(deps.storage, asked.filter(({ s }) => s.kind === 'memory' && ownerGhiiOf(s.owner) === caller.ownerGhii).map(({ s }) => s)),
  ]);
  const stored = asked.flatMap(({ s, i }) => {
    const at = `${s.owner}\u0000${s.key}`;
    if (s.kind === 'file') {
      const f = files.get(at);
      return f ? [{ i, target: fileTarget(s.owner, s.key, f.workspaceRef) }] : [];
    }
    const r = records.get(at);
    return r && readsRecord(caller, r) ? [{ i, target: memoryTarget(s.owner, s.key) }] : [];
  });
  const out = sources.map(() => false);
  if (!stored.length) return out;
  for (const x of await readerFor(deps, caller.auth).show(stored, (y) => y.target, { whole: true })) out[x.i] = true;
  // The person's records seen as the owner: an operator service's agent writes their feed line.
  if (caller.kind === 'agent' && caller.has(READ_AS_OWNER_SCOPE)) {
    noteServiceRead(caller.principal, sources.filter((s, i) => out[i] && s.kind === 'memory').map((s) => ({ key: s.key, ownerGaii: s.owner })));
  }
  return out;
}

/** May this caller see what is known about this one item now. */
export async function seesItem(deps: Deps, caller: CallerContext, source: ContentSource): Promise<boolean> {
  return (await itemsSeen(deps, caller, [source]))[0];
}

/**
 * Whether the classification reader keeps this item from the caller when it is served as it is: point 4 of
 * the rule alone. For a caller whose right to the item was decided before (sourceFor, or the workspace read
 * gate of a workspace document, whose readers do not go through the owner-scope rule).
 */
export async function keptBackWhole(deps: Deps, caller: CallerContext, source: ContentSource): Promise<boolean> {
  const target = source.kind === 'file'
    ? fileTarget(source.owner, source.key, (await filesOf(deps.storage, [source])).get(`${source.owner}\u0000${source.key}`)?.workspaceRef)
    : memoryTarget(source.owner, source.key);
  return (await readerFor(deps, caller.auth).show([target], (t) => t, { whole: true })).length === 0;
}

/**
 * Whether an answer about the whole account (the scan's current key, a proposal's source and reason)
 * may name items: the account holder, or a caller that reads files and memory as the owner. Everyone
 * else gets the counts.
 */
export function seesWholeAccount(caller: CallerContext): boolean {
  return caller.inPerson || (caller.has('storage:read') && caller.has('memory:read') && readsAsOwner(caller));
}
