/**
 * @file src/services/organism-read/workspace-access-requests.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The access request records of one organism workspace. GET
 *   /v1/organisms/:id/workspace-access (both branches) and aimeat_workspace_access (action 'list') read
 *   them here (CLAUDE.md, Backend: one capability, one implementation). The lookup only: who may see
 *   the requests and how a status reads (services/workspace/access-decision.ts requestStatus) stay
 *   with each surface.
 * @structure listWorkspaceAccessRequests
 * @usage const items = await listWorkspaceAccessRequests(storage, orgId, ws);
 * @version-history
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
