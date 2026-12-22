/**
 * @file src/services/invitation/standing.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description May the person who sent an invitation still give what it gives? An invitation gives what
 *   its sender may give at the moment it is used, not what they could give when they sent it. This is the
 *   one place that decides it, for an organism invitation by address or by name and for a contact
 *   invitation (security review portion 37: F-c09f9d3c51, F-7e7ef5d457, coherence C1).
 *
 *   THREE ANSWERS.
 *     - `ok`: the invitation opens.
 *     - `waits`: the sender's account is deactivated. The invitation is not used up and opens again when
 *       the account is back, as a data sharing link does (services/parties/invite.ts).
 *     - `ended`: the account is gone, another person holds its name now, or, for an organism, the sender is
 *       neither an owner nor an admin any more. The invitation stays in the organism's list with this mark,
 *       and a present admin renews it with one edit, which makes that admin its sender.
 *
 *   ASKED at the accept (routes/invite-accept.ts, services/invitations.ts acceptNameInvitation), in the
 *   preview of an emailed link, before a code is mailed, and in the organism's lists of open invitations.
 *   The list read and the accept ask the same function, so a mark never says something the accept denies.
 * @structure InviterStanding · SentInvitation · sentByEmail(inv) · sentByName(membership) · renewedBy(inviter, inv) ·
 *   inviterStanding(storage, sent, organism) · standingRefusal(standing, place)
 * @usage
 *   const standing = await inviterStanding(storage, sentByEmail(inv), organism);
 *   const refusal = standingRefusal(standing, organism?.name);
 *   if (refusal) return refuse(refusal.status, refusal.code, refusal.message);
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 37).
 */
import type { Storage, OrganismRecord, OrganismMembershipRecord } from '../../storage/interface.js';
import type { InvitationRecord } from '../../storage/repositories/invitation.repository.js';
import { localAccountName } from '../../utils/gaii.js';
import { nameHeldSince } from '../account/instance.js';
import { deactivatedSince } from '../account/deactivated.js';
import { isOrganismOwner } from '../organism/ownership.js';

export type InviterStanding = 'ok' | 'waits' | 'ended';

/** Who sent an invitation and when: the two facts the rule needs from either kind of record. */
export interface SentInvitation { invitedBy?: string | null; at?: string | null }

/** The meta key that holds when a present admin renewed an emailed invitation (renewedBy). */
const RENEWED_AT = 'renewed_at';

/** An emailed invitation's sender, since the moment that sender sent or renewed it. */
export function sentByEmail(inv: Pick<InvitationRecord, 'invitedBy' | 'createdAt' | 'meta'>): SentInvitation {
  const renewed = inv.meta?.[RENEWED_AT];
  return { invitedBy: inv.invitedBy, at: typeof renewed === 'string' ? renewed : inv.createdAt };
}

/** A named invitation's sender. While a row is an invitation, `joinedAt` holds when it was sent or renewed. */
export function sentByName(row: Pick<OrganismMembershipRecord, 'invitedBy' | 'joinedAt'>): SentInvitation {
  return { invitedBy: row.invitedBy, at: row.joinedAt };
}

/**
 * What an edit by a present admin writes onto an emailed invitation beside the edit itself: the editor
 * decided what it gives now, so the invitation stands on the editor's right from this moment on.
 */
export function renewedBy(editor: string, inv: Pick<InvitationRecord, 'meta'>): Pick<InvitationRecord, 'invitedBy' | 'meta'> {
  return { invitedBy: editor, meta: { ...(inv.meta ?? {}), [RENEWED_AT]: new Date().toISOString() } };
}

/**
 * The standing of an invitation's sender now. `organism` is the organism the invitation joins, read at
 * this moment and never the copy read earlier, or null for an invitation of the person's own (a contact
 * invitation), which only the two questions about the account decide.
 */
export async function inviterStanding(
  storage: Pick<Storage, 'getOwner'>, sent: SentInvitation, organism: Pick<OrganismRecord, 'owners' | 'admins' | 'creatorGhii'> | null,
): Promise<InviterStanding> {
  // Nobody to ask: a row with no sender recorded, or one the node wrote itself (`node:agent-door`). An
  // account name holds no colon, so no person is ever read as the node.
  if (!sent.invitedBy || sent.invitedBy.includes(':')) return 'ok';
  const name = localAccountName(sent.invitedBy);
  if (!(await nameHeldSince(storage as Storage, name, sent.at))) return 'ended';
  if (organism && !isOrganismOwner(organism, name) && !organism.admins.includes(name)) return 'ended';
  // Last, so an account that is deactivated AND has lost the right answers what will not come back.
  return (await deactivatedSince(storage, name)) ? 'waits' : 'ok';
}

/** The refusal an accept or a preview answers for `standing`, or null when the invitation opens. */
export function standingRefusal(
  standing: InviterStanding, place?: string | null,
): { status: number; code: 'INVITE_NOT_VALID' | 'INVITE_WAITS'; message: string } | null {
  if (standing === 'ok') return null;
  if (standing === 'waits') {
    return {
      status: 403, code: 'INVITE_WAITS',
      message: place
        ? `This invitation cannot be used right now, because the account of the person who sent it is not in use. It is not used up. Ask an admin of "${place}" to renew it, or try again later.`
        : 'This invitation cannot be used right now, because the account of the person who sent it is not in use. It is not used up: try again later.',
    };
  }
  return {
    status: 410, code: 'INVITE_NOT_VALID',
    message: place
      ? `This invitation is no longer valid, because the person who sent it can no longer invite people to "${place}". Ask an admin of "${place}" for a new invitation.`
      : 'This invitation is no longer valid, because the person who sent it is no longer here.',
  };
}
