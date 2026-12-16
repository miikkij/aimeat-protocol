/**
 * @file src/routes/agents/rekey.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description POST /v1/agents/:gaii/rekey: the owner rotates an agent's key, and every credential
 *   issued to the agent before the rotation stops: its session rows, its connect tunnel, its open MCP
 *   transports, and its MCP OAuth grant (the access tokens through agent.credentialsValidAfter, which
 *   auth/agent-alive.ts reads, and the refresh tokens, which are deleted).
 * @structure registerRekeyRoute(router, config, storage)
 * @usage registerRekeyRoute(router, config, storage) inside registerManagementRoutes (./management.ts).
 * @version-history
 *   2026-12-16 — `:gaii` is read as Express 5 decoded it: `%25zz` answers 404, not 500 (security
 *     review portion 18, F-a55501d9b4).
 *   2026-12-13 — A rekey by a session on a personal access token records that token on the agent, and
 *     revoking the token ends the new key's credentials; the person's own sign-in records null. A token
 *     revoked while the key is written answers 401 and hands out no key (services/owner/pat-approvals.ts;
 *     security review M3).
 *   2026-12-03 — The rekey clears the agent's ML-DSA-65 pin with its old Ed25519 key (Core 2026-12 PQ-10).
 *   2026-11-26 — An agent an operator service made, required or not, is not rekeyed by the person: 403
 *     OPERATOR_SERVICE_KEY (services/operator-services/service-key.ts).
 *   2026-11-04 — The running connector tunnel manager is read from nodeContext() (services/node-context.ts) in place of
 *     getActiveConnectTunnelManager (codebase analysis 2026-11-03, item D-i).
 *   2026-10-25 — Moved out of ./management.ts (max-file-lines). The rotation now ends the agent's MCP
 *     OAuth grant: it stamps credentialsValidAfter and deletes the agent's OAuth refresh tokens, and
 *     the answer says that each AI connected as the agent asks the owner to approve it once more
 *     (`mcp_reconsent`, `mcp_refresh_tokens_ended`; secaudit2026oct22, mcp-oauth:rekey-leaves-oauth-grant-live).
 */
import type { Router } from 'express';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { generateKeyPair } from '../../auth/keypair.js';
import { requireAuth, requireRole } from '../../auth/middleware.js';
import { success, error } from '../../middleware/envelope.js';
import { fireHook } from '../../utils/fire-hook.js';
import { emitChange } from '../../services/event-bus.js';
import { nodeContext } from '../../services/node/context.js';
import { closeMcpSessionsForGaii } from '../../mcp/session-registry.js';
import { logger } from '../../utils/logger.js';
import { serviceKeyRefusal } from '../../services/operator-services/service-key.js';
import { approvingPat, patStillLive, endAgentApproval, PAT_GONE } from '../../services/owner/pat-approvals.js';
import { patApprovalHooks } from './pat-approval-hooks.js';

/** What the answer tells the owner, in plain words. */
const REKEY_NOTE = 'New keys generated. Store the private key securely. Every token issued to this agent before now has stopped working. '
  + 'An AI tool connected as this agent over MCP (Claude, ChatGPT, Claude Code and others) asks you to approve its connection once more the next time it connects.';

