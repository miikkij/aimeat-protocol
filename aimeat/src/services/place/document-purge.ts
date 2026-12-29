/**
 * @file src/services/place/document-purge.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a workspace document leaves when the bin sweep ends it for good: its comment thread.
 *
 *   A delete of a document puts its copies into the bin for the grace window, and its comments stay
 *   live, so a restore brings the document back with its thread. Once the sweep purges the copies
 *   and no copy of the document is left (no `.latest`, `.draft` or bare copy, under anyone, live or
 *   in the bin), nothing could bring it back, and the thread was left for good under
 *   `meta.comments.<space>~<id>.`. The sweep (services/memory-bin/sweep.ts) reads the binned
 *   copies it is about to purge (binnedDocumentsBefore), purges, and then hands the documents to
 *   dropThreadsOfPurgedDocuments, which removes each thread through the comments' own removal step
 *   (services/place/comment-thread.ts removeDocumentThread).
 *
 *   Other ends of a document are not here: a workspace or organism delete removes every key under its
 *   prefix, comments included (operations/delete-op.ts of workspace and organism, organism/lifecycle.ts deleteOrganismRecords),
 *   and an account erasure keeps the person's documents and comments in the organism
 *   (services/workspace/place-held.ts).
 * @structure PurgedDocument · binnedDocumentsBefore · anyCopyLeft · dropThreadsOfPurgedDocuments
 * @usage const docs = await binnedDocumentsBefore(storage, cutoff); await storage.purgeDeletedMemory(cutoff);
 *   await dropThreadsOfPurgedDocuments(storage, config, docs);
 * @version-history
 *   2026-12-29 — anyCopyLeft is exported: the follows of a purged document end by the same question.
 *   2026-12-25 — removeDocumentThread is imported from place/comment-thread.ts, where it moved; no change in behaviour.
 *   v1.0.2 — 2026-12-25 — A restore or a delete between two pages of the bin hides no copy: a document with
 *     a restorable draft lost its comments (security review portion 59, F-bc9dc1a667).
 *   v1.0.1 — 2026-12-16 — Two removals of a live document's thread closed (change-prover): a purged key
 *     with a dotted tail no longer names the id before it, and the bin is read past its first 100 rows
 *     under the document's prefix before a copy there is taken as gone.
 *   v1.0.0 — 2026-12-16 — Initial (wish-content-risk-settings-of-bare-and-draft-document-keys-the-ar).
 */
import type { Storage } from '../../storage/interface.js';
import { deletedMemoryPages } from '../../storage/memory-pages.js';
import type { AimeatConfig } from '../../config.js';
import { workspaceDocCopyOfKey } from './shared-profile-key.js';
import { removeDocumentThread } from './comment-thread.js';
import { readWorkspaceManifest } from './meta-read.js';
import { instanceFromKey } from './record-key.js';

/** One document with a copy the sweep is about to purge: its workspace, its base key and one copy's key. */
export interface PurgedDocument { organismId: string; ws: string; base: string; key: string }

/** Rows of the bin read per page. */
const PAGE = 500;

/**
 * The workspace documents with a copy in the bin deleted before `cutoffIso`, one entry per document.
 * Read BEFORE the purge, which answers only a count.
 */
export async function binnedDocumentsBefore(storage: Storage, cutoffIso: string): Promise<PurgedDocument[]> {
  const out = new Map<string, PurgedDocument>();
  for await (const items of deletedMemoryPages(storage, { prefix: 'organism.', deletedUpTo: cutoffIso }, PAGE)) {
    for (const r of items) {
      if (!r.deletedAt || r.deletedAt >= cutoffIso) continue;
      const at = workspaceDocCopyOfKey(r.key);
      if (!at) continue;
      const base = `organism.${at.organismId}.w.${at.ws}.${at.rest}`;
      if (!out.has(base)) out.set(base, { organismId: at.organismId, ws: at.ws, base, key: r.key });
    }
  }
  return [...out.values()];
}

/** Whether any current copy of the document is left, live or in the bin, under anyone. */
export async function anyCopyLeft(storage: Storage, base: string): Promise<boolean> {
  const copies = [base, `${base}.latest`, `${base}.draft`];
  if ((await storage.getMemoryByKeysAnyOwner(copies)).length) return true;
  // A draft a publish consumed is in the bin too, and counts: it can still be restored. Every page is
  // read: the bin under the prefix also holds the document's history rows and a sibling id's rows
  // (`doc-1` is a prefix of `doc-10`), newest first, so one page could hide a restorable copy.
  for await (const items of deletedMemoryPages(storage, { prefix: base }, PAGE)) {
    if (items.some((r) => copies.includes(r.key))) return true;
  }
  return false;
}

/**
 * After the purge: remove the comment thread of each document no copy of which is left. A document
 * whose workspace is gone has no thread left either (its delete removed the prefix). Answers how many
 * comments went; the sweep catches what it throws.
 */
export async function dropThreadsOfPurgedDocuments(storage: Storage, config: AimeatConfig, docs: readonly PurgedDocument[]): Promise<number> {
  let removed = 0;
  for (const d of docs) {
    if (await anyCopyLeft(storage, d.base)) continue;
    const manifest = await readWorkspaceManifest(storage, d.organismId, d.ws, config.nodeId);
    const types = (manifest?.objectTypes ?? []) as Array<{ name?: unknown; namespace?: unknown }>;
    const namespaces = types.flatMap((t) => (typeof t.namespace === 'string' && t.namespace ? [t.namespace] : []));
    const inst = instanceFromKey(`organism.${d.organismId}.w.${d.ws}`, namespaces, d.key);
    if (!inst) continue;
    // Only the document the copy check was made for: a purged key with a dotted tail under an id
    // (`notes.a.b`) reads as id `a`, whose own copies were never checked.
    if (`organism.${d.organismId}.w.${d.ws}.${inst.namespace}.${inst.instance}` !== d.base) continue;
    // A comment names its space by the space's name or by its namespace, as its writer gave it.
    const spaces = [inst.namespace, ...types.filter((t) => t.namespace === inst.namespace && typeof t.name === 'string').map((t) => t.name as string)];
    removed += await removeDocumentThread(storage, config, d.organismId, d.ws, spaces, inst.instance);
  }
  return removed;
}
