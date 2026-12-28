/**
 * @file src/services/organism-seat/seat-member.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A person becomes an active member of an organism: the one write of it for an accepted
 *   invitation (by address or by name), a direct add, an approved join request and an open join. Each had its own
 *   copy, and the copies differed where it counts (security review portion 37):
 *     - a blocked member was made active again by an emailed invitation sent before the block
 *       (F-eb0ff0ad33);
 *     - an admin invitation accepted by a present member put the name on the organism's admins list and
 *       left the membership row a plain member (coherence C2);
 *     - an approved join request over a waiting invitation activated the row and dropped the role, the
 *       workspaces and the team lead mark the invitation held (coherence C3).
 *
 *   THE RULES.
 *     - A blocked person is not seated, whoever asks. Lifting the block is a decision of its own.
 *     - A full organism takes nobody new (member-limit.ts), whatever the way in. The invitation waits.
 *     - The role stands in two places, the membership row and the organism's lists, and both are
 *       written together: the caller runs seatMember in a storage transaction.
 *     - A role the person holds already is never lowered. An invitation as admin raises a plain member.
 *     - A named invitation that waited is honoured with what it gives, while its sender may still give
 *       it (services/invitation/standing.ts), unless the caller replaces it with a decision of its own
 *       (a direct add).
 *     - A direct add is kept on the row (`addedDirectly`), because the person was not asked. While the
 *       message limits are on, such a membership does not count as their acceptance of messages from the
 *       account that added them (contact/internal/shared-organism.ts; Jouni, 2026-12-28). An invitation
 *       the person accepts later takes the mark off, and a person whose own join request waits gets none.
 *
 *   The caller holds the organism's member-list lock (member-list-lock.ts), which the member removal
 *   takes too, so a block or a removal is before or after a seat and never in between.
 * @structure SeatInput · SeatOutcome · seatMember(storage, input) · applyWaitingTerms(storage, config, args)
 * @usage
 *   const seat = await inMemberListOrder(storage, config, organismId,
 *     () => storage.transaction(() => seatMember(storage, { organismId, member, role: 'member', invitedBy, now })));
 *   if (seat.ok) await applyWaitingTerms(storage, config, { organismId, member, waiting: seat.waiting });
 * @version-history
 *   2026-12-28 — `addedDirectly`: the row says that the person was added without being asked, until they
 *     accept an invitation (security review portion 85, D-1).
 *   v1.0.1 — 2026-12-23 — The lead mark is applied with the invitation's sender and role (services/team/leads.ts).
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 37).
 */
import { v4 as uuidv4 } from 'uuid';
import type { AimeatConfig } from '../../config.js';
import type { Storage, OrganismMembershipRecord } from '../../storage/interface.js';
import { inviterStanding, sentByName, type InviterStanding } from '../invitation/standing.js';
import { applyInvitationWorkspaceGrants } from '../invitation/grants.js';
import { promotePendingLead } from '../team/leads.js';
import { memberLimitReached, type MemberLimit } from './member-limit.js';

export interface SeatInput {
  organismId: string;
  /** The bare account name of the person. */
  member: string;
  /** The role the act itself gives; a waiting invitation may give more. */
  role: 'member' | 'admin';
  /** Who made the person a member, kept on the row. Left out: the row's own stays. */
  invitedBy?: string;
  now: string;
  /** The named accept: only a waiting invitation seats, and its sender must still stand behind it. */
  onlyInvited?: boolean;
  /** A direct add decides the role and the workspaces itself, in place of what an open invitation gave. */
  replacesInvitation?: boolean;
  /** `invitedBy` adds the person without asking them: noted on the row. */
  addedDirectly?: boolean;
}

export type SeatOutcome =
  | {
    ok: true; membership: OrganismMembershipRecord;
    /** The person was an active member before this call. */
    already: boolean;
    /** The named invitation this seat honoured: its workspaces and its lead mark are the caller's to apply. */
    waiting: OrganismMembershipRecord | null;
  }
  | { ok: false; code: 'NOT_FOUND' | 'BANNED' | 'NO_INVITATION' }
  | { ok: false; code: 'FULL'; full: MemberLimit }
  | { ok: false; code: 'INVITER'; standing: Exclude<InviterStanding, 'ok'> };

