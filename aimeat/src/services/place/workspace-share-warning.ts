/**
 * @file src/services/place/workspace-share-warning.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The warning of a write that shares a record or a file with a workspace the writer's account
 *   cannot read. Sending material into a workspace from outside is a use, so nothing is refused: the write
 *   lands as asked and its answer names the workspace, because the same write is also what a mistyped
 *   address looks like. A workspace of others and one that does not exist are answered with the same words.
 *
 *   Asked by the shared memory write (services/memory/write.ts) and the shared file write and visibility
 *   change (services/stored-files/write.ts), and only for a share the write makes: a rewrite that keeps the
 *   one the item has says nothing again.
 * @structure WorkspaceShareWarning · workspaceShareWarning()
 * @usage const warning = await workspaceShareWarning(deps, targetGaii, { visibility, workspaceRef }, before);
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial (Jouni, 2026-12-30: a warning, never a refusal).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { canReadWorkspace } from '../access-guard.js';
import { localAccountOf, ownerGhiiOf } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';

export interface WorkspaceShareWarning {
  code: 'NOT_IN_WORKSPACE';
  message: string;
}

/** Who may read the item, as far as this question goes. */
interface Share { visibility: string; workspaceRef?: string | null }

/** How many workspaces of one share are looked up: each one is a few reads of the database. */
const LOOKED_UP = 20;

/**
 * The warning for an item stored in `holder`'s namespace, or null: every named workspace is one the account
 * reads, the item had this share already (`before`), or the holder is no account of this node. Never throws:
 * the item is stored by now.
 */
export async function workspaceShareWarning(
  deps: { storage: Storage; config: AimeatConfig }, holder: string, now: Share, before: Share | null | undefined,
): Promise<WorkspaceShareWarning | null> {
  const account = now.visibility === 'workspace' ? localAccountOf(holder) : null;
  if (!account || (before?.visibility === 'workspace' && before.workspaceRef === now.workspaceRef)) return null;
  const refs = [...new Set((now.workspaceRef ?? '').split(/\s+/).filter(Boolean))].slice(0, LOOKED_UP);
  try {
    const outside: string[] = [];
    for (const ref of refs) {
      const slash = ref.indexOf('/');
      const organism = slash > 0 ? await deps.storage.getOrganism(ref.slice(0, slash)) : null;
      if (!organism || !await canReadWorkspace(deps.storage, deps.config, organism, account, account, ownerGhiiOf(holder), ref.slice(slash + 1))) outside.push(ref);
    }
    if (!outside.length) return null;
    return {
      code: 'NOT_IN_WORKSPACE',
      message: `This is stored and shared with ${outside.join(', ')}, which your account cannot read: it is a workspace of others, or none has that address. `
        + 'Its members can read what you sent. If you meant another workspace, send its workspace_ref.',
    };
  } catch (err) {
    logger.warn('workspace share: the workspaces of a stored item were not looked up', { holder, error: String(err) });
    return null;
  }
}
