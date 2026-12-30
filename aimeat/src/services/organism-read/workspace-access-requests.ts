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
 *   v1.3.0 — 2026-12-30 — The list answers the requests read field by field (place/access-request-record.ts)
 *     instead of the rows, and reads past the first 1000 rows (security review portion 98, V1-9 and V1-11).
 *   v1.2.0 — 2026-12-13 — mayManageAccessRequests: the rule the REST routes and the MCP tool each wrote
 *     out (the workspace's creator, or an organism creator or admin), in one place (coherence review
 *     2026-12-13, remark 13). The answers are the same.
 *   v1.1.0 — 2026-12-11 — A request is the row its requester holds (`access.request.<account>` under
 *     that account): another account's copy of someone's request key is not listed.
 *   v1.0.0 — 2026-11-13 — Initial (structure programme unit 2).
 */
import type { Storage } from '../../storage/interface.js';
import { listAllMemoryPages } from '../../storage/memory-pages.js';
import { accessRequestOf, accessRequestPrefix, type WorkspaceAccessRequest } from '../place/access-request-record.js';

/**
 * Every access request filed on the workspace, each held by its requester. The list is read to its end:
 * any account can hold a row under this prefix, and one that is no request is left out only here.
 */
export async function listWorkspaceAccessRequests(storage: Storage, orgId: string, ws: string): Promise<WorkspaceAccessRequest[]> {
    const prefix = accessRequestPrefix(orgId, ws);
    const { items } = await listAllMemoryPages(storage, { prefix });
    return items.flatMap(r => accessRequestOf(r, prefix) ?? []);
}

/**
 * May this caller see and decide a workspace's access requests? The workspace's creator may, and so
 * may an organism creator or admin. `role` is the caller's role in the organism (null when not a
 * member), `createdBy` the workspace creator's account name, `ownerName` the caller's account name.
 */
export function mayManageAccessRequests(role: string | null | undefined, createdBy: string, ownerName: string): boolean {
    return createdBy === ownerName || role === 'creator' || role === 'admin';
}
