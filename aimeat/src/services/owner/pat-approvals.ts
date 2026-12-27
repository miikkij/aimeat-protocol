/**
 * @file src/services/owner/pat-approvals.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The approvals a session on a personal access token gives end when that token is
 *   revoked, as a token made from a token does (services/owner/access-token.ts revokePatAndChildren). Every
 *   route where such a session gives a credential records the approving token's id on what it
 *   approves (`approvedByPat`):
 *   - an agent and its key: POST /v1/agents/verify, the same-owner approval of POST
 *     /v1/agents/device-authorize, POST /v1/agents, POST /v1/agents/import, POST
 *     /v1/agents/:gaii/rekey, POST /v1/agents/v2/agent-proposals/:id/approve, POST
 *     /v1/agents/v2/basic-agents, and the enrolment offers of .../agents/:name/attach,
 *     .../agents/:name/move and /v1/agents/v2/migrate (the enrolment, POST /v1/agents/v2/enrol, gives
 *     no key for an approval whose token is gone);
 *   - an app grant: POST /v1/app-grants/authorize-consent and the code exchange after it;
 *   - an ecosystem app: POST /v1/ecosystem-apps/:userCode/approve;
 *   - an MCP client: POST /v1/mcp/authorize-consent, whose code, access tokens (`pat` claim) and
 *     refresh tokens carry the token.
 *   Approving with a Full token stays possible; an approval the person gives in another way (a
 *   password session, a passkey, a browser sign-in) records null and is never touched here.
 *
 *   WHAT "ENDS" MEANS, per kind, through each kind's existing revoke path, and nothing any of them
 *   stored is deleted:
 *   - Agent: the key rotation of POST /v1/agents/:gaii/rekey, with a key nobody holds. A new public
 *     key (so the agent's private key signs in no more, POST /v1/auth/token), its ML-DSA-65 pin
 *     cleared, credentialsValidAfter set to now (auth/agent-alive.ts refuses every credential issued
 *     before it), its session rows revoked, its MCP OAuth refresh tokens deleted, its connector
 *     tunnel and open MCP sessions closed, its delivery targets (Agent v2 push targets) deleted, through
 *     the one cut services/agent/credential-cut.ts endAgentCredentials. The agent record, its permissions and its data stay; the
 *     agent connects again through device authorization and the person approves it. DELETE
 *     /v1/agents/:name is not used: it deletes the agent's data.
 *   - App grant: the owner's revoke, DELETE /v1/app-grants/:grantId: `revoked` true and the refresh
 *     token hash cleared. The access tokens minted from it are refused on their next request
 *     (auth/credential-revoked.ts standingAppGrant). What the app wrote stays.
 *   - Ecosystem app: status 'revoked' and its credentials ended (services/agent/credential-cut.ts
 *     endEcosystemAppCredentials: sessions, push targets, push devices, live connection), so its token is
 *     refused (auth/credential-revoked.ts ecosystemAppGone) and POST /v1/auth/refresh refuses it. DELETE
 *     /v1/ecosystem-apps/:app is not used: it deletes the binding, its automation recipe and its
 *     schedules. The record, its recipe, its schedules and its deposited data stay, and the app is
 *     approved again after a new hello.
 *   - MCP client: its refresh tokens are deleted, as a rekey deletes an agent's, and its access tokens
 *     carry the token's id, so the per-request check refuses them (auth/credential-revoked.ts
 *     patGone). The agent it acts as and the consent record (OAuthApproval) stay.
 *
 *   TABLES. Agent / agents (publicKey, pqPublicKey, pqPinnedAt, credentialsValidAfter), Session /
 *   sessions (revoked), OAuthRefreshToken / oauth_refresh_tokens (the agent's rows, and the rows a
 *   token's consent made, deleted: they are credentials), AgentV2PushConfig / agent_v2_push_configs (an
 *   ended agent's rows, deleted), AppGrant / app_grants (revoked,
 *   refreshTokenHash), EcosystemApp / ecosystem_apps (status).
 * @structure PAT_GONE · approvingPat · patStillLive · endAgentApproval · endAppGrantApproval · endEcosystemAppApproval ·
 *   endApprovalsOfPats
 * @usage await endApprovalsOfPats(storage, owner, revokedIds, patApprovalHooks);  // routes/agents/pat-approval-hooks.ts
 * @version-history
 *   2026-12-25 — A stopped ecosystem app loses its push targets too, through endEcosystemAppCredentials
 *     (security review portion 54, coherence C4).
 *   2026-12-22 — An ended grant takes the app's push devices, an ended outside app the ones it
 *     registered (security review portion 32).
 *   2026-12-16 — endAgentApproval ends the agent through services/agent/credential-cut.ts
 *     endAgentCredentials, the cut every key change shares, and its delivery targets end with it: they
 *     posted the agent's turns to the address the ended holder chose (security review portion 18,
 *     coherence C3, remark 1).
 *   2026-12-15 — agentApprovalPat asks credentialKind (services/caller-facts.ts) whether the session is
 *     an agent's, not the role list by hand (check:single-entry, agent-role).
 *   2026-12-15 — approvingPat also answers the token behind an agent's own session (the token the agent
 *     was approved under) and behind an MCP OAuth access token a token's session consented to (its `pat`
 *     claim). What such a session approves records that token, so revoking it ends the agents, app
 *     grants and ecosystem apps an approved agent approved, at any depth (F-376f2cf883).
 *   v1.0.1 — 2026-12-13 — Moved from src/services/ into owner/ (check:services-flat); the owner's agents
 *     are read through loadOwnerAgents (services/db/owner-identity.ts; check:owner-agent-reads).
 *   v1.0.0 — 2026-12-13 — Initial. Before, an agent, an app grant or an ecosystem app a Full token's
 *     session approved kept working after the person revoked that token (security review M3).
 */
