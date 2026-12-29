/**
 * @file src/services/organism/operations/privacy.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Member-roster visibility for organisms — THE one policy every surface consults
 *   (REST detail/list/members, MCP organism_get/_members). An organism's `memberVisibility`
 *   decides who may see the roster: 'public' (anyone, deliberate opt-in), 'authenticated'
 *   (any signed-in caller — the DEFAULT when unset, so the anonymous internet never sees
 *   rosters), 'members' (active members), 'admins' (creator/admins). Creator + admins stay
 *   visible at every tier (accountability — someone answerable must always be identifiable),
 *   the caller always sees their own row, and operators/creator/admins always see everything
 *   (the "who can touch this organism must be enumerable" audit principle, kept for the people
 *   who govern it). This is ROSTER privacy only: content attribution (comments, versions,
 *   activity) is deliberately out of scope — writers are visible; read-only members are not.
 * @structure memberVisibilityOf, canSeeMembers, rosterAgentsFor, writesPastAppRules, redactOrganism,
 *   accountabilityRows, organismsSeenBy
 * @usage
 *   const canSee = await canSeeMembers(storage, organism, await rosterCallerFromAuth(storage, req.auth));
 *   res.json({ organism: redactOrganism(organism, canSee), members_hidden: !canSee });
 *   res.json({ organisms: await organismsSeenBy(storage, organisms, req.auth) });
 * @version-history
 *   2026-12-29 — The holder of a computer's connection is left out (security reading of consumer accounts phase 9).
 *   2026-12-26 — organismsSeenBy: the member-list rule for a whole list, moved from GET /v1/organisms, so the
 *     page answers that carry the caller's organisms ask it too (security review portion 73, F-924d222497).
 *   v1.4.0 — 2026-12-15 — accountabilityRows: the rows a hidden roster still shows, one rule for GET
 *     /v1/organisms/:id/members, aimeat_organism_get, aimeat_organism_members and the organism resource.
 *     The MCP copies had fewer terms than the route (an owner or admin on the organism's lists whose
 *     membership role says otherwise); today the role and the lists agree, so no answer changes
 *     (coherence remark 12, security review M16).
 *   v1.3.0 — 2026-11-19 — writesPastAppRules: whether an admitted agent's grant covers organism:direct,
 *     shown beside it on the member list.
 *   v1.2.0 — 2026-11-13 — rosterAgentsFor: the agents a roster names, for the members route and
 *     aimeat_organism_members alike; a hidden roster names none (structure programme 2026-11, unit 7).
 *   v1.1.1 — 2026-10-21 — rosterCallerFromAuth asks isAnonymousPrincipal, so the minted anonymous token
 *     reads rosters as the anonymous internet (secaudit 2026-10, anonymous-claim-not-signed).
 *   v1.1.0 — 2026-10-05 — Operator checks ask isOperatorCaller/operatorOverride: the operator's agent holding operator:admin passes as on MCP, and a pass in another person's account writes the operator trail (secaudit 2026-10, C2). rosterCallerFromAuth is async and takes the storage.
 *   v1.0.0 — 2026-07-03 — Initial (privacy fix: rosters were world-readable via detail/list/members).
 */
import type { Storage, OrganismRecord, AgentRecord } from '../../../storage/interface.js';
import { isOrganismOwner } from '../../place/owners.js';
import { agentBarred } from '../../place/agent-access.js';
import { DIRECT_WRITE_SCOPE } from '../../place/fenced-space.js';
import { scopeIsCovered } from '../../../utils/scope-coverage.js';
import { isOperatorCaller, type OperatorAuth } from '../../operator/override.js';
import { isAnonymousPrincipal } from '../../../auth/anonymous-principal.js';
import { withoutAnchors } from '../../agent-record/anchor.js';

export type MemberVisibility = NonNullable<OrganismRecord['memberVisibility']>;

/** The effective tier — records that predate the field get 'authenticated' (the privacy-fix default). */
export function memberVisibilityOf(organism: OrganismRecord): MemberVisibility {
  return organism.memberVisibility ?? 'authenticated';
}

export const MEMBER_VISIBILITY_VALUES: MemberVisibility[] = ['public', 'authenticated', 'members', 'admins'];

export interface RosterCaller {
  /** Bare owner name of the caller (undefined = anonymous). */
  ownerName?: string;
  isOperator?: boolean;
  /** True for the shared anonymous identity (anonymous mode). It has an `owner` string but is NOT a
   *  real signed-in principal, so the roster gate must treat it as anonymous — otherwise the
   *  'authenticated' tier would still expose rosters to the anonymous internet, voiding the fix. */
  isAnonymous?: boolean;
}

/** Build a RosterCaller from an Express `req.auth`. The one place that maps the anonymous-mode
 *  shared identity to "not a real principal", so every surface treats the anon internet uniformly.
 *  `isOperator` is isOperatorCaller's answer, the question the MCP tools ask: the operator in person,
 *  or the operator's agent holding operator:admin. A roster read writes no operator trail. */
