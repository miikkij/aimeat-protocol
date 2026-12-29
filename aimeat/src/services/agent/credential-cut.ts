/**
 * @file src/services/agent/credential-cut.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One place that ends an agent's credentials when its key, its holder or its machine
 *   changes, and one rule for what a new Ed25519 key writes.
 *
 *   THE DECISION. When an agent's key, holder or node changes, every credential of the old holder
 *   ends: its session rows, every token issued before now (`credentialsValidAfter`, read on every
 *   request by auth/agent-alive.ts, which is what ends an MCP OAuth access token, as it carries no
 *   session row), its MCP OAuth refresh tokens, its open MCP sessions and listen streams, and, where
 *   the caller says so, its connector tunnel. When the holder changes hands, its delivery targets
 *   (Agent v2 push targets) go too: they POST the agent's turns and task news, with the registrant's
 *   token, to an address the old holder chose.
 *
 *   WHICH DELIVERY TARGETS A NEW CREDENTIAL IN THE SAME HANDS ENDS (Lifecycle Central decision of
 *   2026-12-16). A target records who registered it and when that caller's credential was issued
 *   (services/agent/v2-messaging-ops.ts registrantOf). A rekey and a migration end the targets the
 *   agent registered with a credential issued before the stamp this cut writes, which is exactly the
 *   set of credentials the cut ends (auth/agent-alive.ts compares the same two times). The issue time is
 *   the comparison because it is the one fact every agent credential carries: a key id names only the
 *   key-signed tokens, a session id is absent on an MCP OAuth access token, and an agent can hold
 *   several credentials at once. The targets the owner in person or another agent registered stay, and
 *   so does a target stored before the field existed, whose registrant is not known.
 *
 *   WHO CALLS IT, each with its own reason and its own answer:
 *   - POST /v1/agents/:gaii/rekey (routes/agents/rekey.ts): a new key, the tunnel cut as 'rekeyed';
 *     the targets the agent's old credentials registered end, the others stay.
 *   - a device taking an agent over with end_other_sessions (routes/agents/device-auth-approve.ts):
 *     every target ends; an agent coming back with end_other_sessions keeps its targets.
 *   - a new key for the account's `app` agent from an emailed code or a sign-in link
 *     (routes/ghii/web-verify.ts): as a rekey.
 *   - the end of an approval a revoked access token gave (services/owner/pat-approvals.ts
 *     endAgentApproval): a key nobody holds.
 *   - the operator's sweep (services/operator-services/sweep.ts): the key kept, the agent removed next.
 *   - the enrolment of a moved or migrated agent (routes/agents-v2/enrolment.ts): the new key and card;
 *     a move ends every target, a migration the ones the agent's old credentials registered.
 *
 *   A new key always clears the ML-DSA-65 pin of the old one (Core 2026-12 PQ-10, `newAgentKey`): a
 *   pin left in place holds the agent to a post-quantum key its new Ed25519 key never signed with. The
 *   card the node publishes for the agent follows the key on record by its own read rule
 *   (routes/agents-v2/card.ts, services/agent/card.ts cardFollowsKey), so no writer has to remember it.
 *
 *   TABLES. Agent / agents (publicKey, pqPublicKey, pqPinnedAt, credentialsValidAfter and the caller's
 *   own fields), Session / sessions (revoked), OAuthRefreshToken / oauth_refresh_tokens (the agent's rows,
 *   deleted: they are credentials), AgentV2PushConfig / agent_v2_push_configs (the agent's rows, deleted
 *   when the holder changes, and the rows its ended credentials registered, deleted at a rekey and a
 *   migration too).
 * @structure newAgentKey · CredentialCut · CredentialCutResult · registeredByEndedCredential ·
 *   targetsTheCutEnds · endTargetsRegisteredBy · endEcosystemAppCredentials · endAgentCredentials
 * @usage await endAgentCredentials(storage, gaii, { key: newPublicKey, holderChanged: true, tunnel: 'moved' });
 * @version-history
 *   2026-12-29 — onlyIfKey: the cut of a removed computer ends nothing of an agent that got another key since.
 *   2026-12-25 — The `app` agent's new key calls the cut too (security review, decisions of portions 53 and 54).
 *   2026-12-25 — endEcosystemAppCredentials: the same cut for an ecosystem app. A new key, a revoked
 *     access token and a removal each wrote their own, and two kept the app's push targets (security
 *     review portion 54, coherence C4).
 *   2026-12-22 — endTargetsRegisteredBy, for an agent whose record is gone (security review portion 31, round 11).
 *   2026-12-22 — The push devices the agent's ended credentials registered for its owner end too
 *     (security review portion 32).
 *   2026-12-16 — endTargetsItRegistered: a rekey and a migration end the delivery targets the agent's
 *     old credentials registered (registeredBy the agent, registeredCredentialIssuedAt before the
 *     stamp), for itself or for a sibling, and keep the owner's, the other agents' and the unrecorded
 *     ones. A holder change ends those too, beside every target of the agent (Lifecycle Central
 *     decision of 2026-12-16; security review portion 19).
 *   2026-12-16 — Initial: the cut rekey, the device takeover, endAgentApproval and the operator sweep
 *     each wrote by hand, in one function; the move and the migration enrolment call it too, so their
 *     MCP OAuth grants end (security review portion 18, F-86b592ac49, coherence C2, C3, remark 1).
 */
