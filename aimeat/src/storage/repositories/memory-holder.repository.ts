/**
 * @file src/storage/repositories/memory-holder.repository.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Backend-agnostic contract for giving memory rows to another holder. A memory row is
 *   keyed by (ownerGaii, key), and every delete of an account's data deletes by ownerGaii, so a row
 *   that must outlive its writer has to change holder before that delete runs. The one caller is
 *   services/workspace/place-held.ts: what a member wrote into an organism's workspace becomes the
 *   organism's own (`organism:<id>`, services/place/own-namespace.ts) when the member's account is
 *   erased or the member leaves.
 *
 *   WHY NOT A WRITE AND A DELETE. A copy written under the new holder starts a new row: the archived
 *   earlier versions of a trackable key, the archive marks and the attached provenance id stay with
 *   the old row and go with the account. One UPDATE of the holder keeps the row as it is.
 *
 *   A ROW IN THE BIN STAYS. Its writer deleted it; the bin is theirs and goes with the account.
 * @structure MemoryHolderRepository · TaggedKeysPage · BinnedMemoryRow
 * @usage implemented by both storage providers (methods/memory-holder.ts); called through Storage.
 * @version-history
 *   2026-12-29 — listBinnedMemoryForOwners: the bins of a person and their agents in one read; and
 *     getBinnedMemory: one record in the bin with its value.
 *   2026-12-29 — sumBinnedMemory: the count and bytes of the bin under a prefix, without reading its rows
 *     (security review portion 92).
 *   2026-12-28 — A row of listBinnedMemory names who deleted it (security review portion 86).
 *   v1.4.0 — 2026-12-27 — rewriteBinnedMemory: an erased account's name leaves a record in the bin, and the
 *     record stays there (security review portion 80).
 *   v1.3.0 — 2026-12-22 — listBinnedMemory and purgeBinnedMemory: the oldest of one holder's bin,
 *     read past the first page with `skip` (services/quota/bin-room.ts).
 *   v1.2.0 — 2026-12-06 — listOrganismHeldKeysTagged reads one page (limit, after): a departing writer's
 *     rows across every organism can be many.
 *   v1.1.0 — 2026-12-06 — listOrganismHeldKeysTagged: the organism-held rows carrying a writer tag, in
 *     one statement (the erasure scanned every organism row's metadata).
 *   v1.0.0 — 2026-12-05 — Initial (a workspace and its content stay when the writer's account is
 *     erased or the writer leaves).
 */

import type { MemoryRecord } from '../types/commerce.js';

/** One page of listOrganismHeldKeysTagged: at most `limit` rows, after the (holder, key) `after` names. */
export interface TaggedKeysPage {
  limit: number;
  after?: { ownerGaii: string; key: string };
}

export interface MemoryHolderRepository {
  /**
   * Give the rows `fromOwner` holds at `keys` to `toOwner`, each with its archived earlier versions.
   * A row in the bin is left, and so is a key `toOwner` holds already (the caller decides which copy
   * counts before it asks). Returns the keys that moved.
   */
  reassignMemoryOwner(fromOwner: string, toOwner: string, keys: string[]): Promise<string[]>;

  /**
   * Give one stored file to another holder, under `toKey`: the row changes holder and key, and
   * nothing else about it does (its bytes, wherever they are, its visibility, its workspace
   * binding, its provenance). False when `fromOwner` holds no such file or `toOwner` holds a file
   * at `toKey` already. The caller is services/workspace/operations/place-files.ts: a file a workspace record
   * references stays with the organism when its uploader's account is erased or the uploader leaves.
   */
  reassignStorageFile(fromOwner: string, key: string, toOwner: string, toKey: string): Promise<boolean>;

  /**
   * Replace the value, and the recorded actor, of one archived earlier version of a trackable key
   * (the history table). For the erasure only: the identity fields of an erased account inside a
   * value the organism keeps take the pseudonym there too. False when there is no such version.
   */
  setMemoryHistoryValue(ownerGaii: string, key: string, version: number, value: unknown, actor: string | null): Promise<boolean>;

  /**
   * Remove one archived version. A rewrite of a row in place (the same content with another writer
   * tag or address) goes through setMemory, which archives the value it replaced; that entry is not
   * an earlier version of the content and is taken out again.
   */
  deleteMemoryHistoryVersion(ownerGaii: string, key: string, version: number): Promise<boolean>;

  /**
   * The rows an organism holds itself (`organism:<id>`, outside the bin, archived ones included) that
   * carry any of `tags`, as (holder, key). The erasure asks it with the departing account's writer
   * tags (services/workspace/place-held.ts scrubPlaceWriter): one statement that the database answers
   * from the holder range and, on Postgres, a partial index on the organisms' tags, instead of a read
   * of every organism row's metadata in the erasure's transaction. One page of at most `limit` rows in
   * (holder, key) order, after the row `after` names; a page shorter than `limit` is the last.
   */
  listOrganismHeldKeysTagged(tags: string[], page: TaggedKeysPage): Promise<Array<{ ownerGaii: string; key: string }>>;

  /**
   * What lies in one holder's bin, the oldest delete first, without a value: at most `limit` rows, with
   * `prefix` only the keys under it, with `skip` the ones after that many. `byteSize` is what the row
   * counts in {@link MemoryRepository.getMemoryTotals}.
   */
  listBinnedMemory(ownerGaii: string, opts: { limit: number; prefix?: string; skip?: number }): Promise<BinnedMemoryRow[]>;

  /**
   * What lies in the bins of several holders, the newest delete first and by holder and key within one
   * moment, without a value. For the person's own view of what they and their agents deleted
   * (services/memory-bin/owner-bin.ts), in one statement whatever the number of agents.
   */
  listBinnedMemoryForOwners(ownerGaiis: string[], opts: { limit: number }): Promise<Array<BinnedMemoryRow & { ownerGaii: string }>>;

  /** One record that lies in the bin, with its value; null when the key is not in this holder's bin. */
  getBinnedMemory(ownerGaii: string, key: string): Promise<MemoryRecord | null>;

  /**
   * How many records of one holder lie in the bin under `prefix`, and their bytes, counted as
   * `listBinnedMemory` counts them.
   */
  sumBinnedMemory(ownerGaii: string, prefix: string): Promise<{ keys: number; bytes: number }>;

  /**
   * Remove these keys of one holder for good, each with its archived earlier versions. Only what is in the
   * bin goes: a key put back meanwhile stays. The caller is services/quota/bin-room.ts, which ends the
   * grace window of the oldest deletes when the bin is full. Returns how many went.
   */
  purgeBinnedMemory(ownerGaii: string, keys: string[]): Promise<number>;

  /**
   * Store the value and the tags of `record` in the row that is in the bin at `record.version`, as its next
   * version. The row stays in the bin, deleted when and by whom it was, and keeps every other field and its
   * time; a write through setMemory would bring it back. No earlier version is kept of what it replaces.
   * False when that row is not in the bin at that version: restored, purged or written meanwhile. For the
   * erasure only (services/workspace/row-rewrite.ts rewriteBinnedRow).
   */
  rewriteBinnedMemory(record: MemoryRecord): Promise<boolean>;
}

/** One record in the bin, without its value. `deletedBy` is the principal that deleted it, null when none was named. */
export interface BinnedMemoryRow { key: string; byteSize: number; createdAt: string; deletedAt: string; deletedBy: string | null }
