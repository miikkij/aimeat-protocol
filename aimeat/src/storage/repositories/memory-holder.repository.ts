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
 * @structure MemoryHolderRepository
 * @usage implemented by both storage providers (methods/memory-holder.ts); called through Storage.
 * @version-history
 *   v1.0.0 — 2026-12-05 — Initial (a workspace and its content stay when the writer's account is
 *     erased or the writer leaves).
 */

export interface MemoryHolderRepository {
  /**
   * Give the rows `fromOwner` holds at `keys` to `toOwner`, each with its archived earlier versions.
   * A row in the bin is left, and so is a key `toOwner` holds already (the caller decides which copy
   * counts before it asks). Returns the keys that moved.
   */
  reassignMemoryOwner(fromOwner: string, toOwner: string, keys: string[]): Promise<string[]>;
}