import type { Storage, AgentRecord, AgentV2PushConfigRecord } from '../../storage/interface.js';
import type { GaiiCutReason } from '../tunnel-hooks/revocation.js';
import { madeAfter, recordIssuedAt } from '../../auth/credential-age.js';
import { endDevicesRegisteredBy } from '../notifications/push-devices.js';
import { nodeContext } from '../node/context.js';
import { logger } from '../../utils/logger.js';

/** The fields a new Ed25519 key writes: the key, and the ML-DSA-65 pin of the old key cleared (PQ-10). */
export function newAgentKey(publicKey: string): Pick<AgentRecord, 'publicKey' | 'pqPublicKey' | 'pqPinnedAt'> {
  return { publicKey, pqPublicKey: null, pqPinnedAt: null };
}

/** What one cut does beside what every cut does. */
export interface CredentialCut {
  /**
   * The agent's key from now on, written with its ML-DSA-65 pin cleared: a new key, or '' for none
   * pinned. Left out, the key stays as it is (the operator's sweep, which removes the agent next).
   */
  key?: string;
  /**
   * End the credentials only while the agent still has this key, the one the caller decided on. With
   * another key the agent has a new holder since, and nothing ends (`ended` false).
   */
  onlyIfKey?: string;
  /** More fields written in the same update as the key and the stamp (a card, an approval mark). */
  fields?: Partial<AgentRecord>;
  /**
   * The agent changes hands: every delivery target registered for it ends, whoever registered it, and
   * so do the ones its old credentials registered for another agent.
   */
  holderChanged: boolean;
  /**
   * The agent stays in the same hands with a new credential (a key rotation, a migration): the
   * delivery targets its old credentials registered end, for itself or for another agent, and the
   * ones the owner or another agent registered stay (targetsTheCutEnds). Implied by `holderChanged`.
   */
  endTargetsItRegistered?: boolean;
  /**
   * Why its connector tunnel is cut: 'rekeyed' keeps the agent on its connector, 'moved' and 'deleted'
   * make the connector forget it (services/tunnel-hooks/revocation.ts). null leaves the tunnel as it
   * is, for a caller whose connector replaces the identity with the new credential itself.
   */
  tunnel: GaiiCutReason | null;
  /**
   * How the agent's live connections close, in place of the node context's tunnel manager and MCP
   * session closer: a route hands its own (routes/agents/pat-approval-hooks.ts).
   */
  closeConnections?: (gaii: string) => void;
}

export interface CredentialCutResult {
  /** False when the agent is not there, or has another key than `onlyIfKey`: nothing ended. */
  ended: boolean;
  /** The MCP OAuth refresh tokens deleted. */
  refreshTokensEnded: number;
  /** The delivery targets deleted. */
  pushTargetsEnded: number;
}

/** Close the agent's tunnel (when `reason` names one) and its open MCP sessions, best effort: the credential already ended. */
function closeLive(gaii: string, reason: GaiiCutReason | null): void {
  if (reason) {
    try { nodeContext().tunnel?.closeForGaii(gaii, reason); } catch (err) { logger.warn('credential cut: the tunnel did not close', { gaii, error: String(err) }); }
  }
  try { nodeContext().mcpSessions?.closeForGaii(gaii); } catch (err) { logger.warn('credential cut: the MCP sessions did not close', { gaii, error: String(err) }); }
}

/**
 * Did a credential of the agent `gaii` that the cut stamped at `stamp` end register this target? The
 * target names the agent as its registrant, and the credential it recorded was issued before the
 * stamp: the rule auth/agent-alive.ts refuses that credential by from now on. A target with no
 * recorded registrant (stored before 2026-12-16) answers no: nobody knows who chose its address.
 */
function registeredByEndedCredential(target: AgentV2PushConfigRecord, gaii: string, stamp: string): boolean {
  if (target.registeredBy !== gaii) return false;
  return madeAfter(stamp, recordIssuedAt(target.registeredCredentialIssuedAt));
}

/**
 * The delivery targets this cut ends, of the account's: with `holderChanged`, every target registered
 * for the agent; with either option, every target the agent's ended credentials registered, for itself
 * or for another agent of the owner (an agent holding agent:write may register one for a sibling,
 * services/agent/v2-messaging-ops.ts mayManageTargetsOf).
 */
function targetsTheCutEnds(targets: AgentV2PushConfigRecord[], gaii: string, cut: CredentialCut, stamp: string): AgentV2PushConfigRecord[] {
  return targets.filter(t => (cut.holderChanged && t.principal === gaii) || registeredByEndedCredential(t, gaii, stamp));
}

