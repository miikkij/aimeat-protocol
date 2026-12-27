/**
 * @file src/auth/effective-scopes.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A principal's EFFECTIVE permissions: what its token carries AND what its record
 *   allows right now. Scopes for an agent, the operator role for anyone claiming it. Extracted from
 *   auth/middleware.ts when that file passed the 800-line ceiling; both gates there call it.
 * @structure withCurrentScopes(storage, verified) → VerifiedToken (calls withCurrentOperatorRole first)
 *   withCurrentOperatorRole(storage, verified) → VerifiedToken
 *   isOwnerInPerson(auth) → boolean, the account holder in person and nothing acting in their name
 *   heldScopes(auth) → string[], the session's scopes with the owner's role reading written out
 *   callAuthority(auth) → both, for the remote MCP chokepoint
 * @usage req.auth = await withCurrentScopes(storage, verified);
 * @version-history
 *   2026-12-26 -- callAuthority names the app of an app grant, for a grant on a remote MCP server written
 *     for one publisher's app (security review portion 76).
 *   2026-12-25 -- withCurrentScopes narrows an ecosystem app's token to the scopes on its record now, as
 *     for an agent (security review portion 54, F-af09345751).
 *   2026-12-23 -- agentScopesNow(): the list behind agentHoldsWordNow, for the unattended pulse of a
 *     living document (services/living/pulse.ts; security review portion 49).
 *   2026-12-14 -- withCurrentScopes narrows an app grant's token to the grant's scopes now, so a word the
 *     owner takes away from an app is gone from its live token at once, on REST, MCP and the tunnel, as
 *     for an agent (F-eae7806891).
 *   2026-12-14 -- withCurrentScopes notes the words an agent's record holds and its token does not carry
 *     (utils/request-context.ts noteHeldNotOnToken), so a scope refusal tells the agent to renew its
 *     token. After its person pressed Allow, the same token was refused with the same allow address.
 *   2026-12-13 -- agentHoldsWordNow(): whether an agent holds a word now, for a credential the node
 *     verifies itself (a presigned upload URL; f-portionm2-presign-after-revoke).
 *   2026-12-05 -- withCurrentScopes holds an agent an organisation's identity provider connected
 *     (AgentRecord.managedBy) to what the SSO connection's groups give it now (services/sso-record/scopes.ts).
 *   2026-11-26 -- withCurrentScopes drops memory:read-as-owner from an operator service's agent while the
 *     present setting does not grant the entry's private read (services/operator-services/private-read.ts;
 *     operator services review, S5).
 *   2026-11-04 -- The agent and the owner record are read through the request memo
 *     (services/request-memo.ts): the revocation check of the same request already read them, and
 *     the answer is shared. Uncached across requests, as before (codebase analysis 2026-11-03, item C2).
 *   v1.5.0 -- 2026-10-20 -- withCurrentScopes narrows a visitor from another node too: its token's
 *     scopes intersected with what its home peer may grant now (./visitor-peer.ts visitorPeerScopes),
 *     so narrowing a peer's federation_auth_scopes reaches live visitor sessions at once and never
 *     widens one (secaudit 2026-10, federated-visitor-not-bound-to-live-peer).
 *   v1.4.1 -- 2026-10-05 -- isOwnerInPerson moves to utils/gaii.ts and is re-exported here (secaudit 2026-10, C4).
 *   v1.4.0 -- 2026-09-24 -- isOwnerInPerson and callAuthority: a door tells the remote MCP chokepoint
 *     whether the caller is the owner in person, so an app grant, which resolves to its owner's
 *     account, is never taken for them. heldScopes asks isOwnerInPerson, with isForeignPrincipal.
 *   v1.3.0 -- 2026-09-24 -- heldScopes: what a door hands a service that asks the scope question
 *     itself, so the owner in person is not refused for carrying no scopes on their token.
 *   v1.2.1 -- 2026-09-24 -- The federated test is isForeignPrincipal(), the one question.
 *   v1.2.0 -- 2026-09-09 -- withCurrentOperatorRole: the operator role is read from the owner record
 *     on every request whose token claims it, so a revoked operator loses the doors at once.
 *   v1.1.0 -- 2026-09-07 -- The intersection was wrong in one direction, and e2e-profile-tabs
 *     found it rather than the guard tier (that suite is not in the tier). A token carrying `*`
 *     is covered by no concrete list, so `token.filter(covered by record)` emptied it: an agent
 *     whose owner had granted eight named words was refused all eight. intersectScopes() states
 *     the rule from the token's side and collapses a too-broad token scope to the record's
 *     entries under it, so both directions of wildcard work and it still can only remove.
 *   v1.0.0 — 2026-09-06 — Extracted from auth/middleware.ts (max-file-lines).
 */
