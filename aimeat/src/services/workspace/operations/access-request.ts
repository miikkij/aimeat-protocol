/**
 * @file src/services/workspace/operations/access-request.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A member's request for access to a workspace: the message kept to 1000 characters, the
 *   request record, the requester's contribution consent, and the notice to the people who decide it,
 *   sent once while the same request waits. The body of POST /v1/organisms/:id/workspace-access,
 *   moved here so the MCP aimeat_workspace_access request runs it too, beside its decision half
 *   (access-decision.ts).
 *
 *   WHY. The MCP request wrote the record and the consent and stopped: the message was not cut and
 *   nobody was told, so a request an agent made waited unseen until a manager opened the access list
 *   (F-66e36c94a7, coherence C2, security review M16). The rate limit stays at the route and on the
 *   tool's registration (mcp/area-rate-limit.ts), which count in one store.
 *
 *   WHOSE NAME. The request record and the consent go under `holderGaii`, which each surface passes as
 *   it did before the move: REST the session's identity (an agent's own GAII), MCP the person's GHII.
 *   Which one is right is the owner's decision (coherence remark 21, asked with F-2c0686b4f4); the
 *   decision reads any row of the account (access-decision.ts), so either is decided.
 * @structure requestWorkspaceAccess(deps, input)
 * @usage
 *   const r = await requestWorkspaceAccess({ storage, config }, { orgId, ws, entry, requester, holderGaii, principal, message });
 *   if (r.ok) answer(r.answer);
 * @version-history
 *   2026-12-30 — The requester's rows are found by their key and holder, however many other accounts hold a row
 *     at that key (place/access-request-record.ts, where the message's length moved; security review portion 98, V1-11).
 *   2026-12-26 — A notice names whose words it repeats (notify.ts wordsBy; security review portion 80).
 *   2026-12-26 — The request is written with `perHolder`: only the writing holder's own row counts as there
 *     already, as before (security review portion 62).
 *   v1.0.2 — 2026-12-15 — The version the write is conditioned on is the writing holder's own row,
 *     not the first holder's copy the list returns (check:first-copy-reads).
 *   v1.0.1 — 2026-12-15 — The request record is written on the version read (compare-and-swap): two
 *     requests at the same moment notify the deciders once (change-prover, m16).
 *   v1.0.0 — 2026-12-15 — Moved from routes/organisms/workspace-access.ts; aimeat_workspace_access
 *     request calls it (security review M16, F-66e36c94a7 and coherence C2).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage, OrganismRecord } from '../../../storage/interface.js';
import { notify } from '../../notify.js';
import { emitChange } from '../../event-bus.js';
import { organismLink } from '../../notifications/links.js';
import { organismOwners } from '../../place/owners.js';
import { ensureConsentGranted } from '../../consent/write.js';
import { writeWorkspaceRecord } from '../write.js';
import { ACCESS_REQUEST_MESSAGE_MAX, accessRequestPrefix, accessRequestRows } from '../../place/access-request-record.js';
import { cutText, objectValue } from '../../../utils/stored-value.js';

export interface AccessRequestInput {
    orgId: string;
    ws: string;
    /** The workspace's registry entry: its creator's account name and its display name. */
    entry: { createdBy: string; name?: string };
    /** The requester's account name. */
    requester: string;
    /** The identity the request record and the contribution consent are filed under. */
    holderGaii: string;
    /** Who is writing: the session's principal, for the write tally. */
    principal: string;
    message?: unknown;
}

/** What the request answers on both surfaces. */
export interface AccessRequestAnswer { status: 'requested'; ws: string; workspace_creator: string; already_pending?: true }

export type AccessRequestResult =
    | { ok: true; answer: AccessRequestAnswer }
    | { ok: false; code: 'OWN_WORKSPACE' | 'NOT_FOUND'; message: string };

/**
 * Record the request, give the requester's own future contributions to the organism, and tell the
 * deciders unless the same request already waits. The caller has asked membership and found the
 * workspace's entry; this refuses a request for the caller's own workspace, and an organism gone.
 */
