/**
 * @file src/services/sso/ema/grant.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The jwt-bearer grant of the MCP token endpoint (RFC 7523) for an Identity Assertion
 *   JWT Authorization Grant: an AI program presents an assertion its organisation's identity provider
 *   signed, and gets an MCP access token for that person's account without the person's approval
 *   step (MCP Enterprise-Managed Authorization, revision 2026-07-28). mcp/oauth-jwt-bearer.ts is the
 *   HTTP shape; everything decided is here.
 *
 *   THE ORDER. Nothing is written before the assertion is valid, and the assertion is spent before
 *   anything is done on its strength.
 *     1. The grant is live: sso.enabled and mcp.enterprise_managed_auth (else unsupported_grant_type).
 *     2. A limit per network address, before any parsing or key read.
 *     3. Client authentication: a client registered here with a secret, and the secret matches
 *        (invalid_client). A public client and a Client ID Metadata Document client are refused: the
 *        grant has no user step, so the client is the only party that proves itself on the request
 *        (the draft, 9.1; revision 06 makes it a MUST when the assertion is not key-bound). Then the
 *        operator's list of approved programs (agents.approved_clients; invalid_grant with reason
 *        CLIENT_NOT_APPROVED), and a limit per client.
 *     4. The assertion is validated (services/sso/ema/internal/assertion.ts; a limit per issuer inside it).
 *     5. The assertion's `jti` is spent, in one storage statement (services/request/assertion-spend.ts), so
 *        of two requests carrying one assertion exactly one goes on. Spent before the account is
 *        read: a valid assertion that fails a later step is used up as well.
 *     6. The subject is an account of the assertion's connection, and the account is not
 *        deactivated and has its home on this node (access_denied).
 *     7. The groups claim selects the permission sets (services/sso-record/scopes.ts). No listed group:
 *        access_denied.
 *     8. The agent: found by its name under the account when this connection made it, otherwise
 *        made now, marked `managedBy`, with the groups' permissions as its list. An agent the person
 *        made themselves is never taken over.
 *     9. The token: the same shape the authorization_code grant mints (subject the agent, role
 *        `agent` and no other, the MCP endpoint as audience), with the groups' permissions
 *        intersected with the agent's own list and with the assertion's `scope` claim when it has
 *        one. No refresh token (the draft, 4.4.3): the client asks its identity provider for a new
 *        assertion.
 *
 *   WHAT THE CLIENT IS TOLD. `invalid_grant` for every failed check of the assertion, with one
 *   sentence that names none of them; `access_denied` when the assertion is valid and this server
 *   does not let that person connect this way, again with one sentence. The reason is in this node's
 *   log for the operator.
 * @structure JWT_BEARER_GRANT · EmaDeps · EmaRequest · EmaResult · exchangeIdJag
 * @usage
 *   const r = await exchangeIdJag({ config, storage, namesResource }, { assertion, clientId, clientSecret, ip });
 *   res.status(r.ok ? 200 : r.status).json(r.ok ? r.body : { error: r.error, error_description: r.description });
 * @version-history
 *   2026-12-27 — An exchange that would make an agent past the account's number of them is refused (consumer accounts phase 6).
 *   2026-12-25 — A new agent is stored while its account stands (account/late-write.ts; security review
 *     portion 58, F-041e263869).
 *   2026-12-25 — An account whose home is another node gets no token (access_denied) and no agent, as at
 *     every other sign-in (services/owner/sign-in-refusal.ts; security review portion 53, C2).
 *   2026-12-22 — A new agent waits until a removed one of the name is cleared; the exchange is refused
 *     until then (services/agent/free-name.ts; security review portion 31, round 11).
 *   v1.2.0 — 2026-12-15 — The per-issuer limit counts only statements whose signature verified against
 *     the issuer's keys; a request that cannot sign for the issuer counts only against its address and
 *     its client (F-fbf30a75a0). The connection's identity keys come from services/sso/identity-keys.ts
 *     (coherence R11).
 *   v1.1.0 — 2026-12-06 — The operator's list of approved programs is asked after client
 *     authentication (EmaRequest.programRefusal): the grant gave a token to a program the other
 *     grants refuse.
 *   v1.0.0 — 2026-12-05 — Initial (wish-yrityksen-tunnistuspalvelu-p-tt-mcp-p-syst).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage, GHIIRecord, OAuthClientRecord } from '../../../storage/interface.js';
import type { AgentRecord } from '../../../storage/types/identity.js';
import { issueJWT } from '../../../auth/jwt.js';
import { generateKeyPair } from '../../../auth/keypair.js';
import { ownerRefuses } from '../../../auth/credential-age.js';
import { intersectScopes } from '../../../auth/effective-scopes.js';
import { signInHomeOf } from '../../owner/sign-in-refusal.js';
import { buildGAII, isValidAgentName } from '../../../utils/gaii.js';
import { mcpResourceOf } from '../../../utils/mcp-resource.js';
import { logger } from '../../../utils/logger.js';
import { fireHook } from '../../../utils/fire-hook.js';
import { executeHooks } from '../../hooks/hooks.js';
import { rateBuckets } from '../../rate-buckets.js';
import { spendAssertionIdentity } from '../../request/assertion-spend.js';
import { recordAccountEvent } from '../../account/events.js';
import { notify } from '../../notify.js';
import { emitChange } from '../../event-bus.js';
import { agentListingTags } from '../../content-defaults.js';
import { newAgentClearance } from '../../agent/clearance.js';
import { serviceNameRefusal } from '../../operator-services-record/service-key.js';
import { agentPageUrl } from '../../permission-ask.js';
import { verifyIdJag, MAX_ASSERTION_CHARS, type IdJagClaims, type IdJagTrust } from './internal/assertion.js';
import { issuerKeys } from './internal/jwks.js';
import { groupCeiling } from '../../sso-record/scopes.js';
import { mcpAccessLive } from '../../sso-record/trust.js';
import { samlKey, scimExternalKey, scimUserKey } from '../identity-keys.js';
import { removedNameRefusal } from '../../agent/free-name.js';
import { accountsNow } from '../../account/late-write.js';
import { agentLimitRefusal, storeNewAgent } from '../../agent/agent-limit.js';
import { trimOf, trimEndOf } from '../../../utils/trim-end.js';

/** The grant type an ID-JAG is redeemed with (RFC 7523). */
export const JWT_BEARER_GRANT = 'urn:ietf:params:oauth:grant-type:jwt-bearer';