export async function rosterCallerFromAuth(storage: Storage, auth?: OperatorAuth | null): Promise<RosterCaller> {
  const isAnon = isAnonymousPrincipal(auth);
  return {
    ownerName: isAnon ? undefined : auth?.owner,
    isOperator: !isAnon && await isOperatorCaller(storage, auth),
    isAnonymous: isAnon,
  };
}

/** May this caller see the organism's member roster? Creator/admins/operator always may. */
export async function canSeeMembers(storage: Storage, organism: OrganismRecord, caller: RosterCaller): Promise<boolean> {
  if (caller.isOperator) return true;
  const owner = caller.isAnonymous ? undefined : caller.ownerName;
  if (owner && (isOrganismOwner(organism, owner) || organism.admins.includes(owner))) return true;
  switch (memberVisibilityOf(organism)) {
    case 'public': return true;
    case 'authenticated': return !!owner;
    case 'members': {
      if (!owner) return false;
      const membership = await storage.getMembership(organism.id, owner);
      return !!membership && membership.status === 'active';
    }
    case 'admins': return false;   // creator/admins/operator already returned above
  }
}

/**
 * The agents a member roster names for each member account, or null when this caller is shown none.
 * GET /v1/organisms/:id/members and aimeat_organism_members both ask here.
 *
 * WHO IS SHOWN THEM. A caller who sees the roster (`canSeeRoster`, canSeeMembers' answer) and is an
 * active member, or the operator. A hidden roster hides the agents too, the accountability rows'
 * included: until 2026-11-13 the MCP tool named the creator's and the admins' agents to a member the
 * roster is hidden from, which the route never did (structure programme 2026-11, unit 7).
 * WHICH AGENTS. Only those the organism admits (agentAccess): the others cannot act there. Never the holder
 * of a computer's connection, which does no work there and whose name would tell what computer a member has.
 */
export async function rosterAgentsFor(
  storage: Storage, organism: OrganismRecord, caller: RosterCaller, canSeeRoster: boolean, ownerNames: string[],
): Promise<Map<string, AgentRecord[]> | null> {
  if (!canSeeRoster) return null;
  if (!caller.isOperator) {
    const owner = caller.isAnonymous ? undefined : caller.ownerName;
    const membership = owner ? await storage.getMembership(organism.id, owner) : null;
    if (membership?.status !== 'active') return null;
  }
  const names = [...new Set(ownerNames)];
  const batched = await storage.getAgentsByOwners(names);
  return new Map(names.map(n => [n, withoutAnchors(batched[n] ?? []).filter(a => !agentBarred(organism, a.gaii))]));
}

/**
 * Does this admitted agent's grant let it write an app's fenced spaces directly, past the app's own
 * tools (`organism:direct`, or a wider word that covers it: `organism:*`, `*`)? Shown beside each
 * agent on the member list (`writes_past_app_rules`), REST and MCP alike. A shared app on 2026-11-13
 * fenced its spaces, one member's agent still wrote past the fence, and nobody could see why: its
 * owner had given it that permission. The grant is read (AgentRecord.defaultScopes, what a token is
 * minted from); a session narrowed below it is fenced, so the answer says what the agent MAY do.
 */
export function writesPastAppRules(agent: Pick<AgentRecord, 'defaultScopes'>): boolean {
  return scopeIsCovered(agent.defaultScopes ?? [], DIRECT_WRITE_SCOPE);
}

/**
 * The rows a roster the caller may not see still shows (accountability): every creator and admin, by
 * membership role or on the organism's owners and admins lists, and the caller's own row. `ownerName`
 * is the caller's bare account name, or null for a caller with none.
 */
export function accountabilityRows<T extends { role: string; ghii: string }>(organism: OrganismRecord, members: T[], ownerName: string | null | undefined): T[] {
  return members.filter(m => m.role === 'creator' || m.role === 'admin'
    || isOrganismOwner(organism, m.ghii) || (organism.admins ?? []).includes(m.ghii)
    || (!!ownerName && m.ghii === ownerName));
}

/** The organism record with the roster fields redacted when the caller may not see them.
 *  Creator + admins stay (accountability); members[] + agentGaiis[] are emptied. */
export function redactOrganism<T extends OrganismRecord>(organism: T, canSee: boolean): T {
  if (canSee) return organism;
  return { ...organism, members: [], agentGaiis: [] };
}

/**
 * A list of organism records as this caller may see them: the roster is emptied where canSeeMembers
 * says no, `member_count` is the true size (a count is not an identity) and `members_hidden` says
 * which of the two an empty roster is. Every endpoint that answers whole organism records in a list
 * calls this.
 */
export async function organismsSeenBy<T extends OrganismRecord>(
  storage: Storage, organisms: T[], auth?: OperatorAuth | null,
): Promise<Array<T & { member_count: number; members_hidden: boolean }>> {
  const caller = await rosterCallerFromAuth(storage, auth);
  return Promise.all(organisms.map(async (o) => {
    const canSee = await canSeeMembers(storage, o, caller);
    return { ...redactOrganism(o, canSee), member_count: o.members.length, members_hidden: !canSee };
  }));
}
