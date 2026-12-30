/**
 * @file src/services/secret-shares/internal/access.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who may do what with one secret share, decided in one place for every route and tool:
 *   manage it (read its events, revoke it), pick it up, or fill it (a request). The answer is about
 *   the caller as CallerContext gives it, never about a name from the request body.
 *
 *   A PERSON AND THEIR AGENTS. An agent acts in its owner's name and qualifies through its owner:
 *   the maker's agent manages its owner's share, and a named person's agent picks up only when the
 *   maker allowed agents (`recipients.agents`). Every agent also needs the word secrets:share; the
 *   account holder in person needs no word.
 *
 *   AN ORGANISM'S VAULT. A share that names an organism is managed by its maker and by that
 *   organism's creator and admins. Its members pick it up only when the maker chose
 *   `recipients.organism`.
 *
 *   AN ORGANISM THAT ADMITS ONLY LISTED AGENTS (agentAccess 'listed', services/place/agent-access.ts)
 *   treats every other agent as a non-member here too: it makes no share in the vault, gets no role
 *   from its owner's membership and does not see the organism's shares in its list. The REST routes
 *   are at /v1/secret-shares, outside the /v1/organisms/:id guard, and the MCP tools name the organism
 *   `organism`, so this service is where both decide. The maker's own rights do not come from the
 *   membership and stay.
 * @structure SECRETS_SHARE_SCOPE · ShareRole · shareRolesOf · scopeRefusal · organismRefusal · admittedMemberships
 * @version-history
 *   2026-12-30 — makerDeactivated: the code and the deposit link of a personal share whose maker's account is
 *     deactivated (security review portion 98).
 *   2026-12-25 — organismRefusal names an organism only to an account that has a relation to it
 *     (place/known-to.ts; consumer accounts phase 1, row 7).
 *   v1.1.0 — 2026-12-15 — An agent the organism does not admit has no organism role: organismRefusal()
 *     for a share made in the vault, shareRolesOf and admittedMemberships for reading, managing and
 *     picking up (security review M15, F-eb86ccc3b2).
 *   v1.0.0 — 2026-11-14 — Initial (wish-holvi-salaisuuksien-talletus-jako-ja-nouto-ihmisille-ja-agen).
 */
import type { Storage, OrganismMembershipRecord } from '../../../storage/interface.js';
import type { SecretShareMember, SecretShareRecord } from '../../../storage/types/secret-shares.js';
import type { CallerContext } from '../../caller-context.js';
import { principalKindOf } from '../../caller-facts.js';
import { SECRETS_SHARE_SCOPE } from '../../../utils/scope-coverage.js';
import { agentBarredMessage, barredAgentFor } from '../../place/agent-access.js';
import { barredKnownAgent } from '../../place/known-to.js';
import { deactivatedSince } from '../../account/deactivated.js';
import { refuse, type ShareRefusal } from '../rules.js';

export { SECRETS_SHARE_SCOPE };

export interface ShareRoles {
  /** Read events, revoke. The maker (and their agents), or the organism's creator and admins. */
  manage: boolean;
  /** May pick it up as a named person, an organism member, or their agent. A code holder is decided at pickup. */
  pickup: boolean;
  /** May fill it: a waiting request naming this person as a depositor. */
  deposit: boolean;
  /** How the pickup right was reached, for the event. */
  via: 'named' | 'organism' | null;
  /** The caller is an agent (or an app), not a person. */
  agent: boolean;
}

/** An agent (or an app grant) without secrets:share is refused; a person in person needs no word. */
export function scopeRefusal(caller: CallerContext): ShareRefusal | null {
  if (caller.has(SECRETS_SHARE_SCOPE)) return null;
  return refuse(403, 'SCOPE_DENIED', `This needs the permission ${SECRETS_SHARE_SCOPE}: making, filling and picking up secret shares in the owner's name. The owner grants it on the Agents page.`);
}

export async function shareRolesOf(
  storage: Storage, caller: CallerContext, share: SecretShareRecord, members: SecretShareMember[],
): Promise<ShareRoles> {
  const agent = principalKindOf(caller.principal) !== 'person' || !caller.isPerson;
  const owner = caller.ownerGhii;
  let manage = share.ownerGhii === owner;
  let organismRole: string | null = null;
  if (share.organismId && !(await barredAgentFor(storage, share.organismId, caller.principal))) {
    const m = await storage.getMembership(share.organismId, caller.owner);
    organismRole = m && m.status === 'active' ? m.role : null;
    if (organismRole === 'creator' || organismRole === 'admin') manage = true;
  }
  const named = members.some(m => m.role === 'pickup' && m.ghii === owner);
  const asMember = share.recipients.organism && organismRole !== null;
  let via: ShareRoles['via'] = named ? 'named' : asMember ? 'organism' : null;
  // An agent picks up only when the maker allowed agents; the maker's own agent does not need it to
  // manage, but it needs it to pick up like anyone else.
  if (agent && !share.recipients.agents) via = null;
  const deposit = share.kind === 'request' && share.status === 'waiting'
    && members.some(m => m.role === 'deposit' && m.ghii === owner);
  return { manage, pickup: via !== null, deposit, via, agent };
}

/**
 * A personal share's pickup code and deposit link are refused while its maker's account is deactivated, and
 * work again once it is active (account/deactivated.ts: a credential that carries no session). A share in an
 * organism's vault belongs to the organism and goes on (Jouni, 2026-12-30). Asked only after the code or the
 * token matched, so a wrong one learns nothing about the account.
 */
export async function makerDeactivated(storage: Storage, share: SecretShareRecord): Promise<ShareRefusal | null> {
  if (share.organismId || !(await deactivatedSince(storage, share.ownerGhii))) return null;
  return refuse(403, 'MAKER_ACCOUNT_DISABLED', 'The account of the person who made this is deactivated, so its code and its link do not work now. Nothing was removed: they work again when the account is active.');
}

/** Refuse a share in the vault of an organism that does not admit this agent, as /v1/organisms/:id does. */
export async function organismRefusal(storage: Storage, caller: CallerContext, organismId: string): Promise<ShareRefusal | null> {
  // An account with no relation to the organism passes here and meets the membership check behind it.
  const barred = await barredKnownAgent(storage, organismId, { principal: caller.principal, owner: caller.owner });
  return barred ? refuse(403, 'AGENT_NOT_ADMITTED', agentBarredMessage(barred, caller.principal)) : null;
}

/** The caller's memberships, less the organisms that do not admit this agent. A person keeps every one. */
export async function admittedMemberships<T extends Pick<OrganismMembershipRecord, 'organismId'>>(
  storage: Storage, caller: CallerContext, memberships: T[],
): Promise<T[]> {
  const barred = await Promise.all(memberships.map(m => barredAgentFor(storage, m.organismId, caller.principal)));
  return memberships.filter((_, i) => !barred[i]);
}
