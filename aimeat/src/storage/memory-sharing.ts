/**
 * @file memory-sharing.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The one decision about which sharing group a memory record belongs to after a write.
 *   Both storage providers call it, so the rule cannot drift between them.
 * @structure
 *   - resolveGroupId() — the group a record is bound to after this write, given the incoming
 *     record and the row it replaces (null when the record is not group-visible)
 *   - resolveWorkspaceRef() — the workspaces a record is shared with after this write
 *   - leavesOutWorkspaces() — does a write leave that question to the row it lands on
 *   - isNamedGroup() — does a value from a request name a group at all
 *   - memoryGroupRefusal() — the refusal for a write that would leave a new group record with no group
 *   - unknownGroupRefusal() — the refusal for a group id that names no group, for records and files
 *   - memoryWorkspaceRefusal() — the refusal for a write that would leave a new workspace record with no workspace
 *   - workspaceWithoutLevelRefusal() — the refusal for a write that names a workspace and another level
 * @usage
 *   import { resolveGroupId } from '../../../memory-sharing.js';
 *   const groupId = resolveGroupId(record, existing);
 * @version-history
 *   v1.4.0 -- 2027-01-02 -- memoryWorkspaceRefusal: a record at `workspace` names its workspace, as a record
 *     at `group` names its group (Core DATA-06). resolveWorkspaceRef: a write that leaves the field out
 *     keeps the workspaces the record has as it is written, so one the owner took away in between stays
 *     away; a write that gives the field empty clears them.
 *   v1.3.0 -- 2026-12-26 -- unknownGroupRefusal asks whether the writer may know the group: a group of
 *     others is refused as one that does not exist, and nothing is stored with its id.
 *   v1.2.0 -- 2026-11-05 -- unknownGroupRefusal: a group id naming no group is refused, on memory and files.
 *   v1.1.0 -- 2026-11-05 -- isNamedGroup and memoryGroupRefusal: every route that writes a memory record
 *     asks the same question resolveGroupId answers, before anything is stored.
 *   v1.0.0 -- 2026-08-11 -- Extracted so the two providers share one rule. Before this neither of
 *     them wrote the column on an UPDATE and SQLite never wrote it at all, so a record could not be
 *     shared after creation and moving one between groups left the old audience reading it.
 */
import type { MemoryRecord, SharingGroupRecord } from './interface.js';

/**
 * Which group this record is bound to once the write lands.
 *
 * Three rules, in order:
 *
 * 1. **Not group-visible → no group.** Changing a record to `private` (or any other tier) drops the
 *    binding rather than leaving it behind. A stale id is not merely untidy: the tier is what the
 *    read path checks, so a record turned private and later turned back to `group` without naming
 *    one would silently restore an audience the owner thought they had dismissed.
 * 2. **A named group wins.** This is what makes both sharing after creation and moving between
 *    groups work at all.
 * 3. **Otherwise inherit.** A writer that says `group` without naming one keeps the group the
 *    record already had. The same reasoning as `trackable` a few lines away in each provider: the
 *    binding is a property of the KEY, and a generic rewrite of the value must not silently
 *    unshare it. An agent appending today's output to a key it shares with a subscriber does not
 *    resend the group id, and before this rule that write would have ended the subscription.
 */
export function resolveGroupId(record: MemoryRecord, existing?: MemoryRecord | { groupId?: string | null } | null): string | null {
  if (record.visibility !== 'group') return null;
  return record.groupId ?? existing?.groupId ?? null;
}

/**
 * Whether a write at `workspace` leaves the workspaces to the row it lands on: the record has no
 * `workspaceRef` field at all. A field that is there and empty says "none", as `allowedOrigins` does.
 */
export function leavesOutWorkspaces(record: Pick<MemoryRecord, 'visibility' | 'workspaceRef'>): boolean {
  return record.visibility === 'workspace' && !Object.hasOwn(record, 'workspaceRef');
}

/**
 * The workspaces a record is shared with after this write: the ones the record names, and for a write that
 * leaves the field out (leavesOutWorkspaces) those of a row that is at `workspace` as it is written.
 * A row at another level passes none on, so closing a record ends the share.
 */
export function resolveWorkspaceRef(
  record: Pick<MemoryRecord, 'visibility' | 'workspaceRef'>, existing?: { visibility?: string; workspaceRef?: string | null } | null,
): string | null {
  if (!leavesOutWorkspaces(record)) return record.workspaceRef ?? null;
  return existing?.visibility === 'workspace' ? existing.workspaceRef ?? null : null;
}

/** A value from a request names a group only as a non-blank string. */
export function isNamedGroup(groupId: unknown): groupId is string {
  return typeof groupId === 'string' && groupId.trim() !== '';
}

