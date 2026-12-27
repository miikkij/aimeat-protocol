/**
 * @file src/services/team/leads.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A person invited as a team lead becomes one when they accept. The invitation itself
 *   can only carry the organism roles member and admin, and an owner must already be an active
 *   member (services/organism/ownership.ts addOrganismOwner), so the team record keeps which
 *   invitations make a lead, and the accept code path calls promotePendingLead() once the
 *   membership is active. Adding the owner is additive: the leads already there stay.
 *
 *   An invitation that is not in the record does nothing, so every accept may call this.
 *
 *   Only a lead makes a lead: an invitation gives what its sender may give when it is used
 *   (services/invitation/standing.ts), so the mark counts while the sender is an owner and the
 *   invitation still carries the role admin, the role every lead's invitation is sent with. An admin
 *   who edits it becomes its sender, and the person then joins with the role the admin gave.
 * @structure leadInvitationHolds(organism, invitation) · promotePendingLead
 * @usage await promotePendingLead(storage, config, orgId, ownerName, { key: `email:${invitation.id}`, sender: invitation.invitedBy, role: invitation.orgRole });
 * @version-history
 *   v1.1.0 — 2026-12-23 — The mark counts only while the invitation's sender is an owner and its role is
 *     admin (security review portion 37, change-prover).
 *   v1.0.0 — 2026-11-14 — Initial (wish-tiimipaketti-viisi-syyt-valita-aimeat-nopeasti-k-ytt-n).
 */
import type { Storage, OrganismRecord } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { logger } from '../../utils/logger.js';
import { localAccountName } from '../../utils/gaii.js';
import { addOrganismOwner } from '../organism/ownership.js';
import { isOrganismOwner } from '../place/owners.js';
import { readTeamRecordWithVersion, writeTeamRecord } from '../team-record/record.js';

/** One invitation: its key in the team record, who stands behind it now, and the role it gives. */
export interface LeadInvitation { key: string; sender?: string | null; role: string }

/** Whether an invitation marked for a lead still makes one. A row with no sender recorded is an old one, and holds. */
export function leadInvitationHolds(organism: OrganismRecord, invitation: Pick<LeadInvitation, 'sender' | 'role'>): boolean {
    return invitation.role === 'admin' && (!invitation.sender || isOrganismOwner(organism, localAccountName(invitation.sender)));
}

/**
 * When `invitation.key` (`email:<invitation id>` or `name:<membership id>`) was sent to make a lead,
 * make the accepter an owner of the organism and take the invitation off the record. Answers
 * whether a lead was added. Never throws: the person has joined either way.
 */
export async function promotePendingLead(
    storage: Storage, config: AimeatConfig, orgId: string, ownerName: string, invitation: LeadInvitation,
): Promise<boolean> {
    try {
        for (let attempt = 0; attempt < 3; attempt++) {
            const read = await readTeamRecordWithVersion(storage, orgId);
            if (!read || !read.team.leadsPending.some(p => p.invitation === invitation.key)) return false;
            const organism = await storage.getOrganism(orgId);
            if (!organism) return false;
            const holds = leadInvitationHolds(organism, invitation);
            const outcome = holds ? await addOrganismOwner(storage, config, organism, ownerName, { performedBy: read.team.createdBy }) : null;
            if (outcome && !outcome.ok && outcome.code !== 'ALREADY_OWNER') {
                logger.warn('team: an accepted lead invitation could not add the owner', { orgId, ownerName, code: outcome.code });
                return false;
            }
            const team = { ...read.team, leadsPending: read.team.leadsPending.filter(p => p.invitation !== invitation.key) };
            if (await writeTeamRecord(storage, config, orgId, team, read, read.team.createdBy)) return holds;
        }
        return false;
    } catch (err) {
        logger.warn('team: promoting an accepted lead failed', { orgId, ownerName, error: String(err) });
        return false;
    }
}
