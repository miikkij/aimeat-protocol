/**
 * @file src/services/organism-read/name-invitations.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The caller's own name invitations (a membership row with status `invited`), read with
 *   the rule both surfaces put around them (structure programme 2026-11, unit 2b):
 *
 *   - nameInvitationsOf: every pending invitation of the caller's account, with the organism it is
 *     to; an invitation whose organism is gone is left out. GET /v1/organisms/invitations/mine and
 *     aimeat_organism_invitations.
 *   - nameInvitationTo: the organism and the caller's pending invitation to it, or which of the two
 *     is missing. POST /v1/organisms/:id/invitations/accept and aimeat_organism_invitation_respond.
 *
 *   WHO. `who.owner` is the account the caller acts in (req.auth.owner, or the session's owner name
 *   over MCP), the name both surfaces asked by before the move; `who.principal` is the session's own
 *   identity, which the organism's agent list is asked about. Whether the caller may ACCEPT is
 *   asked after this read, by services/invitations.ts acceptNameInvitationAs.
 * @structure nameInvitationsOf(storage, who) · nameInvitationTo(storage, id, who)
 * @usage const inv = await nameInvitationTo(storage, id, { owner: req.auth!.owner }); if (!inv.ok) refuse(inv.code);
 * @version-history
 *   2026-12-25 — The header names where the accept is decided now (security review, item E2.7).
 *   2026-12-13 — nameInvitationsOf takes the asking principal and leaves out an organism that does not
 *     admit the calling agent, as the waiting list does (F-a5f3e4fbf8).
 *   v1.1.0 — 2026-12-07 — nameInvitationTo answers ALREADY_MEMBER for an active member, so an Accept on
 *     an old notice says the person is in and does not claim there was no invitation.
 *   v1.0.0 — 2026-11-13 — Moved from routes/organisms/membership.ts and mcp/organisms-name-invites.ts,
 *     which each held a copy (structure programme 2026-11, unit 2b).
 */
import type { Storage, OrganismRecord, OrganismMembershipRecord } from '../../storage/interface.js';
import { agentBarred } from '../organism/agent-access.js';

/**
 * The caller's pending name invitations, each with its organism, in the store's order. An organism
 * that does not admit the calling agent (agentBarred: agentAccess 'listed' and the agent not on its
 * list) is left out, as GET /v1/organisms/waiting leaves it out: its name and what it offers are its
 * own (F-a5f3e4fbf8). The person in person, and an admitted agent, get the full list.
 */
export async function nameInvitationsOf(
    storage: Storage, who: { owner: string; principal: string },
): Promise<Array<{ membership: OrganismMembershipRecord; organism: OrganismRecord }>> {
    const memberships = (await storage.listMembershipsByGhii(who.owner)).filter(m => m.status === 'invited');
    const out: Array<{ membership: OrganismMembershipRecord; organism: OrganismRecord }> = [];
    for (const membership of memberships) {
        const organism = await storage.getOrganism(membership.organismId);
        if (organism && !agentBarred(organism, who.principal)) out.push({ membership, organism });
    }
    return out;
}

/**
 * The organism and the caller's pending invitation to it, or which one is missing. ALREADY_MEMBER:
 * the caller is an active member, so there is nothing left to accept. A member added directly while an
 * invitation notice still stood in their feed pressed Accept and was told they had not been invited.
 */
export async function nameInvitationTo(
    storage: Storage, organismId: string, who: { owner: string },
): Promise<
    | { ok: true; organism: OrganismRecord; membership: OrganismMembershipRecord }
    | { ok: false; code: 'NOT_FOUND' | 'NO_INVITATION' }
    | { ok: false; code: 'ALREADY_MEMBER'; organism: OrganismRecord; membership: OrganismMembershipRecord }
> {
    const organism = await storage.getOrganism(organismId);
    if (!organism) return { ok: false, code: 'NOT_FOUND' };
    const membership = await storage.getMembership(organismId, who.owner);
    if (membership?.status === 'active') return { ok: false, code: 'ALREADY_MEMBER', organism, membership };
    if (!membership || membership.status !== 'invited') return { ok: false, code: 'NO_INVITATION' };
    return { ok: true, organism, membership };
}
