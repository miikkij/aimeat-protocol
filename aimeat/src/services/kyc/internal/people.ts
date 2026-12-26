/**
 * @file src/services/kyc/internal/people.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who an organism's compliance officers, due diligence staff and managers are NOW. The one
 *   answer for the access check (access.ts), the bell notices (reports.ts, jobs.ts) and the live events
 *   (store.ts announce).
 *
 *   A NAME ON THE LIST IS NOT YET A ROLE. The settings name accounts (`alice@node`). The role holds for
 *   the membership and the account it was given to: the person is an active member, joined before they
 *   were named (or in the same moment), and the account was registered before that too. A person who
 *   left and came back, and a new account with a released name, are named again by an admin.
 *
 *   WHO HEARS OF A SUSPICION: the officers alone (AMLR art. 73). An event about a report goes to nobody
 *   else, because the event itself says that a report exists.
 * @structure KycRole · namedAt() · holdsNamedRole() · kycRoleOf() · officersNow() · cardPeople() · lapsedNames()
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 44: F-f33e4acd15, F-fe820234d8, F-f09995decb).
 */
import type { Storage } from '../../../storage/interface.js';
import type { OrganismMembershipRecord } from '../../../storage/types/organisms-federation.js';
import { localAccountOf } from '../../../utils/gaii.js';
import { heldSince } from '../../account/instance.js';
import type { KycSettings } from '../contract.js';

export type KycRole = 'officer' | 'staff' | 'manager' | 'none';

/** When a person was named an officer or staff. A name from before the times were kept: the last write of the settings, at the latest. */
export function namedAt(settings: KycSettings, ghii: string): string | undefined {
  return settings.namedAt?.[ghii] ?? settings.updatedAt;
}

/** Whether a named person's role is in force: an active member, for this membership and this account. */
export async function holdsNamedRole(storage: Storage, settings: KycSettings, ghii: string, member: OrganismMembershipRecord | null): Promise<boolean> {
  if (!member || member.status !== 'active') return false;
  const at = namedAt(settings, ghii);
  const joined = Date.parse(member.joinedAt ?? '');
  const named = Date.parse(at ?? '');
  // An unreadable time shows no change of person, and takes no role away.
  if (Number.isFinite(joined) && Number.isFinite(named) && joined > named) return false;
  return heldSince(storage, ghii, at);
}

/** The role of one person of this node in an organism's customer due diligence. */
export async function kycRoleOf(storage: Storage, org: string, settings: KycSettings, ghii: string): Promise<KycRole> {
  const name = localAccountOf(ghii);
  if (!name) return 'none';
  const member = await storage.getMembership(org, name);
  if (!member || member.status !== 'active') return 'none';
  const listed = settings.officers.includes(ghii) ? 'officer' : settings.staff.includes(ghii) ? 'staff' : null;
  if (listed && await holdsNamedRole(storage, settings, ghii, member)) return listed;
  return member.role === 'creator' || member.role === 'admin' ? 'manager' : 'none';
}

async function withRole(storage: Storage, org: string, settings: KycSettings, names: string[], roles: KycRole[]): Promise<string[]> {
  const out: string[] = [];
  for (const ghii of new Set(names)) if (roles.includes(await kycRoleOf(storage, org, settings, ghii))) out.push(ghii);
  return out;
}

/** The compliance officers whose role is in force: the only ones who may learn of a suspicion. */
export async function officersNow(storage: Storage, org: string, settings: KycSettings): Promise<string[]> {
  return withRole(storage, org, settings, settings.officers, ['officer']);
}

/** The officers and staff whose role is in force: who is told of card work. */
export async function cardPeople(storage: Storage, org: string, settings: KycSettings): Promise<string[]> {
  return withRole(storage, org, settings, [...settings.officers, ...settings.staff], ['officer', 'staff']);
}

/** The named people whose role is not in force, so that an admin can name them again or leave them out. */
export async function lapsedNames(storage: Storage, org: string, settings: KycSettings): Promise<string[]> {
  const held = new Set(await cardPeople(storage, org, settings));
  return [...new Set([...settings.officers, ...settings.staff])].filter(g => !held.has(g));
}