import type { Storage } from '../../storage/interface.js';
import { localAccountOf } from '../../utils/gaii.js';
import { endAppGrant } from '../app/grant-end.js';
import { generateKeyPair } from '../../auth/keypair.js';
import { logger } from '../../utils/logger.js';
import { loadOwnerAgents } from '../db/owner-identity.js';
import { credentialKind } from '../caller-facts.js';
import { endAgentCredentials, endEcosystemAppCredentials } from '../agent/credential-cut.js';

/**
 * What closes a principal's live connections: its connector tunnel and its open MCP sessions, which
 * verified their credential once. Handed in by the route (routes/agents/pat-approval-hooks.ts), because a
 * service does not import the MCP layer, and the node context would close an import cycle through
 * access-token.ts.
 */
export interface PatApprovalHooks { closeConnections?: (principal: string) => void }

/** The refusal when the access token an approving session runs on is revoked or expired. */
export const PAT_GONE = 'The access token this session runs on is revoked or expired';

/** Close `principal`'s live connections through the hook, best effort: the credential already ended. */
function closeConnections(hooks: PatApprovalHooks, principal: string): void {
  try { hooks.closeConnections?.(principal); } catch (err) { logger.warn('Access token revoke: a live connection did not close', { principal, error: String(err) }); }
}

/**
 * The personal access token an approval stands on: false when that token is already revoked, expired
 * or another account's, null when the approval stands on none (the person approving in another way).
 * Three sessions stand on one:
 * - a raw PAT or a JWT exchanged from one (`via: 'pat'` and the PAT's id), the same reading as
 *   access-token.ts patParentOf, kept here because that module imports this one;
 * - an MCP OAuth access token a token's session consented to, which carries the PAT's id as `pat`
 *   without `via` (mcp/oauth.ts);
 * - an agent's own session, when the agent was itself approved under a token (its `approvedByPat`).
 *   What it approves stands on the same token, so revoking the token ends the whole chain of
 *   approvals that came from it, at any depth, through the first-order pass of endApprovalsOfPats.
 *   Before, the agent an approved agent approved recorded null and kept working (F-376f2cf883).
 */
export async function approvingPat(
  storage: Storage,
  auth: { via?: string; pat?: string; owner?: string; sub?: string; roles?: readonly string[]; anonymous?: boolean; federated?: boolean } | null | undefined,
): Promise<string | null | false> {
  if (!auth) return null;
  if (auth.pat) {
    const pat = await storage.getPatById(auth.pat);
    if (!pat || pat.owner !== auth.owner) return false;
    return await patStillLive(storage, pat.id) ? pat.id : false;
  }
  if (auth.via === 'pat') return null;
  return agentApprovalPat(storage, auth);
}

/** The token the approving agent itself was approved under, read from its record; null when none. */
async function agentApprovalPat(
  storage: Storage, auth: { owner?: string; sub?: string; roles?: readonly string[]; anonymous?: boolean; federated?: boolean },
): Promise<string | null | false> {
  // The caller's kind is the CallerContext's answer (services/caller-facts.ts credentialKind).
  if (!auth.sub || !auth.sub.includes('#') || credentialKind(auth) !== 'agent') return null;
  const agent = await storage.getAgent(auth.sub);
  if (!agent?.approvedByPat || agent.owner !== auth.owner) return null;
  return await patStillLive(storage, agent.approvedByPat) ? agent.approvedByPat : false;
}