import type { Storage } from '../storage/interface.js';
import type { VerifiedToken } from './jwt.js';
import { scopeIsCovered, SCOPES_OUTSIDE_WILDCARD, uncoveredScopes } from '../utils/scope-coverage.js';
import { noteHeldNotOnToken } from '../utils/request-context.js';
import { logger } from '../utils/logger.js';
import { isForeignPrincipal, isOwnerInPerson } from '../utils/gaii.js';
import { memoGetAgent, memoGetEcosystemApp, memoGetOwner } from '../services/request/memo.js';
import { visitorPeerScopes } from './visitor-peer.js';
import { madeAfter, tokenIssuedAt } from './credential-age.js';
import { sessionConfig } from './node-auth.js';
import { PRIVATE_READ_WORD } from '../config/operator-services.js';
import { privateReadHolds } from '../services/operator-services/private-read.js';
import { managedScopeCeiling } from '../services/sso-record/scopes.js';

/**
 * The permissions a principal holding `token` has, given that its record currently allows `record`.
 *
 * A PLAIN `token.filter(covered by record)` IS WRONG, and it shipped that way on 2026-09-06 before
 * e2e-profile-tabs found it. A token carrying the wildcard `*` is not covered by any concrete list,
 * so intersecting it against a record holding named scopes produced the EMPTY set: an agent whose
 * owner had granted it eight specific words was refused all eight. `*` means "everything the record
 * allows", and the intersection of everything with a list is the list.
 *
 * So the rule is stated from the token's side, one scope at a time, and it can only ever remove:
 *   - the record covers this token scope → keep it as it is;
 *   - it does not → the token scope is BROADER than the record permits, so it collapses to whichever
 *     of the record's own entries fall under it (none, if the record allows nothing there).
 *
 * Both directions of wildcard therefore work: `*` against `[a, b]` gives `[a, b]`, and `[a, b]`
 * against `*` gives `[a, b]`. The scopes that only an exact grant can confer (SCOPES_OUTSIDE_WILDCARD)
 * are unreachable through a token's `*` here exactly as they are at requireScope, because
 * scopeIsCovered says so in one place for every door.
 */
export function intersectScopes(token: readonly string[], record: readonly string[]): string[] {
  const effective: string[] = [];
  for (const s of token) {
    if (scopeIsCovered(record, s)) {
      if (!effective.includes(s)) effective.push(s);
      continue;
    }
    for (const r of record) {
      if (scopeIsCovered([s], r) && !effective.includes(r)) effective.push(r);
    }
  }
  return effective;
}

