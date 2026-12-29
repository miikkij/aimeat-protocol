/**
 * @file src/services/organism/member-remove.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Taking a member off an organism: the rules, once, for every door. This lived inside
 *   the DELETE /v1/organisms/:id/members/:ghii handler, which meant removal was reachable by
 *   clicking and by nothing else — an owner asking their own AI to take someone out of an organism
 *   got no tool for it, while `aimeat_organism_member_add` had been there since July. A capability
 *   with a door on one side only is not finished.
 *
 *   What removal is, and why it is more than deleting a row: two things outlive a membership and
 *   both of them are access. The person's AGENTS stay listed on the organism, where every
 *   membership gate reads them as members in their own right, and their workspace-role grants are
 *   owned by each workspace's creator, so nothing the organism record says reaches them. Both go
 *   with the membership, on a ban as much as on a plain remove (revokeDepartedMemberAccess).
 *
 *   Plain remove deletes the row and the person may be invited again. `ban` keeps the row and flips
 *   it to `banned`, which is what refuses a later invite or direct add (resolveInvitee → BANNED).
 * @structure
 *   - MemberRemoveError — status + code, mapped by each door to its own envelope
 *   - removeOrganismMember() — permission rules, the removal, the access revoke and the notice
 * @usage
 *   const out = await removeOrganismMember(storage, config, { organism, callerOwner, targetRaw, ban });
 * @version-history
 *   2026-12-29 — A removed member's follows in the organism end (services/workspace-follow/store.ts).
 *   v1.4.0 -- 2026-12-14 -- The member list loses the removed name in storage, as the list is when the
 *     change runs (storage removeOrganismMemberName), so every other writer's change stays.
 *   v1.3.0 -- 2026-12-14 -- The membership and the member list change in the organism's member-list
 *     lock, from the list read inside it (member-list-lock.ts; secaudit 2026-12, portion 9).
 *   v1.2.0 -- 2026-12-08 -- The apps the removed member answered for stay the organism's, in custody
 *     'organism' (services/app/organism-binding/hooks.ts; app space phase 3b).
 *   v1.1.0 -- 2026-12-05 -- The organism takes over what the removed member wrote into its
 *     workspaces, before the membership goes (services/workspace/place-held.ts).
 *   v1.0.1 -- 2026-11-14 -- notify() passes i18n so the notification is written in its recipient's
 *     language (notiftext.organism_member_banned, organism_member_removed).
 *   v1.0.0 -- 2026-08-25 -- Extracted from routes/organisms/membership.ts so the MCP surfaces can
 *     remove a member through the same rules the web door has always used.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, OrganismRecord } from '../../storage/interface.js';
import { isOrganismOwner } from '../place/owners.js';
import { revokeDepartedMemberAccess } from '../invitations.js';
import { membershipOwner } from '../record/pending-invitation.js';
import { notify } from '../notify.js';
import { emitChange } from '../event-bus.js';
import { placeKeepsDepartedContent } from '../workspace/place-held.js';
import { onResponsibleDeparted } from '../app/organism-binding/hooks.js';
import { inMemberListOrder } from '../organism-record/member-list-lock.js';
import { dropFollowsOfMember } from '../workspace-follow/store.js';

/** A refusal with the status and code the HTTP door has always sent, so no door invents its own. */
export class MemberRemoveError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: 'ACCESS_DENIED' | 'CANNOT_REMOVE_CREATOR' | 'NOT_MEMBER',
    message: string,
  ) {
    super(message);
    this.name = 'MemberRemoveError';
  }
}

export interface RemoveMemberInput {
  organism: OrganismRecord;
  /** Bare owner name of the caller. Must be the organism's creator or one of its admins. */
  callerOwner: string;
  /** The person to remove, as a bare owner name or a full GHII. */
  targetRaw: string;
  /** Keep the row as `banned` (blocks a later invite or add) instead of deleting it. */
  ban?: boolean;
}

/**
 * Remove (or ban) one member. Throws MemberRemoveError on every refusal:
 * a caller who is neither creator nor admin, the creator as a target (delete the organism instead),
 * an admin removed by anyone but the creator, and a target who is not an active member.
 */
export async function removeOrganismMember(
  storage: Storage,
  config: AimeatConfig,
  input: RemoveMemberInput,
): Promise<{ removed: string; banned: boolean }> {
  const { organism, callerOwner, ban = false } = input;
  const target = membershipOwner(input.targetRaw.trim());

  const callerIsCreator = isOrganismOwner(organism, callerOwner);
  const callerIsAdmin = callerIsCreator || organism.admins.includes(callerOwner);
  if (!callerIsAdmin) {
    throw new MemberRemoveError(403, 'ACCESS_DENIED', 'Only the creator or an admin can remove members');
  }
  if (isOrganismOwner(organism, target)) {
    throw new MemberRemoveError(400, 'CANNOT_REMOVE_CREATOR', 'The creator cannot be removed. Delete the organism instead.');
  }
  if (organism.admins.includes(target) && !callerIsCreator) {
    throw new MemberRemoveError(403, 'ACCESS_DENIED', 'Only the creator can remove an admin');
  }

  const membership = await storage.getMembership(organism.id, target);
  if (!membership || membership.status !== 'active') {
    throw new MemberRemoveError(404, 'NOT_MEMBER', 'Target is not an active member');
  }

  // What the member wrote into the organism's workspaces stays the organism's, before the
  // membership goes (services/workspace/place-held.ts).
  await placeKeepsDepartedContent({ storage, config }, organism.id, target);
  // The membership and the organism's member list change in the organism's member-list lock, which the
  // join request review takes too, and the list loses this one name as it is when the change runs:
  // written from the copy read before, a join that landed meanwhile was lost, and an approval wrote a
  // member removed meanwhile back into the list (secaudit 2026-12, portion 9).
  await inMemberListOrder(storage, config, organism.id, async () => {
    if (ban) {
      await storage.updateMembership(membership.id, { status: 'banned', role: 'member' });
    } else {
      await storage.deleteMembership(membership.id);
    }
    await storage.removeOrganismMemberName(organism.id, target);
  });
  // The agents and the workspace grants, which the roster arrays above do not reach.
  await revokeDepartedMemberAccess(storage, config, { organism, departing: target });
  // What they follow in the organism's workspaces ends with the membership.
  await dropFollowsOfMember(storage, config.nodeId, organism.id, target);
  // The apps the member answered for stay the organism's and wait for a new responsible person.
  await onResponsibleDeparted({ storage, config }, organism, target);

  await notify(storage, `${target}@${config.nodeId}`, {
    type: ban ? 'organism_member_banned' : 'organism_member_removed',
    title: ban
      ? `You were blocked from "${organism.name}"`
      : `Your access to "${organism.name}" was revoked`,
    link: '/v1/profile#organisms',
    i18n: { key: ban ? 'organism_member_banned' : 'organism_member_removed', orgVars: { org: organism.id } },
  });
  emitChange('notifications');
  emitChange('organisms');
  return { removed: target, banned: ban };
}