/**
 * End the delivery targets that credentials of the agent `gaii` issued before `stamp` registered, for a
 * sibling too: the removal of an agent, whose own record is gone by then (stop-removed-agent.ts).
 * Answers how many.
 */
export async function endTargetsRegisteredBy(storage: Storage, owner: string, gaii: string, stamp: string): Promise<number> {
  let ended = 0;
  for (const target of (await storage.listAgentV2PushConfigs(owner)).filter(t => registeredByEndedCredential(t, gaii, stamp))) {
    if (await storage.deleteAgentV2PushConfig(owner, target.id)) ended++;
  }
  return ended;
}

/** How the live connections of an ecosystem app close at a cut, as CredentialCut says for an agent. */
export type EcosystemAppCut = Pick<CredentialCut, 'closeConnections'> & { tunnel: GaiiCutReason };

/**
 * End every credential of the ecosystem app `geai` of the account `owner`, when it gets a new key, when
 * the access token that approved it is revoked and when it is removed: its sessions, the push targets
 * registered for it or by it, the push devices it registered and its live connection. Its record is the
 * caller's to change. A reconnect with the same key calls nothing here and keeps them all.
 */
export async function endEcosystemAppCredentials(
  storage: Storage, owner: string, geai: string, cut: EcosystemAppCut,
): Promise<{ pushTargetsEnded: number }> {
  await storage.revokeSessionsByGaii(geai);
  const stamp = new Date().toISOString();
  let pushTargetsEnded = 0;
  for (const target of targetsTheCutEnds(await storage.listAgentV2PushConfigs(owner), geai, { holderChanged: true, tunnel: cut.tunnel }, stamp)) {
    if (await storage.deleteAgentV2PushConfig(owner, target.id)) pushTargetsEnded++;
  }
  await endDevicesRegisteredBy(storage, owner, geai);
  closeAfterCut(geai, cut);
  return { pushTargetsEnded };
}

/** Close the live connections at the end of a cut: the caller's own way, else the node context's. */
function closeAfterCut(principal: string, cut: Pick<CredentialCut, 'closeConnections' | 'tunnel'>): void {
  if (!cut.closeConnections) { closeLive(principal, cut.tunnel); return; }
  try { cut.closeConnections(principal); } catch (err) { logger.warn('credential cut: a live connection did not close', { gaii: principal, error: String(err) }); }
}

/**
 * End every credential the agent `gaii` holds now, as the decision above says. The session rows end
 * first, then the key, the stamp and the caller's fields are written in one update, so no moment
 * exists at which an old credential and the new key both act as the agent. An agent that is not
 * there is left alone (nothing ends, both counts 0).
 */
export async function endAgentCredentials(storage: Storage, gaii: string, cut: CredentialCut): Promise<CredentialCutResult> {
  const agent = await storage.getAgent(gaii);
  const nothing: CredentialCutResult = { ended: false, refreshTokensEnded: 0, pushTargetsEnded: 0 };
  if (!agent) return nothing;
  const conditional = cut.onlyIfKey !== undefined;
  if (!conditional) await storage.revokeSessionsByGaii(gaii);
  const stamp = new Date().toISOString();
  const written = await storage.updateAgent(gaii, {
    ...(cut.key !== undefined ? newAgentKey(cut.key) : {}),
    ...cut.fields,
    credentialsValidAfter: stamp,
  }, conditional ? { publicKey: cut.onlyIfKey! } : undefined);
  // The stamp refuses every older credential from the write on, so its session rows can end after it. Only
  // those from before it: a holder that came in the meantime keeps its own.
  if (conditional) {
    if (!written) return nothing;
    await storage.revokeSessionsByGaii(gaii, stamp);
  }
  const refreshTokensEnded = await storage.deleteOAuthRefreshTokensByGaii(gaii);
  let pushTargetsEnded = 0;
  // Read after the stamp is written, so a target the new holder registers, with a credential issued
  // after the stamp, stays.
  const targets = cut.holderChanged || cut.endTargetsItRegistered ? await storage.listAgentV2PushConfigs(agent.owner) : [];
  for (const target of targetsTheCutEnds(targets, gaii, cut, stamp)) {
    if (await storage.deleteAgentV2PushConfig(agent.owner, target.id)) pushTargetsEnded++;
  }
  // The push devices it registered for its owner, by the same rule: those of its old credentials.
  if (cut.holderChanged || cut.endTargetsItRegistered) await endDevicesRegisteredBy(storage, agent.owner, gaii, stamp);
  // A new holder's live connection is not this cut's to close.
  if (!conditional || (await storage.getAgent(gaii))?.publicKey === (cut.key ?? cut.onlyIfKey)) closeAfterCut(gaii, cut);
  return { ended: true, refreshTokensEnded, pushTargetsEnded };
}