/**
 * The refusal for a write that binds a record or a file to a group id naming no group, or null. Such a
 * binding opens to nobody but its owner (consent.ts answers group_not_found). A group that `knows` says
 * the writer may not know (services/sharing-groups/reach.ts groupKnownTo) is refused in the same words:
 * its members would read what a stranger stored, and the answer would say that the id is real. `stored` is the id the
 * record already has: a rewrite that repeats it asks nothing, so a record whose group was deleted later
 * stays editable. Used by both the memory and the file write, so a blank id or another type asks nothing
 * here: memoryGroupRefusal and groupBindingRefusal decide those.
 */
export async function unknownGroupRefusal(
  groups: { getSharingGroup(id: string): Promise<SharingGroupRecord | null> }, visibility: unknown, groupId: unknown,
  knows: (group: SharingGroupRecord) => boolean, stored?: string | null,
): Promise<{ status: 400; code: 'INVALID_INPUT'; message: string } | null> {
  if (visibility !== 'group' || !isNamedGroup(groupId) || groupId === stored) return null;
  const group = await groups.getSharingGroup(groupId);
  if (group && knows(group)) return null;
  return {
    status: 400, code: 'INVALID_INPUT',
    message: `group_id "${groupId}" names no sharing group on this node, so nobody could read what you store with it. `
      + 'aimeat_group_list or GET /v1/groups lists yours, and aimeat_group_create or POST /v1/groups makes one.',
  };
}

/**
 * The refusal for a write that would leave a record at `workspace` with no workspace, or null. Such a record
 * opens to nobody but its owner (access-guard.ts answers workspace_unbound). `bound` is the address the
 * record will have after the write. A row that is already `workspace` passes, as in memoryGroupRefusal: the
 * rewrite takes no reader away. Whether the writer reads the workspace is not asked here: that share is
 * stored and answered with a warning (services/place/workspace-share-warning.ts).
 */
export function memoryWorkspaceRefusal(
  visibility: unknown, bound: unknown, existing?: { visibility?: unknown } | null,
): { status: 400; code: 'INVALID_INPUT'; message: string } | null {
  if (visibility !== 'workspace' || (typeof bound === 'string' && bound.trim() !== '') || existing?.visibility === 'workspace') return null;
  return {
    status: 400, code: 'INVALID_INPUT',
    message: 'visibility "workspace" requires workspace_refs, one or more "<organism id>/<workspace id>" whose members will read the record '
      + '(aimeat_workspace_list lists yours). Without a workspace the record opens to nobody but its owner. '
      + 'Send it with POST /v1/memory, PUT /v1/memory/{key}, POST /v1/memory/bulk or the value of aimeat_memory_write; a write that takes no '
      + 'workspace_refs keeps the workspaces the record already has. To keep the record to yourself, send "private".',
  };
}

/**
 * The refusal for a write that names a workspace for a record at another level, or null. The record would be
 * stored at that level and nobody in the workspace would read it, with no word of it in the answer.
 */
export function workspaceWithoutLevelRefusal(visibility: unknown, named: string): { status: 400; code: 'INVALID_INPUT'; message: string } | null {
  if (visibility === 'workspace' || !named) return null;
  return {
    status: 400, code: 'INVALID_INPUT',
    message: 'workspace_refs shares a record at visibility "workspace" only, and this write does not store it at that level. '
      + 'Send visibility "workspace" to share it with that workspace, or leave workspace_refs out. Nothing was written.',
  };
}

/**
 * The refusal for a write that would leave a record at `group` with no group, or null. Such a record
 * opens to nobody but its owner (consent.ts answers missing_group_id), and the writer learned nothing.
 * Asked with the same inputs resolveGroupId reads, so a rewrite of a record that has a group passes.
 *
 * A row that is already `group` with no group, which an older node stored, passes too: the rewrite
 * takes no reader away, and a refusal would stop a running writer. services/memory/write.ts warns it.
 */
export function memoryGroupRefusal(
  visibility: unknown, groupId: unknown, existing?: { visibility?: unknown; groupId?: string | null } | null,
): { status: 400; code: 'INVALID_INPUT'; message: string } | null {
  if (visibility !== 'group' || isNamedGroup(groupId) || existing?.groupId || existing?.visibility === 'group') return null;
  return {
    status: 400, code: 'INVALID_INPUT',
    message: 'visibility "group" requires group_id, the id of a sharing group whose members will read the record '
      + '(aimeat_group_list or GET /v1/groups lists yours). Without a group the record opens to nobody. '
      + 'Send it with POST /v1/memory, PUT /v1/memory/{key} or aimeat_memory_write; a write that takes no group_id '
      + 'keeps the group the record already has. To keep the record to yourself, send "private".',
  };
}
