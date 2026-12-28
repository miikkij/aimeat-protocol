/**
 * @file src/services/organism/join-by-invitation.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An invitation or a direct add becomes a membership: the seat (services/organism-seat/seat-member.ts)
 *   in the organism's member-list lock and in one transaction, then everything that hangs on it: the
 *   workspaces and the lead mark of a named invitation that waited, the workspaces this act gives, and
 *   the person's open join request, which is decided now. One implementation for the emailed accept
 *   (routes/invite-accept.ts), the named accept and the direct add (services/invitations.ts). The
 *   approval of a join request shares the seat and writes its own request (organism-join-requests/requests.ts).
 * @structure JoinInput · JoinOutcome · blockedSentence · fullSentence · joinByInvitation(storage, config, input)
 * @usage const out = await joinByInvitation(storage, config, { organism, member, role, invitedBy, workspaces, by });
 * @version-history
 *   2026-12-28 — Takes `addedDirectly` for the seat (security review portion 85, D-1).
 *   2026-12-25 — The seat is stored only while the person's account stands (security review portion 58, C1).
 *   2026-12-24 — A direct add sets the workspace roles as decided; an accept never lowers one (item 37.6).
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 37: F-eb0ff0ad33, coherence C2 and C3).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, OrganismRecord, OrganismMembershipRecord } from '../../storage/interface.js';
import type { InvitationWorkspaceGrant } from '../../storage/repositories/invitation.repository.js';
import { accountsNow } from '../account/late-write.js';
import { inMemberListOrder } from '../organism-record/member-list-lock.js';
import { applyWaitingTerms, seatMember, type SeatInput } from '../organism-seat/seat-member.js';
import { organismFullSentence, type MemberLimit } from '../organism-seat/member-limit.js';
import { closeJoinRequestsOnMembership } from '../organism-join-requests/requests.js';
import { applyInvitationWorkspaceGrants } from '../invitation/grants.js';
import { standingRefusal } from '../invitation/standing.js';

export interface JoinInput extends Pick<SeatInput, 'member' | 'role' | 'invitedBy' | 'onlyInvited' | 'replacesInvitation' | 'addedDirectly'> {
  organism: OrganismRecord;
  /** The workspaces this act gives, beside what a waiting named invitation gives. */
  workspaces: InvitationWorkspaceGrant[];
  /** Who decided it, for the person's open join request and its notices. */
  by: { owner: string; principal: string };
}

export type JoinOutcome =
  | { ok: true; membership: OrganismMembershipRecord; already: boolean; workspaces: string[] }
  | { ok: false; status: number; code: string; message: string };

/** What a blocked person is told at the accept: the invitation is kept for when the block is lifted. */
export const blockedSentence = (place: string): string =>
  `You are blocked from "${place}", so this invitation does not open. It is not used up: it opens when an admin of "${place}" lifts the block.`;

/** What a person is told at the accept when the organism has no place: the invitation is kept. */
export const fullSentence = (place: string, full: MemberLimit): string =>
  `${organismFullSentence(place, full)} The invitation is not used up: open it again when there is room.`;

export async function joinByInvitation(storage: Storage, config: AimeatConfig, input: JoinInput): Promise<JoinOutcome> {
  const { organism, member } = input;
  const accounts = await accountsNow(storage, null, [member]);
  const seat = await inMemberListOrder(storage, config, organism.id, () => accounts.write(() => seatMember(storage, {
    organismId: organism.id, member, role: input.role, invitedBy: input.invitedBy, now: new Date().toISOString(),
    onlyInvited: input.onlyInvited, replacesInvitation: input.replacesInvitation, addedDirectly: input.addedDirectly,
  })));
  if (!seat.ok) {
    if (seat.code === 'INVITER') return { ok: false, ...standingRefusal(seat.standing, organism.name)! };
    if (seat.code === 'BANNED') return { ok: false, status: 403, code: 'BANNED', message: blockedSentence(organism.name) };
    if (seat.code === 'FULL') {
      const message = input.replacesInvitation ? organismFullSentence(organism.name, seat.full) : fullSentence(organism.name, seat.full);
      return { ok: false, status: 409, code: 'CAPACITY_FULL', message };
    }
    if (seat.code === 'NOT_FOUND') return { ok: false, status: 404, code: 'NOT_FOUND', message: 'Organism not found' };
    return { ok: false, status: 404, code: 'NO_INVITATION', message: 'You have no pending invitation to this organism' };
  }
  const waited = await applyWaitingTerms(storage, config, { organismId: organism.id, member, waiting: seat.waiting });
  const given = await applyInvitationWorkspaceGrants(storage, config, {
    orgId: organism.id, grants: input.workspaces, grantee: member, invitedBy: input.invitedBy ?? member, decided: input.replacesInvitation,
  });
  await closeJoinRequestsOnMembership({ storage, config }, organism, member, input.by);
  return { ok: true, membership: seat.membership, already: seat.already, workspaces: [...new Set([...waited, ...given])] };
}