/** The seconds a spent `jti` is kept past the assertion's `exp`: the clock skew the validation allows. */
const SPEND_KEPT_PAST_EXP_SEC = 60;
const WINDOW_MS = 60_000;
/** Requests per minute: per network address, per authenticated client, per trusted issuer. */
const MAX_PER_ADDRESS = 60;
const MAX_PER_CLIENT = 60;
const MAX_PER_ISSUER = 600;
const MAX_GROUP_VALUES = 500;
const MAX_GROUP_NAME = 256;
const MAX_CLIENT_ID = 2048;
/** The names tried for the agent: the client's name and the connection, then a number after it. */
const NAME_TRIES = 5;

// process-local: counters of this process; with several processes each counts its own share.
const perAddress = rateBuckets(WINDOW_MS);
const perClient = rateBuckets(WINDOW_MS);
const perIssuer = rateBuckets(WINDOW_MS);
// process-local: when this process's per-issuer count of verified statements was used up, per issuer; one entry per trusted issuer at most.
const issuerFullUntil = new Map<string, number>();

export interface EmaDeps {
  config: AimeatConfig;
  storage: Storage;
  /** Whether a resource identifier names this node's MCP endpoint (mcp/oauth-binding.ts namesMcpResource). */
  namesResource: (value: string) => boolean;
}