/**
 * A JWT's scope list is a snapshot of the moment it was minted. Agent tokens here run long, and a
 * connector holds one for the life of its socket — the node pins it at attach and forwards every
 * tunnelled call with it. So an owner who removed a permission watched it go on being honoured for
 * the rest of that token's life, on every door, with nothing anywhere saying so. Reported from the
 * other direction (a GRANT not arriving) on 2026-09-06; the removal direction is the serious one and
 * nobody had noticed it.
 *
 * INTERSECTION, NEVER UNION, and that is the whole safety of it. A token may be deliberately
 * NARROWER than the record — a scoped PAT, an H-2 app grant, a mint issued for one job — and reading
 * the record as the answer would WIDEN those. Taking the token as the ceiling and the record as the
 * current permission means a word can only ever be taken away here, never added. Adding one still
 * requires a fresh credential, which is what the `scopes_changed` push asks a connector to get.
 *
 * UNCACHED across requests, for the same reason the revocation check beside it is uncached and says
 * so: an owner pressing "remove" means now. Inside one request it shares the revocation check's read
 * of the same record (services/request/memo.ts), so it costs no read of its own.
 */
export async function withCurrentScopes(storage: Storage | null, v: VerifiedToken): Promise<VerifiedToken> {
  v = await withCurrentOperatorRole(storage, v);
  // A visitor from another node: its token's list INTERSECTED with what its home peer may grant a
  // visitor now (./visitor-peer.ts, in memory), so an operator who narrows the peer's
  // federation_auth_scopes narrows every live visitor session at once, and a wider list widens none.
  const peerScopes = visitorPeerScopes(v);
  if (peerScopes) {
    const narrowed = intersectScopes(v.scopes, peerScopes);
    if (narrowed.length === v.scopes.length && narrowed.every((s, i) => s === v.scopes[i])) return v;
    logger.info('effective-scopes: a visitor narrowed to its home peer\'s current scopes', {
      sub: v.sub, homeNode: v.homeNode, token: v.scopes.join(','), peer: peerScopes.join(','), effective: narrowed.join(','),
    });
    return { ...v, scopes: narrowed };
  }
  // An app grant's token minted before the owner narrowed the grant: at most what the grant holds now.
  // The owner narrows a grant on the Access page (PATCH /v1/app-grants/:grantId, DELETE
  // .../read-through) and the app's live token kept the removed word until it expired, while an agent
  // lost the same word at once. One keyed read of the grant per request of an app; the revocation
  // check beside it read the same row. Intersection, so a word is only ever taken away here.
  if (storage && v.app_grant) v = await withCurrentGrantScopes(storage, v);
  // An ecosystem app: at most what its record holds now, so a word the owner takes away at a new
  // approval ends at once and the app does not sign in again.
  if (storage && v.roles.includes('ecosystem')) return withCurrentEcosystemAppScopes(storage, v);
  // Agents only. An owner session bypasses scopes entirely, and an app grant was answered above.
  if (!storage || v.anonymous || !v.roles.includes('agent')) return v;
  if (v.roles.includes('owner') || v.roles.includes('ecosystem')) return v;

  const agent = await memoGetAgent(storage, v.sub).catch((err: unknown) => {
    // Never silently: if this read fails the request proceeds on the token's own scopes, which is
    // the pre-2026-09-06 behaviour, and an operator has to be able to see that it happened.
    logger.warn('effective-scopes: the agent record could not be read; proceeding on the token\'s own scopes', { sub: v.sub, error: String(err) });
    return null;
  });
  // A missing record is a real anomaly and it is NOT quietly turned into "no permissions": the route
  // layer answers it with agentNotFound(), which tells the operator what actually happened. Zeroing
  // the scopes here would replace that with a scope refusal naming the wrong cause.
  if (!agent) return v;

  const current = agent.defaultScopes ?? [];
  // What the record holds and this token does not carry: a refusal for one of these words tells the
  // agent to renew its token rather than send its person to allow it again (services/permission-ask.ts).
  // Not for an agent an organisation's identity provider connected: its token is narrower on purpose
  // and is renewed with a new assertion, not POST /v1/auth/refresh.
  if (!agent.managedBy) {
    const notOnToken = uncoveredScopes(v.scopes, current);
    if (notOnToken.length > 0) noteHeldNotOnToken({ principal: v.sub, words: notOnToken, renewable: v.via !== 'pat' });
  }
  let effective = intersectScopes(v.scopes, current);
  // An operator service's agent: the private read an entry gave counts only while the present setting
  // grants it (services/operator-services/private-read.ts, S5). Asked only when the word is held.
  const config = sessionConfig();
  if (config &&effective.includes(PRIVATE_READ_WORD) && !(await privateReadHolds(storage, config, agent))) {
    effective = effective.filter((s) => s !== PRIVATE_READ_WORD);
  }
  // An agent an organisation's identity provider connected: at most what the connection's groups
  // give it right now, whichever credential this is and whatever the agent's own list was widened to
  // (services/sso-record/scopes.ts). Without the node's config nothing is given.
  if (agent.managedBy) {
    effective = intersectScopes(effective, config ? await managedScopeCeiling(storage, config, agent) : []);
  }
  if (effective.length === v.scopes.length && effective.every((s, i) => s === v.scopes[i])) return v;
  logger.info('effective-scopes: narrowed to the agent record', {
    sub: v.sub, token: v.scopes.join(','), record: current.join(','), effective: effective.join(','),
  });
  return { ...v, scopes: effective };
}

