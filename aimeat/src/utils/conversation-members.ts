/**
 * @file src/utils/conversation-members.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who is left in a group thread, and who manages it, after somebody goes: one answer for
 *   a member who leaves, a member the manager removes, and an account that is erased. Pure, so the
 *   group service (services/conversation/group-manage.ts) and the erasure of both storage providers
 *   (storage/erased-account-records.ts) apply the same rule.
 * @structure managerAfter(participants, manager) · withoutMembers(thread, goes)
 * @usage
 *   const left = withoutMembers(convo, p => isSameOwner(p, actor));
 * @version-history
 *   v1.0.0 — 2026-12-22 — Moved out of leaveGroupConversation, for the removal and the erasure too
 *     (security review portion 32, F-6630317ae2 and F-6fa58f7d09).
 */
import { isSameOwner, parseGaiiLoose } from './gaii.js';

/** The membership of a thread: the fields that name people. */
export interface ThreadMembership {
  participants: string[];
  invited?: string[];
  createdBy: string;
}

/**
 * Who manages a thread with these participants. The manager stays while somebody of their account is
 * in it. Otherwise the next person still in the thread manages it, or the next identity when no
 * person remains. An empty thread keeps the name it had.
 */
export function managerAfter(participants: readonly string[], manager: string): string {
  if (participants.some(p => isSameOwner(p, manager))) return manager;
  return participants.find(p => !parseGaiiLoose(p).agent && !p.startsWith('eco:')) ?? participants[0] ?? manager;
}

/** The membership with everyone `goes` names taken out of the participants and the invitations. */
export function withoutMembers(thread: ThreadMembership, goes: (identity: string) => boolean): Required<ThreadMembership> {
  const participants = thread.participants.filter(p => !goes(p));
  const invited = (thread.invited ?? []).filter(p => !goes(p));
  return { participants, invited, createdBy: managerAfter(participants, thread.createdBy) };
}
