/**
 * @file src/storage/repositories/memory-holder.repository.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Backend-agnostic contract for giving memory rows to another holder. A memory row is
 *   keyed by (ownerGaii, key), and every delete of an account's data deletes by ownerGaii, so a row
 *   that must outlive its writer has to change holder before that delete runs. The one caller is
 *   services/workspace/place-held.ts: what a member wrote into an organism's workspace becomes the
 *   organism's own (`organism:<id>`, services/organism/own-namespace.ts) when the member's account is
 *   erased or the member leaves.
 *
 *   WHY NOT A WRITE AND A DELETE. A copy written under the new holder starts a new row: the archived
 *   earlier versions of a trackable key, the archive marks and the attached provenance id stay with
 *   the old row and go with the account. One UPDATE of the holder keeps the row as it is.
 *
 *   A ROW IN THE BIN STAYS. Its writer deleted it; the bin is theirs and goes with the account.
 * @structure MemoryHolderRepository · TaggedKeysPage
 * @usage implemented by both storage providers (methods/memory-holder.ts); called through Storage.
 * @version-history
 *   v1.2.0 — 2026-12-06 — listOrganismHeldKeysTagged reads one page (limit, after): a departing writer's
 *     rows across every organism can be many.
 *   v1.1.0 — 2026-12-06 — listOrganismHeldKeysTagged: the organism-held rows carrying a writer tag, in
 *     one statement (the erasure scanned every organism row's metadata).
 *   v1.0.0 — 2026-12-05 — Initial (a workspace and its content stay when the writer's account is
 *     erased or the writer leaves).
 */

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
   * at `toKey` already. The caller is services/workspace/place-files.ts: a file a workspace record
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
}
