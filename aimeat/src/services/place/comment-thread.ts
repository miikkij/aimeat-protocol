/**
 * @file src/services/place/comment-thread.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Where a workspace object's comments lie, and how one leaves: the key prefix of a thread, the
 *   removal of one comment row, and the removal of a purged document's whole thread. What people do with
 *   comments (who may, write, list, delete) is ./comments.ts, which uses this file.
 *
 *   Apart from ./comments.ts because the recycle bin removes a thread too (services/workspace/operations/document-purge.ts,
 *   which the memory quota's write path imports), and ./comments.ts imports the content risk intake, which
 *   leads back to that write path. This file imports only the risk entries' keys.
 * @structure
 *   - commentPrefix(id, ws, space, instanceId) -- the key prefix of one object's thread
 *   - removeCommentRow(...) -- one comment row into the bin, with its risk marks
 *   - removeDocumentThread(...) -- the bin sweep removes a purged document's whole thread
 * @usage const removed = await removeDocumentThread(storage, config, organismId, ws, ['notes'], 'doc-1');
 * @version-history
 *   v1.0.0 -- 2026-12-25 -- Moved unchanged from services/organism/operations/comments.ts (its v1.6.0).
 */
import type { Storage } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { binWorkspaceRiskEntries } from '../content/risk-keys.js';

export const commentPrefix = (id: string, ws: string, space: string, instanceId: string): string =>
  `organism.${id}.w.${ws}.meta.comments.${space}~${instanceId}.`;

/**
 * The removal of one comment row, once a caller decided it goes: soft-deleted into the bin
 * (deleteMemory), as a comment always was, and its risk marks with it (content/risk-keys.ts).
 */
export async function removeCommentRow(storage: Storage, config: AimeatConfig, organismId: string, ws: string, ownerGaii: string, key: string): Promise<void> {
  await storage.deleteMemory(ownerGaii, key);
  await binWorkspaceRiskEntries(storage, config.nodeId, organismId, ws, [`comment:${key}`]);
}

/**
 * Remove the whole thread of a document that is gone for good, every comment of every author, the
 * way deleteComment removes one. `spaces` names each spelling a comment's `space` may carry for the
 * document's space (its name and its namespace). The node's own housekeeping, with no caller to ask:
 * the bin sweep calls it once no copy of the document is left live or in the bin
 * (services/workspace/operations/document-purge.ts). Answers how many comments went.
 */
export async function removeDocumentThread(
  storage: Storage, config: AimeatConfig, organismId: string, ws: string, spaces: readonly string[], instanceId: string,
): Promise<number> {
  let removed = 0;
  for (const space of new Set(spaces)) {
    const prefix = commentPrefix(organismId, ws, space, instanceId);
    for (const r of (await storage.listAllMemory({ prefix, limit: 5000 })).items) {
      if (!r.key.startsWith(prefix) || r.key.slice(prefix.length).includes('.')) continue;
      await removeCommentRow(storage, config, organismId, ws, r.ownerGaii, r.key);
      removed++;
    }
  }
  return removed;
}
