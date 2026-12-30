/**
 * @file src/services/organism-seat/member-limit.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How many members an organism takes (`maxMembers`, 500 unless an owner or an admin set
 *   another number). One answer for every way in: an open join, a join request, an accepted invitation, a
 *   direct add and a code key. Until 2026-12-22 the join and the join request alone asked it, so an
 *   invitation added the eighth member to an organism set to seven (security review portion 37,
 *   coherence C6; Jouni, 2026-12-22).
 *
 *   WHO IS NOT ASKED. A person who is an active member already takes no new place, so an invitation
 *   still raises them to admin. The company's own directory (services/sso/membership.ts) decides who
 *   works there, and the operator's repair of an ownerless organism (ownership.ts seatNonMember) puts an
 *   owner where there is none. A limit lowered under the present number removes nobody: it stops the next.
 * @structure MemberLimit · memberLimitReached(storage, organism) · organismFullSentence(name, limit) ·
 *   MEMBER_LIMIT_DEFAULT · memberLimitInput(raw) · MEMBER_LIMIT_REFUSAL
 * @usage
 *   const full = await memberLimitReached(storage, organism);
 *   if (full) return refuse(409, 'CAPACITY_FULL', organismFullSentence(organism.name, full));
 * @version-history
 *   v1.1.0 — 2026-12-30 — memberLimitInput: creating and changing an organism read max_members by one check
 *     (security review portion 98).
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 37).
 */
import type { Storage, OrganismRecord } from '../../storage/interface.js';

export interface MemberLimit { members: number; limit: number }

/** The limit of an organism whose creator named none. */
export const MEMBER_LIMIT_DEFAULT = 500;
/** The largest whole number the database's column holds. */
const MEMBER_LIMIT_MAX = 2_147_483_647;
export const MEMBER_LIMIT_REFUSAL = 'max_members must be a positive number';

/** A member limit as the caller gave it, as a whole number, or null when it is none (MEMBER_LIMIT_REFUSAL). */
export function memberLimitInput(raw: unknown): number | null {
  const n = Number(raw);
  return Number.isFinite(n) && n >= 1 && n <= MEMBER_LIMIT_MAX ? Math.floor(n) : null;
}

/** The numbers when the organism has no place for one more member, or null while it has. */
export async function memberLimitReached(
  storage: Pick<Storage, 'listMembers'>, organism: Pick<OrganismRecord, 'id' | 'maxMembers'>,
): Promise<MemberLimit | null> {
  const members = (await storage.listMembers(organism.id, { status: 'active' })).length;
  return members >= organism.maxMembers ? { members, limit: organism.maxMembers } : null;
}

/** What the person who adds or joins reads. */
export const organismFullSentence = (name: string, full: MemberLimit): string =>
  `"${name}" is full (${full.members} of ${full.limit} members). An owner or an admin can raise the limit in the organism's settings.`;