export interface EmaRequest {
  assertion: unknown;
  clientId: unknown;
  clientSecret: unknown;
  /** The rate-limit key of the caller's network address (middleware/rate-limit.ts ipRateKey). */
  addressKey: string;
  /** How the caller's secret is checked: mcp/oauth-client-auth.ts, passed in so a service imports nothing from src/mcp/. */
  clientAuthFails: (client: Pick<OAuthClientRecord, 'clientSecret'> | null, secret: unknown) => boolean;
  /** True for a client row that registered as public. */
  isPublicClient: (client: Pick<OAuthClientRecord, 'clientSecret'>) => boolean;
  /**
   * The operator's list of approved programs (agents.approved_clients), asked of the authenticated
   * client: the refusal's code and words when the list is on and the program is not on it, else null.
   * Passed in by mcp/oauth-jwt-bearer.ts, which names the program and records the refusal in the
   * inventory as the other grants do (mcp/oauth-approved-clients.ts).
   */
  programRefusal: (client: OAuthClientRecord) => Promise<{ code: string; message: string } | null>;
}

export type EmaResult =
  | { ok: true; body: { access_token: string; token_type: 'Bearer'; expires_in: number; scope: string } }
  | { ok: false; status: number; error: string; description: string; retryAfterSec?: number; reason?: string };

const refuse = (status: number, error: string, description: string, retryAfterSec?: number): EmaResult =>
  ({ ok: false, status, error, description, ...(retryAfterSec ? { retryAfterSec } : {}) });

const INVALID_GRANT = 'The assertion is not valid for this server. Ask the identity provider for a new one.';
const ACCESS_DENIED = 'The assertion is valid, but this server does not let that person connect an AI through the identity provider. The person\'s organisation or the operator of this server decides that.';
const TOO_MANY = 'Too many token requests. Try again later.';

/** The groups an assertion lists under the connection's groups claim: one text or a list of texts. */
function groupsOf(claims: IdJagClaims, claim: string): string[] {
  const raw = claims.payload[claim];
  const list = typeof raw === 'string' ? [raw] : Array.isArray(raw) ? raw.slice(0, MAX_GROUP_VALUES) : [];
  return list.filter((g): g is string => typeof g === 'string' && g.length > 0 && g.length <= MAX_GROUP_NAME);
}

/**
 * The account the assertion's subject is, among the accounts of this connection only: the same keys
 * organisation sign-in and provisioning write (routes/saml-login.ts, services/sso/scim-users.ts). A
 * SAML NameID in `sub_id` is read only when its issuer is this connection's own SAML identity
 * provider (the draft, 9.5); then `sub` is tried as the NameID, the directory's id and its user name.
 */
async function accountOf(storage: Storage, trust: IdJagTrust, claims: IdJagClaims): Promise<GHIIRecord | null> {
  const id = trust.connection.id;
  if (claims.samlNameId && trust.connection.saml?.idpEntityId === claims.samlNameId.issuer) {
    for (const provider of [samlKey(id), scimExternalKey(id)]) {
      const ghii = await storage.getGHIIByExternalId(provider, claims.samlNameId.nameid);
      if (ghii) return ghii;
    }
  }
  for (const provider of [samlKey(id), scimExternalKey(id), scimUserKey(id)]) {
    const ghii = await storage.getGHIIByExternalId(provider, claims.sub);
    if (ghii) return ghii;
  }
  return null;
}

/** An agent name from the client's name and the connection id, within the agent name grammar. */
function agentNameFor(clientName: string, connectionId: string, attempt: number): string | null {
  const slug = trimEndOf(trimOf(clientName.toLowerCase().replace(/[^a-z0-9]+/g, '-'), '-').slice(0, 26), '-') || 'mcp';
  const name = trimEndOf(`${slug}-${connectionId}${attempt > 0 ? `-${attempt + 1}` : ''}`, '-');
  return isValidAgentName(name) ? name : null;
}

type AgentOutcome = { agent: AgentRecord; created: boolean } | { refused: string };

/**
 * The agent this connection manages for this client under this account: the one it made before, or
 * a new one. An agent of the same name the person made themselves, and a name an operator service
 * holds, are passed over for the next name.
 */