export async function requestWorkspaceAccess(
    deps: { storage: Storage; config: AimeatConfig }, input: AccessRequestInput,
): Promise<AccessRequestResult> {
    const { storage, config } = deps;
    const { orgId: id, ws, entry, requester, holderGaii } = input;
    if (entry.createdBy === requester) return { ok: false, code: 'OWN_WORKSPACE', message: 'You created this workspace' };
    const organism: OrganismRecord | null = await storage.getOrganism(id);
    if (!organism) return { ok: false, code: 'NOT_FOUND', message: 'Organism not found' };
    const message = cutText(input.message, ACCESS_REQUEST_MESSAGE_MAX) ?? '';
    const now = new Date().toISOString();
    // A request of this person that still waits was already told to the deciders: a repeat refreshes
    // the record and sends no second notice (F-1906e6efa9). A decided one notifies again.
    const requestKey = `${accessRequestPrefix(id, ws)}${requester}`;
    const existing = await accessRequestRows(storage, id, ws, requester);
    const alreadyPending = existing.some(r => objectValue(r.value)?.status === 'pending');
    // The record is written on the version read above (compare-and-swap): of two requests sent at the
    // same moment only one writes and tells the deciders, and the other answers already_pending
    // (change-prover, m16). The version is the writing holder's own row, the one this write replaces:
    // REST files the request under an agent's GAII and MCP under the person's GHII, so the key can be
    // held twice, and another holder's row would put the wrong version on the write.
    const prev = existing.find(r => r.ownerGaii === holderGaii) ?? null;
    const wrote = await writeWorkspaceRecord({ storage, config }, {
        key: requestKey, owner: holderGaii, prev, principal: input.principal, ifVersion: prev ? prev.version : null, perHolder: true,
        value: { ws, requester, requester_gaii: holderGaii, message, status: 'pending', createdAt: now },
    });
    if (!wrote.written) {
        return { ok: true, answer: { status: 'requested', ws, workspace_creator: entry.createdBy, already_pending: true } };
    }
    // Share the requester's own future contributions with the organism (read).
    const pattern = `organism.${id}.w.${ws}.**`;
    await ensureConsentGranted({ storage, config }, holderGaii, { ownerGaii: holderGaii, dataPattern: pattern, recipient: `organism.${id}`, purpose: 'workspace-contribution' });
    emitChange('organisms');
    const answer: AccessRequestAnswer = { status: 'requested', ws, workspace_creator: entry.createdBy };
    if (alreadyPending) return { ok: true, answer: { ...answer, already_pending: true } };
    // Tell the workspace creator, so the request does not go unnoticed. The Approve and Deny actions
    // post the decision route with the clicker's own session, and that route authorizes again.
    const wsDecision = `/v1/organisms/${id}/workspace-access/decision`;
    // A workspace whose creator's account was erased, or who left, names no account as its creator
    // (an erasure pseudonym, or the organism's own namespace): the request then goes to the
    // organism's owners and admins, who decide it.
    const deciders = entry.createdBy.includes(':')
        ? [...new Set([...organismOwners(organism), ...(organism.admins ?? [])])].filter(o => !o.includes(':'))
        : [entry.createdBy];
    const wsName = entry.name ?? ws;
    for (const decider of deciders) await notify(storage, `${decider}@${config.nodeId}`, {
        type: 'workspace_access_request', wordsBy: requester,
        title: `${requester} requested access to "${wsName}"`,
        body: message,
        link: organismLink(id, ws),
        i18n: { key: 'workspace_access_request', vars: { who: requester, ws: wsName, message } },
        actions: [
            { id: 'approve', label: 'Approve', kind: 'api', method: 'POST', endpoint: wsDecision, body: { ws, requester, decision: 'approve' }, style: 'primary' },
            { id: 'deny', label: 'Deny', kind: 'api', method: 'POST', endpoint: wsDecision, body: { ws, requester, decision: 'deny' }, style: 'danger', confirm: true },
        ],
    });
    emitChange('notifications');
    return { ok: true, answer };
}