/** Is the personal access token `patId` still a credential: there, not revoked, not expired? */
export async function patStillLive(storage: Storage, patId: string): Promise<boolean> {
  const pat = await storage.getPatById(patId);
  if (!pat || pat.revoked) return false;
  return !pat.expiresAt || Date.now() < Date.parse(pat.expiresAt);
}

/**
 * End the credentials of the agent `gaii`, as a key rotation does, with a key nobody holds. The agent
 * and its data stay; it needs a new approval to act again.
 */
export async function endAgentApproval(storage: Storage, gaii: string, hooks: PatApprovalHooks = {}): Promise<void> {
  const agent = await storage.getAgent(gaii);
  if (!agent) return;
  // A key-and-card agent that waits for enrolment has no key pinned (''), and every v2 route reads
  // '' as "nothing pinned"; it stays so, and the enrolment refuses it while the approval's token is
  // gone (routes/agents-v2/enrolment.ts). A pinned key is replaced by one nobody holds.
  const publicKey = agent.publicKey ? (await generateKeyPair()).publicKey : '';
  // The shared cut (services/agent/credential-cut.ts): the key, its post-quantum pin cleared, the stamp,
  // the session rows and MCP OAuth refresh tokens, and the live connections. Nobody holds the agent
  // now, so its delivery targets end too: they posted its turns to the address the ended holder chose.
  await endAgentCredentials(storage, gaii, {
    key: publicKey, holderChanged: true, tunnel: 'rekeyed',
    ...(hooks.closeConnections ? { closeConnections: (p: string) => closeConnections(hooks, p) } : {}),
  });
}

/** Revoke the app grant `grantId`, as the owner's DELETE /v1/app-grants/:grantId does. */
export async function endAppGrantApproval(storage: Storage, grantId: string): Promise<void> {
  const grant = await storage.getAppGrant(grantId);
  if (grant) await endAppGrant(storage, grant);
}

/** Stop the ecosystem app `geai`: status 'revoked' and its credentials ended. Its record and data stay. */
export async function endEcosystemAppApproval(storage: Storage, geai: string, hooks: PatApprovalHooks = {}): Promise<void> {
  await storage.updateEcosystemApp(geai, { status: 'revoked' });
  await endEcosystemAppCredentials(storage, localAccountOf(geai) ?? '', geai, { tunnel: 'rekeyed', closeConnections: (p: string) => closeConnections(hooks, p) });
}

/**
 * End every approval of `owner` recorded under one of the revoked tokens `patIds`. Called after the
 * tokens are revoked, so an approval written before a token's revoke is found here, and one written
 * after it is ended by its own route, which reads the token again after the write. Answers how many
 * of each kind ended. An owner holds a handful of agents, grants and outside apps, so the lists are
 * read whole.
 */
export async function endApprovalsOfPats(
  storage: Storage, owner: string, patIds: ReadonlySet<string>, hooks: PatApprovalHooks = {},
): Promise<{ agents: number; appGrants: number; ecosystemApps: number; mcpRefreshTokens: number }> {
  const ended = { agents: 0, appGrants: 0, ecosystemApps: 0, mcpRefreshTokens: 0 };
  if (patIds.size === 0) return ended;
  // An MCP client approved on the consent page: its refresh tokens go, and its access tokens carry
  // the approving token's id (`pat`), so the per-request check refuses them from now on
  // (auth/credential-revoked.ts patGone). The agent it acts as is not touched.
  ended.mcpRefreshTokens = await storage.deleteOAuthRefreshTokensApprovedByPats(owner, [...patIds]);
  const by = (id: string | null | undefined) => !!id && patIds.has(id);
  for (const a of await loadOwnerAgents(storage, owner)) {
    if (!by(a.approvedByPat)) continue;
    await endAgentApproval(storage, a.gaii, hooks);
    ended.agents++;
  }
  for (const g of await storage.listAppGrantsByOwner(owner)) {
    if (g.revoked || !by(g.approvedByPat)) continue;
    await endAppGrantApproval(storage, g.grantId);
    ended.appGrants++;
  }
  for (const e of await storage.getEcosystemAppsByOwner(owner)) {
    if (e.status === 'revoked' || !by(e.approvedByPat)) continue;
    await endEcosystemAppApproval(storage, e.geai, hooks);
    ended.ecosystemApps++;
  }
  return ended;
}