/**
 * An app grant token's scopes intersected with the grant's scopes now, for a token minted before the
 * owner last narrowed the grant by hand (`scopesFixedAt`: PATCH /v1/app-grants/:grantId, DELETE
 * .../read-through). A consent given again replaces the grant's list without that stamp, and a token
 * minted before it keeps what it was minted with, as before. A grant that cannot be read leaves the
 * token as it is, logged, as an unreadable agent record does: the revocation check has already
 * answered for a grant that is gone or revoked.
 */
async function withCurrentGrantScopes(storage: Storage, v: VerifiedToken): Promise<VerifiedToken> {
  const grant = await Promise.resolve().then(() => storage.getAppGrant(v.app_grant as string)).catch((err: unknown) => {
    logger.warn('effective-scopes: the app grant could not be read; proceeding on the token\'s own scopes', { sub: v.sub, grant: v.app_grant, error: String(err) });
    return null;
  });
  if (!grant || !madeAfter(grant.scopesFixedAt, tokenIssuedAt(v))) return v;
  const effective = intersectScopes(v.scopes, grant.scopes ?? []);
  if (effective.length === v.scopes.length && effective.every((s, i) => s === v.scopes[i])) return v;
  logger.info('effective-scopes: an app grant token narrowed to the grant', {
    sub: v.sub, grant: v.app_grant, token: v.scopes.join(','), effective: effective.join(','),
  });
  return { ...v, scopes: effective };
}

/**
 * An ecosystem app token's scopes intersected with the scopes on the app's record now. An app whose
 * record is gone or cannot be read keeps the token's own list, logged when the read failed: the
 * revocation check (credential-revoked.ts ecosystemAppGone) answers for an app that is not there.
 */
async function withCurrentEcosystemAppScopes(storage: Storage, v: VerifiedToken): Promise<VerifiedToken> {
  const app = await memoGetEcosystemApp(storage, v.sub).catch((err: unknown) => {
    logger.warn('effective-scopes: the ecosystem app record could not be read; proceeding on the token\'s own scopes', { sub: v.sub, error: String(err) });
    return null;
  });
  if (!app) return v;
  const effective = intersectScopes(v.scopes, app.scopes ?? []);
  if (effective.length === v.scopes.length && effective.every((s, i) => s === v.scopes[i])) return v;
  logger.info('effective-scopes: an ecosystem app token narrowed to the app record', {
    sub: v.sub, token: v.scopes.join(','), record: (app.scopes ?? []).join(','), effective: effective.join(','),
  });
  return { ...v, scopes: effective };
}

