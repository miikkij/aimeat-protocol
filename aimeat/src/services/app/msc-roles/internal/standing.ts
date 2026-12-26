/**
 * @file src/services/app/msc-roles/internal/standing.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whether a role grant of an app still stands, decided when it is read, never by a job
 *   that must run. A grant stands while its subject still belongs to the app:
 *   - an app bound to an organism: a person who is an owner of the organism, or an active member who
 *     joined before the grant was made. A person who left, was banned, or left and came back holds
 *     none of the grants made before: coming back starts a new membership (its `joinedAt` is the day
 *     they came back), so the old grants have lapsed and a manager gives them again. The same holds
 *     for a new account that later takes a removed person's name.
 *   - a personal app: the app's owner only.
 *   - a group: the group's members now (services/organism/groups.ts answers only active members), so
 *     a person leaving the group loses its roles at once.
 *   - an agent: while its owner stands as above, under the same date rule, and the agent exists and
 *     was made before the grant (an agent deleted and made again under the same name holds none).
 *   A grant that no longer stands gives nothing in a claim, is shown with its reason in the status,
 *   and the next change of the record drops it.
 * @structure AppPeople · PersonStanding · appPeopleOf · personStanding · madeBefore · standsFor · lapseOf · groupMembers
 * @usage const people = await appPeopleOf(storage, app); const s = await personStanding(storage, people, 'bob');
 * @version-history
 *   2026-12-20 — An agent made again after a grant holds none of it (madeBefore; change-prover run).
 *   v1.0.0 — 2026-12-20 — Initial (wish-aimeat-henkil-n-roolit-msc-palveluissa-sovelluskohtaisesti-j).
 */
import type { AimeatConfig } from '../../../../config.js';
import type { Storage, OrganismRecord } from '../../../../storage/interface.js';
import type { AppIdentityRow } from '../../../../storage/types/app-identity.js';
import { organismOwners } from '../../../place/owners.js';
import { groupMembersNow, storedGroupIds } from '../../../organism/groups.js';
import { localAccountOf, parseGAII } from '../../../../utils/gaii.js';
import type { MscRoleGrant } from '../records.js';

type Deps = { storage: Storage; config: AimeatConfig };

/** Who the app's roles can be given to: its owner and, when it is bound, its organism. */
export interface AppPeople {
  ownerAccount: string;
  organism: OrganismRecord | null;
}

export type PersonStanding = { stands: true; since: string | null } | { stands: false; reason: 'not_member' | 'not_owner' };

/** The app's owner (bare account name) and its organism, when it is bound to one that still exists. */
export async function appPeopleOf(storage: Storage, app: Pick<AppIdentityRow, 'ownerGhii' | 'organismId'>): Promise<AppPeople> {
  const organism = app.organismId ? await storage.getOrganism(app.organismId) : null;
  return { ownerAccount: (localAccountOf(app.ownerGhii) ?? '').toLowerCase(), organism };
}

/** Whether `account` (a bare account name of this node) belongs to the app, and since when. */
export async function personStanding(storage: Storage, people: AppPeople, account: string): Promise<PersonStanding> {
  const name = account.toLowerCase();
  const org = people.organism;
  if (!org) return name === people.ownerAccount ? { stands: true, since: null } : { stands: false, reason: 'not_owner' };
  if (organismOwners(org).some(o => o.toLowerCase() === name)) return { stands: true, since: null };
  const listed = [...(org.admins ?? []), ...(org.members ?? [])].find(m => m.toLowerCase() === name) ?? account;
  const m = await storage.getMembership(org.id, listed);
  return m?.status === 'active' ? { stands: true, since: m.joinedAt ?? null } : { stands: false, reason: 'not_member' };
}

/**
 * Whether something that began at `since` (a membership, an agent) began before the grant made at
 * `at`. An unreadable time does not take a grant away.
 */
export function madeBefore(since: string | null | undefined, at: string): boolean {
  if (!since) return true;
  const s = Date.parse(since);
  const made = Date.parse(at);
  return !Number.isFinite(s) || !Number.isFinite(made) || s <= made;
}

/** Whether a grant made at `at` is covered by the standing: it stands, and the membership began before the grant. */
export function standsFor(s: PersonStanding, at: string): boolean {
  return s.stands && madeBefore(s.since, at);
}

/**
 * Why a grant no longer stands, or null while it does. For the status and for the drop on write;
 * a claim asks the same questions for its one caller (claim.ts).
 */
export async function lapseOf(deps: Deps, people: AppPeople, g: MscRoleGrant, nodeId: string): Promise<string | null> {
  if (g.subject.kind === 'group') {
    if (!people.organism) return 'the app belongs to no organism';
    return (await storedGroupIds(deps.storage, people.organism.id)).has(g.subject.id) ? null : 'the organism has no such group';
  }
  let account = g.subject.id;
  if (g.subject.kind === 'agent') {
    const owner = parseGAII(g.subject.id)?.node === nodeId ? localAccountOf(g.subject.id) : null;
    if (!owner) return 'not an agent of this node';
    const agent = await deps.storage.getAgent(g.subject.id);
    if (!agent) return 'the agent is gone';
    if (!madeBefore(agent.createdAt, g.at)) return 'the agent was made again after the grant';
    account = owner;
  }
  const s = await personStanding(deps.storage, people, account);
  if (!s.stands) return s.reason === 'not_owner' ? 'not the owner of this personal app' : 'not a member of the organism';
  return standsFor(s, g.at) ? null : 'left the organism after the grant was made';
}

/** The account names of a group's members now, lower case. */
export async function groupMembers(deps: Deps, people: AppPeople, groupId: string): Promise<Set<string>> {
  if (!people.organism) return new Set();
  return new Set((await groupMembersNow(deps, people.organism.id, groupId)).map(a => a.toLowerCase()));
}