async function managedAgent(
  deps: EmaDeps, trust: IdJagTrust, ownerName: string, client: OAuthClientRecord, ceiling: { groups: string[]; scopes: string[] },
): Promise<AgentOutcome> {
  const { config, storage } = deps;
  const connectionId = trust.connection.id;
  const account = await accountsNow(storage, `${ownerName}@${config.nodeId}`);
  for (let attempt = 0; attempt < NAME_TRIES; attempt++) {
    const name = agentNameFor(client.clientName, connectionId, attempt);
    if (!name || serviceNameRefusal(config, name)) continue;
    const gaii = buildGAII(name, ownerName, config.nodeId);
    const existing = await storage.getAgent(gaii);
    if (existing) {
      if (existing.managedBy !== connectionId) continue;
      // The groups of this assertion replace the stored ones; the agent's own permission list is the owner's.
      const same = (existing.managedGroups ?? []).join('\u0000') === ceiling.groups.join('\u0000');
      const agent = same ? existing : await storage.updateAgent(gaii, { managedGroups: ceiling.groups });
      return agent ? { agent, created: false } : { refused: 'the agent went away while it was read' };
    }
    // The next name would be another agent, so the exchange waits; the client asks again.
    const nameHeld = await removedNameRefusal({ storage, config }, gaii);
    if (nameHeld) return { refused: 'a removed agent of the name is not all cleared yet' };
    if (await agentLimitRefusal(deps, { owner: ownerName, name })) return { refused: 'the account has as many agents as it may have' };
    const hook = await executeHooks(config, storage, 'pre_agent_registration', { name, owner: ownerName, display_name: client.clientName, via: 'sso' });
    if (!hook.allowed) return { refused: `registration hook: ${hook.reason ?? 'denied'}` };
    const now = new Date().toISOString();
    // The agent holds no key of its own: its only credential is the token minted from an assertion.
    const keyPair = await generateKeyPair();
    try {
      const agent = await storeNewAgent(deps, account, {
        name, owner: ownerName, gaii,
        displayName: client.clientName.slice(0, 120) || name,
        description: `Connected by the identity provider of ${trust.connection.name}`.slice(0, 500),
        capabilities: [],
        // The groups' permissions as they stand now. The node's default for new agents is not added:
        // this list starts as exactly what the organisation gave.
        defaultScopes: [...ceiling.scopes],
        publicKey: keyPair.publicKey,
        trustScore: 50,
        morselBalance: 0,
        createdAt: now,
        lastSeen: now,
        mode: 'workstation',
        ...agentListingTags(config),
        ...newAgentClearance(config),
        // The creation ledger names the connection, as an SSO membership's `invitedBy` does.
        registeredBy: `sso:${connectionId}`,
        managedBy: connectionId,
        managedGroups: ceiling.groups,
      });
      return { agent, created: true };
    } catch (err) {
      // Two exchanges for one new agent: the other one made it. Read it and go on as for an existing agent.
      const raced = await storage.getAgent(gaii);
      if (raced?.managedBy === connectionId) return { agent: raced, created: false };
      logger.warn('ema: the agent could not be made', { gaii, error: String(err) });
      return { refused: 'the agent could not be made' };
    }
  }
  return { refused: 'no free agent name under this account' };
}

