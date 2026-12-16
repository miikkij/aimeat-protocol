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
 *   WHO CALLS IT, each with its own reason and its own answer:
 *   - POST /v1/agents/:gaii/rekey (routes/agents/rekey.ts): a new key, the tunnel cut as 'rekeyed';
 *     the delivery targets stay (the owner may have registered them; see the rekey route).
 *   - a device taking an agent over with end_other_sessions (routes/agents/device-auth-approve.ts).
 *   - the end of an approval a revoked access token gave (services/owner/pat-approvals.ts
 *     endAgentApproval): a key nobody holds.
 *   - the operator's sweep (services/operator-services/sweep.ts): the key kept, the agent removed next.
 *   - the enrolment of a moved or migrated agent (routes/agents-v2/enrolment.ts): the new key and card.
 *
 *   A new key always clears the ML-DSA-65 pin of the old one (Core 2026-12 PQ-10, `newAgentKey`): a
 *   pin left in place holds the agent to a post-quantum key its new Ed25519 key never signed with. The
 *   card the node publishes for the agent follows the key on record by its own read rule
 *   (routes/agents-v2/card.ts, services/agent/card.ts cardFollowsKey), so no writer has to remember it.
 *
 *   TABLES. Agent / agents (publicKey, pqPublicKey, pqPinnedAt, credentialsValidAfter and the caller's
 *   own fields), Session / sessions (revoked), OAuthRefreshToken / oauth_refresh_tokens (the agent's rows,
 *   deleted: they are credentials), AgentV2PushConfig / agent_v2_push_configs (the agent's rows, deleted
 *   when the holder changes).
 * @structure newAgentKey · CredentialCut · CredentialCutResult · endAgentCredentials
 * @usage await endAgentCredentials(storage, gaii, { key: newPublicKey, holderChanged: true, tunnel: 'moved' });
 * @version-history
 *   2026-12-16 — Initial: the cut rekey, the device takeover, endAgentApproval and the operator sweep
 *     each wrote by hand, in one function; the move and the migration enrolment call it too, so their
 *     MCP OAuth grants end (security review portion 18, F-86b592ac49, coherence C2, C3, remark 1).
 */
import type { Storage, AgentRecord } from '../../storage/interface.js';
import type { GaiiCutReason } from '../connect-tunnel/revocation.js';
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
  /** More fields written in the same update as the key and the stamp (a card, an approval mark). */
  fields?: Partial<AgentRecord>;
  /** The agent changes hands: its delivery targets end too. */
  holderChanged: boolean;
  /**
   * Why its connector tunnel is cut: 'rekeyed' keeps the agent on its connector, 'moved' and 'deleted'
   * make the connector forget it (services/connect-tunnel/revocation.ts). null leaves the tunnel as it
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
 * End every credential the agent `gaii` holds now, as the decision above says. The session rows end
 * first, then the key, the stamp and the caller's fields are written in one update, so no moment
 * exists at which an old credential and the new key both act as the agent. An agent that is not
 * there is left alone (nothing ends, both counts 0).
 */
export async function endAgentCredentials(storage: Storage, gaii: string, cut: CredentialCut): Promise<CredentialCutResult> {
  const agent = await storage.getAgent(gaii);
  if (!agent) return { refreshTokensEnded: 0, pushTargetsEnded: 0 };
  await storage.revokeSessionsByGaii(gaii);
  await storage.updateAgent(gaii, {
    ...(cut.key !== undefined ? newAgentKey(cut.key) : {}),
    ...cut.fields,
    credentialsValidAfter: new Date().toISOString(),
  });
  const refreshTokensEnded = await storage.deleteOAuthRefreshTokensByGaii(gaii);
  let pushTargetsEnded = 0;
  if (cut.holderChanged) {
    for (const target of await storage.listAgentV2PushConfigs(agent.owner, gaii)) {
      if (await storage.deleteAgentV2PushConfig(agent.owner, target.id)) pushTargetsEnded++;
    }
  }
  if (cut.closeConnections) {
    try { cut.closeConnections(gaii); } catch (err) { logger.warn('credential cut: a live connection did not close', { gaii, error: String(err) }); }
  } else {
    closeLive(gaii, cut.tunnel);
  }
  return { refreshTokensEnded, pushTargetsEnded };
}
