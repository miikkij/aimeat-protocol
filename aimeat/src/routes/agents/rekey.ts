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
 *   2026-12-16 — The rotation ends the delivery targets the agent's old credentials registered, and
 *     keeps the ones the owner or another agent registered and the unrecorded ones (endTargetsItRegistered;
 *     Lifecycle Central decision of 2026-12-16, security review portion 19).
 *   2026-12-16 — The rotation is the shared cut (services/agent/credential-cut.ts endAgentCredentials),
 *     the one the device takeover, the end of an approval, the operator's sweep and a move or
 *     migration use; what it ends and the answer are unchanged. The agent's published card and
 *     jwks.json stop naming the old key (security review portion 18, coherence C1, remark 1).
 *   2026-12-16 — `:gaii` is read as Express 5 decoded it: `%25zz` answers 404, not 500 (security
 *     review portion 18, F-a55501d9b4).
 *   2026-12-13 — A rekey by a session on a personal access token records that token on the agent, and
 *     revoking the token ends the new key's credentials; the person's own sign-in records null. A token
 *     revoked while the key is written answers 401 and hands out no key (services/owner/pat-approvals.ts;
 *     security review M3).
 *   2026-12-03 — The rekey clears the agent's ML-DSA-65 pin with its old Ed25519 key (Core 2026-12 PQ-10).
 *   2026-11-26 — An agent an operator service made, required or not, is not rekeyed by the person: 403
 *     OPERATOR_SERVICE_KEY (services/operator-services-record/service-key.ts).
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
import { endAgentCredentials } from '../../services/agent/credential-cut.js';
import { serviceKeyRefusal } from '../../services/operator-services-record/service-key.js';
import { approvingPat, patStillLive, endAgentApproval } from '../../services/owner/pat-approvals.js';
import { PAT_GONE } from '../../services/credentials/pat-gone.js';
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
    // make it the person's own and break the service's proof (services/operator-services-record/service-key.ts).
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
    // The shared cut (services/agent/credential-cut.ts endAgentCredentials), with the new key:
    // - credentialsValidAfter: an agent credential issued before this instant is refused on every
    //   request (auth/agent-alive.ts). An MCP OAuth access token carries no session id, so this stamp
    //   is what ends it; the session rows end the rest. A key is rotated because the old one may have
    //   leaked, and the answer below, openapi.yaml and the feature list all say they are invalidated;
    //   they worked until they expired (feature-list audit row 34).
    // - the ML-DSA-65 pin of the old key is cleared (Core 2026-12 PQ-10): a pin left in place would
    //   hold the agent to a key the new one never signed with.
    // - the MCP OAuth refresh tokens had no expiry and minted new access tokens for the rekeyed agent
    //   without end. Deleted, so each connected AI goes through the consent once more.
    // - a tunnel verifies its bearer once, at upgrade, so it is cut, without a reason the connector
    //   would read as "forget this agent" (QA audit F03b-01); the open MCP sessions verified theirs
    //   once at initialize and close too (mcp/session-registry.ts).
    // - the delivery targets the agent's old credentials registered end: a leaked key's holder chose
    //   their addresses. The ones the owner or another agent registered stay, and so does a target
    //   stored before targets recorded their registrant (Lifecycle Central decision of 2026-12-16).
    // The card the node publishes follows the key by its read rule (services/agent/card.ts cardFollowsKey).
    const { refreshTokensEnded } = await endAgentCredentials(storage, gaii, {
      key: keyPair.publicKey, fields: { approvedByPat: viaPat }, holderChanged: false, endTargetsItRegistered: true, tunnel: 'rekeyed',
      closeConnections: patApprovalHooks.closeConnections,
    });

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