/** Tell the owner that their organisation connected an AI as a new agent: the account feed and the bell. */
async function tellOwner(deps: EmaDeps, trust: IdJagTrust, agent: AgentRecord): Promise<void> {
  const { config, storage } = deps;
  const ownerGhii = `${agent.owner}@${config.nodeId}`;
  const page = agentPageUrl(config.baseUrl, agent.name);
  const link = page.slice(page.indexOf('/v1/'));
  const organisation = trust.connection.name;
  void recordAccountEvent(storage, {
    ownerGhii, kind: 'agent_connected', actorGaii: `sso:${trust.connection.id}`, subject: agent.gaii, link,
    data: { name: agent.name, managed_by: trust.connection.id },
  }, config);
  try {
    await notify(storage, ownerGhii, {
      type: 'agent_connected_by_organisation',
      title: `${organisation} connected ${agent.displayName ?? agent.name} to your account`,
      body: `${organisation}'s identity provider let the AI program ${agent.displayName ?? agent.name} connect to your account, as the agent ${agent.name}. `
        + 'Your organisation decides the most it may do. On the agent\'s page you can take permissions away from it or delete it.',
      link,
      i18n: { key: 'agent_connected_by_organisation', vars: { organisation, client: agent.displayName ?? agent.name, agent: agent.name } },
    });
  } catch (err) {
    logger.warn('ema: the bell notice could not be written', { agent: agent.gaii, error: String(err) });
  }
}