/** Make `member` an active member. Call it in the member-list lock and in a storage transaction. */
export async function seatMember(storage: Storage, input: SeatInput): Promise<SeatOutcome> {
  const { organismId, member, now } = input;
  const organism = await storage.getOrganism(organismId);
  if (!organism) return { ok: false, code: 'NOT_FOUND' };
  const row = await storage.getMembership(organismId, member);
  if (row?.status === 'banned') return { ok: false, code: 'BANNED' };
  if (input.onlyInvited && row?.status !== 'invited') return { ok: false, code: 'NO_INVITATION' };

  const invited = row?.status === 'invited' ? row : null;
  const standing = invited && !input.replacesInvitation ? await inviterStanding(storage, sentByName(invited), organism) : 'ok';
  if (input.onlyInvited && standing !== 'ok') return { ok: false, code: 'INVITER', standing };
  const waiting = invited && !input.replacesInvitation && standing === 'ok' ? invited : null;
  const role = input.role === 'admin' || waiting?.role === 'admin' ? 'admin' : 'member';

  // Counted here, in the caller's member-list lock, so two people cannot take the last place together.
  const full = row?.status === 'active' ? null : await memberLimitReached(storage, organism);
  if (full) return { ok: false, code: 'FULL', full };

  let membership: OrganismMembershipRecord;
  // A person who waits for an answer to their own join request asked to be here, whoever lets them in and how.
  const addedDirectly = input.addedDirectly === true && row?.status !== 'active'
    && !(await storage.listJoinRequests(organismId, { status: 'pending' })).some(r => r.ghii === member);
  if (row?.status === 'active') {
    const change: Partial<OrganismMembershipRecord> = {
      ...(role === 'admin' && row.role === 'member' ? { role } : {}),
      // Anything but a direct add is the person's own yes: they accepted, or they asked to join.
      ...(row.addedDirectly && !input.replacesInvitation ? { addedDirectly: false } : {}),
    };
    membership = Object.keys(change).length ? (await storage.updateMembership(row.id, change)) ?? { ...row, ...change } : row;
  } else {
    const active = invited
      ? await storage.activateInvitedMembership(invited.id, { joinedAt: now, role, invitedBy: input.invitedBy, addedDirectly })
      : row && await storage.updateMembership(row.id, { status: 'active', role, joinedAt: now, invitedWorkspaces: [], addedDirectly, ...(input.invitedBy ? { invitedBy: input.invitedBy } : {}) });
    // The row went between the read and the write: withdrawn or declined by a writer outside the lock.
    if (!active && input.onlyInvited) return { ok: false, code: 'NO_INVITATION' };
    membership = active || await storage.createMembership({
      id: uuidv4(), organismId, ghii: member, role, status: 'active', invitedBy: input.invitedBy, joinedAt: now,
      ...(addedDirectly ? { addedDirectly } : {}),
    });
  }
  // One name onto the lists as they are now, never the lists read before (organism.repository.ts).
  await storage.addOrganismMemberName(organismId, member, { admin: membership.role === 'admin' });
  return { ok: true, membership, already: row?.status === 'active', waiting };
}

/**
 * What a named invitation gave besides the role, once its person is seated: the workspaces, and the
 * ownership of a team when it was sent to make a lead (services/team/leads.ts). After the lock and the
 * transaction, because each grant is a write of its own with its own notices. Returns the workspaces.
 */
export async function applyWaitingTerms(
  storage: Storage, config: AimeatConfig, args: { organismId: string; member: string; waiting: OrganismMembershipRecord | null },
): Promise<string[]> {
  const { organismId, member, waiting } = args;
  if (!waiting) return [];
  const granted = await applyInvitationWorkspaceGrants(storage, config, {
    orgId: organismId, grants: waiting.invitedWorkspaces ?? [], grantee: member, invitedBy: waiting.invitedBy ?? member,
  });
  await promotePendingLead(storage, config, organismId, member, { key: `name:${waiting.id}`, sender: waiting.invitedBy, role: waiting.role });
  return granted;
}