export function registerRekeyRoute(router: Router, config: AimeatConfig, storage: Storage): void {
  // POST /v1/agents/:gaii/rekey — Rotate agent keys (owner auth)
  router.post('/v1/agents/:gaii/rekey', requireAuth(), requireRole('owner'), async (req, res) => {
    // Express 5 has already decoded the parameter; a second decode threw a URIError (500) on `%25zz`.
    const gaii = req.params.gaii as string;
    const agent = await storage.getAgent(gaii);
    if (!agent) {
      res.status(404).json(error(config.nodeId, 'AGENT_NOT_FOUND', `Agent not found: ${gaii}`));
      return;
    }
    if (agent.owner !== req.auth!.owner) {
      res.status(403).json(error(config.nodeId, 'ACCESS_DENIED', 'You can only rekey your own agents'));
      return;
    }
    // The key of any agent an operator service made is the service's, required or not: a rekey would
    // make it the person's own and break the service's proof (services/operator-services/service-key.ts).
    const serviceKey = await serviceKeyRefusal(storage, config, gaii, 'rotating its key');
    if (serviceKey) {
      res.status(403).json(error(config.nodeId, serviceKey.code, serviceKey.message));
      return;
    }

    // A session on a personal access token rotates the key and stays able to; the agent records the
    // token, so revoking it ends the new key's credentials. The person's own sign-in records null,
    // which also clears an earlier token's mark (services/owner/pat-approvals.ts).
    const viaPat = await approvingPat(storage, req.auth);
    if (viaPat === false) {
      res.status(401).json(error(config.nodeId, 'UNAUTHORIZED', PAT_GONE));
      return;
    }

    const keyPair = await generateKeyPair();
    // credentialsValidAfter: an agent credential issued before this instant is refused on every
    // request (auth/agent-alive.ts). An MCP OAuth access token carries no session id, so this stamp is
    // what ends it; the session rows below end the rest.
    // A new Ed25519 key drops the ML-DSA-65 pin of the old one (Core 2026-12 PQ-10), as enrolment does
    // (routes/agents-v2/enrolment.ts): a pin left in place would hold the agent to a key the new one
    // never signed with.
    await storage.updateAgent(gaii, { publicKey: keyPair.publicKey, pqPublicKey: null, pqPinnedAt: null, credentialsValidAfter: new Date().toISOString(), approvedByPat: viaPat });
    // The tokens issued before the rekey stop now. A key is rotated because the old one may have
    // leaked, and the answer below, openapi.yaml and the feature list all say they are invalidated;
    // they worked until they expired (feature-list audit row 34).
    await storage.revokeSessionsByGaii(gaii);
    // The MCP OAuth refresh tokens had no expiry and minted new access tokens for the rekeyed agent
    // without end. Deleted, so each connected AI goes through the consent once more.
    const refreshTokensEnded = await storage.deleteOAuthRefreshTokensByGaii(gaii);
    // A tunnel verifies its bearer once, at upgrade, so a connector holding the old token kept its
    // live socket after the rotation. It is cut here, as agent delete does, without a reason the
    // connector would read as "forget this agent" (QA audit F03b-01).
    try { nodeContext().tunnel?.closeForGaii(gaii, 'rekeyed'); } catch (err) { logger.warn('rekey: tunnel close failed', { gaii, error: String(err) }); }
    // An open MCP session is the same shape of long-lived socket, and it was left standing: the
    // transport verified its bearer once, at initialize. Closed here, so the client re-initializes
    // with a credential this node reads again (mcp/session-registry.ts).
    closeMcpSessionsForGaii(gaii);

    // The token revoked while the key was written: the new private key is not handed out, and the key
    // pinned is replaced by one nobody holds.
    if (viaPat && !await patStillLive(storage, viaPat)) {
      await endAgentApproval(storage, gaii, patApprovalHooks);
      res.status(401).json(error(config.nodeId, 'UNAUTHORIZED', PAT_GONE));
      return;
    }

    // Extension hook: agent_rekey (fire-and-forget)
    fireHook(config, storage, 'agent_rekey', { gaii, owner: agent.owner });

    // SECURITY: Prevent caching of response containing private key
    res.set('Cache-Control', 'no-store');
    res.set('Pragma', 'no-cache');
    res.json(success(config.nodeId, {
      rekeyed: true,
      gaii,
      private_key: keyPair.privateKey,
      public_key: keyPair.publicKey,
      mcp_reconsent: true,
      mcp_refresh_tokens_ended: refreshTokensEnded,
      note: REKEY_NOTE,
    }));
    emitChange('agents');
  });
}
