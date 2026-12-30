/**
 * @file src/services/place/access-request-record.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The record of a member's request for access to a workspace:
 *   `organism.<id>.w.<ws>.access.request.<account>`, held by the account it names or by an agent of it.
 *   services/workspace/operations/access-request.ts writes it, access-decision.ts writes the decision
 *   on it, and organism-read/workspace-access-requests.ts lists the requests of a workspace.
 *
 *   The key lies in the requester's own namespace, so the ordinary memory write reaches it and its value
 *   can be anything. A request is therefore read field by field: what is no text is absent, and the
 *   requester is the account that holds the row, whatever the value says. A row that names nothing is
 *   still that account's request, so it can be decided.
 * @structure ACCESS_REQUEST_MESSAGE_MAX · accessRequestPrefix · WorkspaceAccessRequest · accessRequestOf ·
 *   accessRequestRows
 * @usage const rows = await accessRequestRows(storage, orgId, ws, 'bob');
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial; ACCESS_REQUEST_MESSAGE_MAX moved from access-request.ts (security review portion 98, V1-9).
 */
import type { MemoryRecord, Storage } from '../../storage/interface.js';
import { localAccountName } from '../../utils/gaii.js';
import { cutText, dateValue, objectValue, oneOfValue } from '../../utils/stored-value.js';

/** The longest message a request keeps, as a code key's message (F-1906e6efa9). */
export const ACCESS_REQUEST_MESSAGE_MAX = 1000;

const STATUSES = ['pending', 'approved', 'denied', 'withdrawn'] as const;

/** One request, as every surface shows it. `status` is absent on a record from before 2026-08-15. */
export interface WorkspaceAccessRequest {
    requester: string;
    message: string;
    createdAt?: string;
    status?: typeof STATUSES[number];
}

/** What stands before the account name in the key of every request for one workspace. */
export const accessRequestPrefix = (orgId: string, ws: string): string => `organism.${orgId}.w.${ws}.access.request.`;

/** The request one row holds, or null when the row is another account's copy of somebody's request key. */
export function accessRequestOf(row: Pick<MemoryRecord, 'key' | 'ownerGaii' | 'value'>, prefix: string): WorkspaceAccessRequest | null {
    const requester = localAccountName(row.ownerGaii);
    if (row.key !== `${prefix}${requester}`) return null;
    const v = objectValue(row.value);
    const createdAt = dateValue(v?.createdAt);
    const status = oneOfValue(v?.status, STATUSES);
    return {
        requester, message: cutText(v?.message, ACCESS_REQUEST_MESSAGE_MAX) ?? '',
        ...(createdAt ? { createdAt } : {}), ...(status ? { status } : {}),
    };
}

/**
 * The live rows of one account's request for a workspace: a person and their agent can each hold one.
 * They are asked for by their exact key, so other accounts' rows at that key hide none of them.
 */
export async function accessRequestRows(
    storage: Pick<Storage, 'getMemoryByKeysAnyOwner'>, orgId: string, ws: string, requester: string,
): Promise<MemoryRecord[]> {
    const key = `${accessRequestPrefix(orgId, ws)}${requester}`;
    return (await storage.getMemoryByKeysAnyOwner([key]))
        .filter(r => r.key === key && !r.archived && localAccountName(r.ownerGaii) === requester);
}
