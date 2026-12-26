/**
 * @file src/services/organism-read/workspace-access-requests.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The access request records of one organism workspace, and who manages them. GET
 *   /v1/organisms/:id/workspace-access (both branches) and aimeat_workspace_access (action 'list') read
 *   them here (CLAUDE.md, Backend: one capability, one implementation). Who may see and decide the
 *   requests is mayManageAccessRequests, which the REST list, the REST decision and the MCP tool's
 *   list and decide ask; how a status reads (services/workspace/operations/access-decision.ts requestStatus)
 *   stays with each surface, and so does each surface's refusal sentence.
 * @structure listWorkspaceAccessRequests · mayManageAccessRequests
 * @usage const items = await listWorkspaceAccessRequests(storage, orgId, ws);
 *   if (!mayManageAccessRequests(role, createdBy, ownerName)) refuse();
 * @version-history
 *   v1.2.0 — 2026-12-13 — mayManageAccessRequests: the rule the REST routes and the MCP tool each wrote
 *     out (the workspace's creator, or an organism creator or admin), in one place (coherence review
 *     2026-12-13, remark 13). The answers are the same.
 *   v1.1.0 — 2026-12-11 — A request is the row its requester holds (`access.request.<account>` under
 *     that account): another account's copy of someone's request key is not listed.
 *   v1.0.0 — 2026-11-13 — Initial (structure programme unit 2).
 */
import type { Storage, MemoryRecord } from '../../storage/interface.js';
import { localAccountName } from '../../utils/gaii.js';

/** Every access request record filed on the workspace, up to 1000, each held by its requester. */
export async function listWorkspaceAccessRequests(storage: Storage, orgId: string, ws: string): Promise<MemoryRecord[]> {
    const prefix = `organism.${orgId}.w.${ws}.access.request.`;
    const { items } = await storage.listAllMemory({ prefix, limit: 1000 });
    return items.filter(r => localAccountName(r.ownerGaii) === r.key.slice(prefix.length));
}

/**
 * May this caller see and decide a workspace's access requests? The workspace's creator may, and so
 * may an organism creator or admin. `role` is the caller's role in the organism (null when not a
 * member), `createdBy` the workspace creator's account name, `ownerName` the caller's account name.
 */
export function mayManageAccessRequests(role: string | null | undefined, createdBy: string, ownerName: string): boolean {
    return createdBy === ownerName || role === 'creator' || role === 'admin';
}