/**
 * The operator role is the one word on a token that reaches across accounts, and it was the one
 * word read from the token alone: POST /v1/admin/roles/revoke rewrote the owner record and the
 * revoked operator's JWT went on opening every admin door until its own exp (found 2026-09-08 by
 * e2e-admin-doors-2). The role is read from the owner record on every request whose token claims
 * it, which is one keyed read on operator traffic and none on anything else. A token can only LOSE
 * the role here, never gain it: granting still takes a fresh credential, the way a scope does.
 *
 * Federated and anonymous principals are left alone: their `owner` names nobody in this table.
 * A missing owner record is left alone too, for the reason withCurrentScopes gives: the route layer
 * names that anomaly better than a silent demotion would.
 */
export async function withCurrentOperatorRole(storage: Storage | null, v: VerifiedToken): Promise<VerifiedToken> {
  if (!storage || v.anonymous || isForeignPrincipal(v) || !v.owner || !v.roles.includes('operator')) return v;
  const owner = await memoGetOwner(storage, v.owner).catch((err: unknown) => {
    logger.warn('effective-scopes: the owner record could not be read; proceeding on the token\'s own roles', { owner: v.owner, error: String(err) });
    return null;
  });
  if (!owner || owner.roles.includes('operator')) return v;
  logger.info('effective-scopes: the operator role was revoked; the token no longer carries it', { sub: v.sub, owner: v.owner });
  return { ...v, roles: v.roles.filter(r => r !== 'operator') };
}

// isOwnerInPerson moved to utils/gaii.ts beside isForeignPrincipal, so a service asks it without
// reaching into auth/ (secaudit 2026-10, C4). Re-exported so every existing import resolves here.
export { isOwnerInPerson };

/**
 * Every scope this session holds, as a list a service can ask scopeIsCovered() about.
 *
 * requireScope admits the account holder in person on the ROLE, and their token carries no scopes
 * at all, so a service handed only `auth.scopes` would refuse the one person every door admits. The
 * owner in person is written here as every word — the wildcard and each word no wildcard carries —
 * which is what that role reading means; everybody else holds what their token says, already
 * narrowed to their record by withCurrentScopes.
 */
export function heldScopes(
  auth: { roles: string[]; scopes?: string[]; federated?: boolean },
): string[] {
  return isOwnerInPerson(auth) ? ['*', ...SCOPES_OUTSIDE_WILDCARD] : [...(auth.scopes ?? [])];
}

/**
 * What a call may do on the strength of the HTTP session that makes it, for a service that asks
 * the question itself (the remote MCP chokepoint): whether the caller is the account holder in
 * person, and every scope it holds. One helper, so no door can answer one half and forget the other.
 * For an app under a grant it also says which app (`publisher/filename`): its caller name holds no
 * publisher, and a grant on a remote server may name one (services/mcp-client/grants.ts).
 */
export function callAuthority(
  auth: { roles: string[]; scopes?: string[]; federated?: boolean; app?: string },
): { ownerInPerson: boolean; scopes: string[]; app?: string } {
  return {
    ownerInPerson: isOwnerInPerson(auth), scopes: heldScopes(auth),
    ...(auth.app && auth.roles.includes('app') ? { app: auth.app } : {}),
  };
}

/**
 * Does the agent `gaii` hold one of `words` now? Its record's list as every agent request reads it
 * (withCurrentScopes: the record, an operator service's private read, an organisation's ceiling), for
 * a credential the node verifies itself, such as a presigned upload URL (services/upload/principal.ts).
 * False when no agent record exists.
 */
export async function agentHoldsWordNow(storage: Storage, gaii: string, words: readonly string[]): Promise<boolean> {
  const now = await agentScopesNow(storage, gaii);
  return words.some((w) => scopeIsCovered(now, w));
}

/** The permissions the agent `gaii` holds now, by the same reading; none when no agent record exists. */
export async function agentScopesNow(storage: Storage, gaii: string): Promise<string[]> {
  const agent = await storage.getAgent(gaii);
  if (!agent) return [];
  const now = await withCurrentScopes(storage, {
    sub: gaii, owner: agent.owner, node: '', roles: ['agent'], exp: 0, scopes: agent.defaultScopes ?? [],
  });
  return now.scopes ?? [];
}