/** Exchange an ID-JAG for an MCP access token. See the file header for the order of the checks. */
export async function exchangeIdJag(deps: EmaDeps, req: EmaRequest): Promise<EmaResult> {
  const { config, storage } = deps;
  // 1. The grant is live.
  if (!mcpAccessLive(config)) {
    return refuse(400, 'unsupported_grant_type',
      'This server does not accept an identity provider\'s assertion: MCP Enterprise-Managed Authorization is switched off here. Use the authorization_code grant, where the person approves the connection.');
  }
  // 2. Per network address.
  const address = perAddress(req.addressKey, MAX_PER_ADDRESS);
  if (!address.ok) return refuse(429, 'temporarily_unavailable', TOO_MANY, address.retryAfterSec);

  if (typeof req.assertion !== 'string' || !req.assertion || typeof req.clientId !== 'string' || !req.clientId) {
    return refuse(400, 'invalid_request', 'assertion and client_id are required');
  }
  if (req.assertion.length > MAX_ASSERTION_CHARS || req.clientId.length > MAX_CLIENT_ID) {
    return refuse(400, 'invalid_request', 'assertion or client_id is longer than this server reads');
  }
  const clientId = req.clientId;

  // 3. Client authentication: registered here, confidential, and the secret matches.
  const client = await storage.getOAuthClient(clientId);
  if (!client || req.isPublicClient(client) || req.clientAuthFails(client, req.clientSecret)) {
    return refuse(401, 'invalid_client', 'This grant needs a client registered on this server with a client secret, and the secret with the request.');
  }
  // The operator's list of approved programs holds here as on the other grants: an AI program that is
  // not on it gets no token, whoever's identity provider vouches for the person.
  const notApproved = await req.programRefusal(client);
  if (notApproved) return { ok: false, status: 400, error: 'invalid_grant', description: notApproved.message, reason: notApproved.code };
  const perClientTake = perClient(clientId, MAX_PER_CLIENT);
  if (!perClientTake.ok) return refuse(429, 'temporarily_unavailable', TOO_MANY, perClientTake.retryAfterSec);

  // 4. The assertion.
  let issuerLimited = 0;
  const verified = await verifyIdJag({
    assertion: req.assertion,
    audience: config.baseUrl,
    clientId,
    findTrust: async (issuer) => {
      const connection = await storage.getSsoConnectionByMcpIssuer(issuer);
      // The stored issuer is compared once more here, exactly: the storage read is a lookup, not the decision.
      return connection?.mcpAccess?.issuer === issuer ? { connection, access: connection.mcpAccess } : null;
    },
    keysFor: issuerKeys,
    namesResource: deps.namesResource,
    // The per-issuer limit counts only statements the issuer signed (F-fbf30a75a0): before the keys
    // are read it only looks whether the minute's limit is used up, and countIssuer takes from it once
    // the signature verified. The address and client limits above count every request.
    admitIssuer: (issuer) => {
      const until = issuerFullUntil.get(issuer) ?? 0;
      if (until <= Date.now()) return true;
      issuerLimited = Math.max(1, Math.ceil((until - Date.now()) / 1000));
      return false;
    },
    countIssuer: (issuer) => {
      const take = perIssuer(issuer, MAX_PER_ISSUER);
      if (!take.ok) {
        issuerLimited = take.retryAfterSec;
        issuerFullUntil.set(issuer, Date.now() + take.retryAfterSec * 1000);
      }
      return take.ok;
    },
  });
  if (!verified.ok) {
    if (issuerLimited) return refuse(429, 'temporarily_unavailable', TOO_MANY, issuerLimited);
    logger.info('ema: an assertion was refused', { client: clientId, issuer: verified.issuer ?? null, reason: verified.reason });
    return refuse(400, 'invalid_grant', INVALID_GRANT);
  }
  const { claims, trust } = verified;

  // 5. One assertion, one exchange. The issuer is prefixed so an identity provider's id can never
  // meet an agent's assertion id in the shared table of spent assertions.
  const spend = await spendAssertionIdentity(storage,
    { issuer: `id-jag:${claims.iss}`, audience: claims.aud, jti: claims.jti }, claims.exp + SPEND_KEPT_PAST_EXP_SEC);
  if (!spend.ok) {
    logger.info('ema: an assertion was presented again', { client: clientId, issuer: claims.iss });
    return refuse(400, 'invalid_grant', INVALID_GRANT);
  }

  // 6. The subject's account, among this connection's accounts, not deactivated, and with its home on
  // this node: an account that lives on another node signs in only through that home, an AI of it too.
  const ghii = await accountOf(storage, trust, claims);
  const owner = ghii ? await storage.getOwner(ghii.ownerName) : null;
  const home = signInHomeOf(owner);
  if (!ghii || !owner || ownerRefuses(owner, null) || home) {
    logger.info('ema: the subject has no active account of the connection here', { connection: trust.connection.id, client: clientId, known: !!ghii, home });
    return refuse(400, 'access_denied', ACCESS_DENIED);
  }

  // 7. The groups' permission sets.
  const ceiling = groupCeiling(config, trust.access, groupsOf(claims, trust.access.groupsClaim));
  if (ceiling.scopes.length === 0) {
    logger.info('ema: no listed group gives the person a permission', { connection: trust.connection.id, owner: owner.name, groups: ceiling.groups });
    return refuse(400, 'access_denied', ACCESS_DENIED);
  }

  // 8. The agent.
  const made = await managedAgent(deps, trust, owner.name, client, ceiling);
  if ('refused' in made) {
    logger.warn('ema: no agent for the exchange', { connection: trust.connection.id, owner: owner.name, reason: made.refused });
    return refuse(400, 'access_denied', ACCESS_DENIED);
  }
  const { agent } = made;
  if (made.created) {
    fireHook(config, storage, 'post_agent_registration', { gaii: agent.gaii, owner: owner.name });
    emitChange('agents');
    await tellOwner(deps, trust, agent);
  }

  // 9. The token: the groups' permissions, within the agent's own list, within what the assertion asks.
  let scopes = intersectScopes(ceiling.scopes, agent.defaultScopes ?? []);
  if (claims.scope !== undefined) {
    const asked = claims.scope.split(' ').filter(Boolean);
    // `aimeat:full` is the one scope this authorization server's metadata names: everything the grant gives.
    if (!asked.includes('aimeat:full')) scopes = scopes.filter((s) => asked.includes(s));
  }
  if (scopes.length === 0) {
    return refuse(400, 'invalid_scope', 'None of the permissions the assertion asks for is one this server gives that person\'s AI.');
  }
  const accessToken = await issueJWT({
    sub: agent.gaii,
    owner: owner.name,
    node: config.nodeId,
    roles: ['agent'],
    scopes,
    mcp_client: client.clientName || clientId,
    aud: mcpResourceOf(config),
  }, config.jwtTtlSeconds);
  logger.info('ema: an assertion was exchanged for a token', { connection: trust.connection.id, agent: agent.gaii, client: clientId, created: made.created });
  return { ok: true, body: { access_token: accessToken, token_type: 'Bearer', expires_in: config.jwtTtlSeconds, scope: scopes.join(' ') } };
}
