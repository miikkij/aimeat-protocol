/**
 * @file src/routes/agents-v2/enrolment.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description POST /v1/agents/v2/enrol — the already-connected daemon turns a grant plus a set of
 *   signed cards into short-lived credentials, without the owner pasting anything.
 *
 *   WHAT THIS REPLACES. Adding an agent to a running `connect serve` means a restart today, because
 *   the daemon builds its agent set at startup. A restart drops every other agent's socket: measured
 *   on production 2026-08-31, a reload briefly cut 49 of them. So enrolment happens over the
 *   connection the daemon already holds — the node offers, the daemon answers here, and the daemon
 *   attaches the new agents to its live registry.
 *
 *   THE FENCES, and each one has a refusal test:
 *     - The caller must be an AGENT principal of the grant's owner. Cross-owner is 403, and so is an
 *       app or ecosystem principal: an app grant is consent to use an account, never to populate it.
 *     - The caller must hold a LIVE tunnel right now. Enrolment is a thing a connected daemon does;
 *       a credential that merely exists is not a daemon.
 *     - The grant covers exactly the agents one button press created, expires in minutes, and is
 *       spent once — by a conditional update, so two daemons racing produce one winner.
 *     - Every card must verify against the key INSIDE it. That proves possession and nothing more,
 *       which is all TOFU needs: the authority in this flow is the owner's button press.
 *     - A card's `gaii` is a CLAIM. The node recomputes it from the grant's owner and the agent name
 *       and refuses a card that disagrees, rather than believing the string it was handed.
 *     - Scopes come from the stored record — the template the owner pressed a button on — never from
 *       the card. A card may ASK for more; asking is not getting.
 *     - Roles are named `['agent']` at the mint, copied from nothing.
 *
 *   AND NOTHING IS WRITTEN UNTIL ALL OF IT PASSES. Every card is read, matched and verified first;
 *   only then is the grant spent, and only then is a key pinned or a token minted. Three defects in
 *   the August 2026 audit were the same shape — bytes written before the name was claimed — so the
 *   order here is deliberate rather than incidental.
 *
 * @structure registerAgentV2EnrolRoute(router, config, storage)
 * @usage registerAgentV2EnrolRoute(router, config, storage);
 * @version-history
 *   2026-12-30 — An agent whose first enrolment ended that way waits again, ordered to that computer, so the owner
 *     can attach it to another one.
 *   2026-12-29 — An enrolment whose computer is removed meanwhile ends the keys it pinned and hands out none.
 *   2026-12-29 — The agents are recorded on the connector that sent their cards, however the offer was answered.
 *   2026-12-26 — Another account's grant reads as missing, 404 (consumer accounts phase 3).
 *   2026-12-26 — A card is held to the size limits of an arriving card (security review U8).
 *   2026-12-26 — The access token a new key stands on is the grant's when the grant says it, written with the
 *     key, and a move an operator pressed is recorded as the grant is spent, so a connector that finishes
 *     after the press gave up leaves both (security review portion 73, F-0137bd5d27).
 *   2026-12-25 — MAX_CARDS_PER_SUBMIT is defined in services/agent/key-migration.ts, which batches by it
 *     (security review, item E2.5).
 *   2026-12-21 — The route takes agent:enrol beside agent:write: the word a connector's anchor holds
 *     for this route and nothing else (services/agent-record/anchor.ts; crewfive recommendation 09).
 *   2026-12-16 — A migration ends the delivery targets the agent's old credentials registered and keeps
 *     the ones the owner or another agent registered (Lifecycle Central decision of 2026-12-16; security
 *     review portion 19).
 *   2026-12-16 — A move and a migration end the agent's old credentials through the shared cut
 *     (services/agent/credential-cut.ts endAgentCredentials): every credential issued before the new
 *     key is refused (`credentialsValidAfter`), the MCP OAuth refresh tokens are deleted, and a
 *     migration ends the session rows and open MCP sessions too; a move also ends the delivery targets
 *     the old machine registered (security review portion 18, F-86b592ac49, coherence C3). A card's
 *     owner, node, identity, cardUri and jwksUri are held by cardIdentityDefects (services/agent/card.ts),
 *     the rule the re-issue asks, so cardUri and jwksUri must be this node's own addresses.
 *   2026-12-15 — A move closes the agent's open MCP sessions and listen streams with the old connector's
 *     socket, as an agent delete does; they verified the old credential once and stayed open (coherence C4).
 *   2026-12-13 — An agent whose approval a session on a now revoked or expired access token gave is
 *     refused as a card defect, and one whose token is revoked while its key is pinned gets no
 *     credential (`approval_ended`) and has the key ended (services/owner/pat-approvals.ts; security review M3).
 *   2026-12-03 — Pinning an agent's Ed25519 key clears its ML-DSA-65 pin (pqPublicKey, pqPinnedAt): the
 *     agent pins its new post-quantum key on its next token exchange (routes/agents-v2/token.ts).
 *   2026-11-26 — A card for an agent an operator service made is refused, whatever grant names it: its key
 *     is the service's (operator services review, S2).
 *   2026-11-15 — The ACCESS_DENIED refusal says "The connector daemon makes this call", not door.
 *   2026-11-13 — cardUri and jwksUri come from services/agent-card.ts, where they moved from ./card.ts
 *     (structure programme 2026-11, unit 4).
 *   2026-11-05 — The enrolled credential copies the record and adds nothing: a store place's default is given at
 *     approval (codebase analysis 2026-11-03, decision 8b of 2026-11-05).
 *   2026-11-04 — The running connector tunnel manager is read from nodeContext() (services/node-context.ts) in place of
 *     getActiveConnectTunnelManager (codebase analysis 2026-11-03, item D-i).
 *   v1.4.0 — 2026-11-02 — The enrolled credential carries a store place's default for agents (services/agent/place-agent-scopes.ts).
 *   v1.3.0 — 2026-10-12 — requireRestScope (auth/rest-scope-gate.ts): agent:write on POST /v1/agents/v2/enrol. Allowed with the Deprecation headers before 4.0.0, refused from it (wish-rest-reitit-ilman-scope-tarkistusta-agentti-p-see-kaikkeen).
 *   v1.2.0 — 2026-10-10 — A move grant: an agent that holds a key gets a new one from the connector
 *     the owner moved it to. Its sessions end before the new key is pinned, and the old connector's
 *     socket identity is detached after.
 *   v1.1.0 — 2026-10-08 — A create grant refuses an agent that already has a key, so a second offer
 *     naming it cannot pin a second key over the first.
 *   v1.0.0 — 2026-08-31 — Initial (Agent v2, V1).
 */
import type { Router } from 'express';
import type { AimeatConfig } from '../../config.js';
import type { Storage, AgentRecord } from '../../storage/interface.js';
import { requireAuth, requireRole } from '../../auth/middleware.js';
import { success, error } from '../../middleware/envelope.js';
import { resolveIdentity, buildGAII } from '../../utils/gaii.js';
import { MAX_CARDS_PER_SUBMIT } from '../../services/agent/key-migration.js';
import { readCardJws, verifyCardJws, cardUri, jwksUri, cardIdentityDefects } from '../../services/agent/card.js';
import { endAgentCredentials, newAgentKey } from '../../services/agent/credential-cut.js';
import type { CardDefect } from '../../models/agent-card.js';
import { issueJWT, generateSessionId, AccountDisabledError } from '../../auth/jwt.js';
import { nodeContext } from '../../services/node/context.js';
import { emitChange } from '../../services/event-bus.js';
import { logger } from '../../utils/logger.js';
import { requireRestScope } from '../../auth/rest-scope-gate.js';
import { serviceKeyRefusal } from '../../services/operator-services-record/service-key.js';
import { patStillLive, endAgentApproval } from '../../services/owner/pat-approvals.js';
import { recordConnectorMove } from '../../services/operator/owner-connector.js';
import { patApprovalHooks } from '../agents/pat-approval-hooks.js';
import { closeMcpSessionsForGaii } from '../../mcp/session-registry.js';
import { liveConnectorOf, recordPlacement, setWanted } from '../../services/connector/registry.js';
import { putToWait } from '../../services/agents/remove-computer.js';
import { grantCutRefusal } from '../../services/mcp/oauth-grant-cut.js';
import { tokenIssuedAt } from '../../auth/credential-age.js';
import { generateKeyPair } from '../../auth/keypair.js';

/**
 * More cards than any grant can legitimately carry. A bound, not a policy.
 *
 * EXPORTED, because a second cap sat on the same journey and did not know about this one. The
 * migration press batched to `agentMigrateMaxPerPress` (50), the connector built fifty cards, and
 * this line refused them in nought seconds — reported to the owner as "your connector refused the
 * move", which named the wrong party for a refusal made here. Fifty-one agents could not be moved
 * by the button that exists to move them, and ten at a time worked the whole time.
 *
 * The press reads this rather than being kept in step with it: two numbers a person has to
 * reconcile are two numbers that will disagree the day one of them changes.
 */
export { MAX_CARDS_PER_SUBMIT };

/** One card that did not pass, in the shape the caller can act on. */
interface RejectedCard {
  index: number;
  agent: string | null;
  defects: CardDefect[];
}

export function registerAgentV2EnrolRoute(router: Router, config: AimeatConfig, storage: Storage): void {
  // requireRole('agent') at the door, and the handler's own first check immediately after it. The
  // middleware's role hierarchy admits owner and operator sessions as well, which is precisely what
  // the handler then refuses: this is the daemon's door, and a person in a browser is not a daemon.
  // agent:enrol is the word a connector's anchor holds for exactly this route (services/agent-record/anchor.ts).
  router.post('/v1/agents/v2/enrol', requireAuth(), requireRestScope('agent:write', { orScope: 'agent:enrol' }), requireRole('agent'), async (req, res) => {
    const auth = req.auth!;
    const roles = auth.roles ?? [];
    // An app grant is consent to USE this account; an ecosystem app is a different principal class
    // with its own onboarding. Neither populates the account with agents.
    if (roles.includes('app') || roles.includes('ecosystem') || !roles.includes('agent')) {
      res.status(403).json(error(config.nodeId, 'ACCESS_DENIED',
        'Only a connected agent of this account can enrol agents. The connector daemon makes this call.'));
      return;
    }

    const tunnels = nodeContext().tunnel;
    if (!tunnels?.isOnline(auth.sub)) {
      res.status(409).json(error(config.nodeId, 'NOT_CONNECTED',
        'Enrolment happens over the connection the daemon already holds, and this caller is not holding one.'));
      return;
    }
    // The computer that sends the cards, read while its connection is there.
    const sentFrom = auth.owner ? liveConnectorOf(auth.owner, auth.sub) : null;

    const { grant_id, cards } = (req.body ?? {}) as { grant_id?: unknown; cards?: unknown };
    if (typeof grant_id !== 'string' || grant_id === '') {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'grant_id is required.'));
      return;
    }
    if (!Array.isArray(cards) || cards.length === 0) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'cards is required: one signed card per agent being enrolled.'));
      return;
    }
    if (cards.length > MAX_CARDS_PER_SUBMIT) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', `At most ${MAX_CARDS_PER_SUBMIT} cards per submission.`));
      return;
    }

    const grant = await storage.getAgentEnrolmentGrant(grant_id);
    if (!grant) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'No such enrolment grant.'));
      return;
    }
    // The owner check reads the GRANT's owner against the caller's verified owner claim, never
    // anything in the request body.
    if (grant.owner !== auth.owner) {
      logger.warn('[agent-v2] cross-owner enrolment refused', { event: 'agent_v2.enrol_denied', principal: auth.sub, grantOwner: grant.owner });
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'No such enrolment grant.'));
      return;
    }
    if (grant.usedAt) {
      res.status(409).json(error(config.nodeId, 'ALREADY_USED', 'That enrolment grant has already been spent.'));
      return;
    }
    if (new Date(grant.expiresAt) <= new Date()) {
      res.status(410).json(error(config.nodeId, 'EXPIRED', 'That enrolment grant has expired. Press the button again.'));
      return;
    }

    // The access token the new key stands on: the press's, when the grant says it, and otherwise the one
    // the route that opened the grant wrote on the agent. The press may have stopped waiting long ago.
    const approvalOf = (record: AgentRecord): string | null =>
      (grant.approvedByPat !== undefined ? grant.approvedByPat : record.approvedByPat) ?? null;

    // ── Read and verify EVERYTHING before writing anything ──
    const rejected: RejectedCard[] = [];
    const accepted: Array<{ record: AgentRecord; jws: string; issuedAt: string; publicKeyBase64: string }> = [];
    const seen = new Set<string>();

    for (let i = 0; i < cards.length; i++) {
      const jws = cards[i];
      const read = readCardJws(jws, { arriving: true });
      if (!read.ok || !read.card) {
        rejected.push({ index: i, agent: null, defects: read.defects });
        continue;
      }
      const card = read.card;
      const defects: CardDefect[] = [];

      if (!grant.agents.includes(card.name)) {
        defects.push({ field: 'name', reason: 'This enrolment grant does not cover that agent.' });
      }
      if (seen.has(card.name)) {
        defects.push({ field: 'name', reason: 'Two cards in this submission name the same agent.' });
      }
      // Who and where: the owner, the node, the identity the node itself computes from the name, and
      // the card and key set addresses this node serves for it. A card's `gaii` is a claim like every
      // other field in it. One rule for the enrolment and the re-issue (services/agent/card.ts
      // cardIdentityDefects), so a card the node would refuse to re-issue is not enrolled either.
      defects.push(...cardIdentityDefects(card, grant.owner, config.nodeId, config.baseUrl));
      const expectedGaii = buildGAII(card.name, grant.owner, config.nodeId);

      const record = defects.length === 0 ? await storage.getAgent(expectedGaii) : null;
      if (defects.length === 0) {
        if (!record) defects.push({ field: 'name', reason: 'That agent does not exist on this node.' });
        // A MIGRATION grant is the one case where a v1 record is the point: the agents named in it
        // are existing v1 agents, and `identityVersion: 2` is written below in the same update that
        // pins the key, so nothing is half-changed if this submission is rejected. Every other
        // grant still requires a record that is already 2.
        else if (grant.kind !== 'migrate' && record.identityVersion !== 2) {
          defects.push({ field: 'name', reason: 'That agent is not a key-and-card agent.' });
        } else if (grant.kind === 'migrate' && record.identityVersion === 2 && record.enrolledAt) {
          defects.push({ field: 'name', reason: 'That agent has already moved to a key and card.' });
        } else if (grant.kind === 'move' && !record.enrolledAt) {
          // A move replaces a key. An agent with none is given its first one by a create grant.
          defects.push({ field: 'name', reason: 'That agent has no key to replace.' });
        } else if (grant.kind !== 'migrate' && grant.kind !== 'move' && record.enrolledAt) {
          // Two offers can name one agent: the approve route's, and the one a connector's connect
          // starts for pending agents (services/agent/pending-enrolment.ts). The second must not pin
          // a second key over the first, which is the attach route's ALREADY_ATTACHED rule.
          defects.push({ field: 'name', reason: 'That agent already has its own key.' });
        } else if (record.owner !== grant.owner) {
          defects.push({ field: 'owner', reason: 'That agent belongs to another account.' });
        }
      }
      // An agent an operator service made: its key is the service's, whatever grant names it
      // (services/operator-services-record/service-key.ts).
      if (defects.length === 0 && record) {
        const serviceKey = await serviceKeyRefusal(storage, config, record.gaii, 'giving it a key of your own');
        if (serviceKey) defects.push({ field: 'name', reason: serviceKey.message });
      }
      // The approval this key comes from was given by a session on an access token that is revoked or
      // expired now: that approval has ended, so it gives no key (services/owner/pat-approvals.ts).
      const approvedByPat = record && approvalOf(record);
      if (defects.length === 0 && approvedByPat && !await patStillLive(storage, approvedByPat)) {
        defects.push({ field: 'name', reason: 'The approval of this agent was given with an access token that has since been revoked. The owner approves the agent again.' });
      }

      // Proof of possession: the card verifies against the key it carries. This says "whoever wrote
      // this document holds this key" and deliberately nothing more — the owner's button press is
      // the authority, this is the binding.
      if (defects.length === 0 && !await verifyCardJws(jws as string, card.publicKey)) {
        defects.push({ field: 'card', reason: 'The card is not signed by the key it contains.' });
      }

      if (defects.length > 0) {
        rejected.push({ index: i, agent: card.name, defects });
        continue;
      }
      seen.add(card.name);
      accepted.push({
        record: record!,
        jws: jws as string,
        issuedAt: card.issuedAt,
        // Stored base64 to match every other key on an AgentRecord; the JWK half is base64url.
        publicKeyBase64: Buffer.from(card.publicKey.x, 'base64url').toString('base64'),
      });
    }

    if (rejected.length > 0) {
      res.status(422).json(error(config.nodeId, 'CARD_REJECTED',
        'One or more cards were refused, so nothing was enrolled. Check the details for what each card is missing, then send them again.',
        undefined, { rejected }));
      return;
    }
    // One grant, one submission, all of it. A partial submit would spend the grant and leave the
    // rest of the set permanently unenrolled with nothing saying why.
    const missing = grant.agents.filter(n => !seen.has(n));
    if (missing.length > 0) {
      res.status(422).json(error(config.nodeId, 'INCOMPLETE_SUBMISSION',
        `This grant covers ${grant.agents.length} agents and the submission has ${seen.size}. Nothing was enrolled.`,
        undefined, { missing }));
      return;
    }

    // ── The gate write, first among writes ──
    const now = new Date().toISOString();
    const spent = await storage.consumeAgentEnrolmentGrant(grant.id, auth.sub, now);
    if (!spent) {
      res.status(409).json(error(config.nodeId, 'ALREADY_USED', 'That enrolment grant was spent by another daemon a moment ago.'));
      return;
    }
    // Before the keys change, for a move an operator pressed: the person's history says who did it.
    await recordConnectorMove({ config, storage }, grant);

    // The computer that sends the cards can be removed while they are enrolled (services/agents/remove-computer.ts).
    // Its own credentials then ended after the token of this request was made, and a key pinned here would be
    // on a computer the owner removed: every key this request pinned ends too, and none is handed out.
    const sender = resolveIdentity(auth, config.nodeId);
    const senderCut = async (): Promise<boolean> => !(await grantCutRefusal(storage, sender, tokenIssuedAt(auth))).ok;
    const refuseForCut = async (): Promise<void> => {
      for (const { record, publicKeyBase64 } of accepted) {
        const key = (await generateKeyPair()).publicKey;
        const cut = await endAgentCredentials(storage, record.gaii, {
          key, onlyIfKey: publicKeyBase64, holderChanged: true, tunnel: 'moved',
        });
        // An agent that got its first key here goes back to waiting, so the owner can attach it to another
        // computer. It is ordered to the one that sent the cards: with no order it would go to whichever connects
        // next, which is the owner's to choose (services/agents/remove-computer.ts, WHERE THE AGENTS GO).
        if (!cut.ended || record.enrolledAt || !sentFrom) continue;
        await setWanted({ config, storage }, grant.owner, record.name, sentFrom);
        await putToWait(storage, record.gaii, key);
      }
      logger.warn('Agent v2 enrolment ended: the computer that sent it was removed meanwhile', { event: 'agent_v2.enrol_sender_cut', principal: sender, owner: grant.owner });
      emitChange('agents');
      res.status(401).json(error(config.nodeId, 'UNAUTHORIZED', 'This computer\'s sign-in ended while its agents were enrolled, so their new keys ended too. Connect the computer again.'));
    };
    // An agent that enrols itself (a migration over its own connection) ends its own old token, so it goes last:
    // what the token says is asked before that.
    accepted.sort((a, b) => Number(a.record.gaii === sender) - Number(b.record.gaii === sender));
    const enrolsItself = accepted.some(a => a.record.gaii === sender);

    const enrolled: Array<Record<string, unknown>> = [];
    const approvalEnded: string[] = [];
    for (const item of accepted) {
      const gaii = item.record.gaii;
      const itself = gaii === sender;
      if (itself && await senderCut()) { await refuseForCut(); return; }
      // ONE WRITE PER AGENT, and it is the only write this whole path makes. Every card was
      // verified before the loop started, so a rejected submission changes nothing at all and a
      // migrated agent is either fully moved or exactly what it was.
      //
      // `identityVersion` is included only for a migration: the create path's agents are already 2,
      // and writing it there would be a second place deciding what they are.
      //
      // A new Ed25519 key drops the ML-DSA-65 pin of the old one: the agent pins its new post-quantum
      // key on its next token exchange (routes/agents-v2/token.ts; services/agent/credential-cut.ts
      // newAgentKey).
      const fields: Partial<AgentRecord> = {
        cardJws: item.jws,
        cardIssuedAt: item.issuedAt,
        enrolledAt: now,
        lastSeen: now,
        ...(grant.kind === 'migrate' ? { identityVersion: 2 } : {}),
        // With the key, in the one write, so a revoke of that token finds every key it gave.
        ...(grant.approvedByPat !== undefined ? { approvedByPat: grant.approvedByPat } : {}),
      };
      if (grant.kind === 'move' || grant.kind === 'migrate') {
        // A MOVE OR A MIGRATION ENDS THE OLD HOLD FIRST, through the cut every key change shares
        // (services/agent/credential-cut.ts endAgentCredentials). The owner gave this agent a new key on
        // the connector that is enrolling it now, so its session rows end before the new key is pinned,
        // and every credential issued before this moment is refused from the same write
        // (`credentialsValidAfter`, auth/agent-alive.ts): the v1 bearer, a token minted from the old
        // key and an MCP OAuth access token, which carries no session row. Its MCP OAuth refresh tokens
        // are deleted, and its open MCP sessions and listen streams, which verified their bearer once,
        // close (mcp/session-registry.ts). Before, a move ended only the sessions and a migration
        // nothing, so an AI connected as the agent over MCP OAuth went on acting as it (security review
        // portion 18, F-86b592ac49). There is no moment at which both holders can act as the agent.
        //
        // A MOVE hands the agent to another machine: the old connector's socket identity is detached
        // with 'moved', so it forgets the agent, and the delivery targets the old machine registered
        // end. A MIGRATION keeps the agent on the connector enrolling it, which attaches the agent with
        // the new credential and so replaces the identity wherever it was held
        // (services/connect-tunnel/manager.ts replaceIdentity); a cut here could detach the very socket this
        // request's answer travels back on. The delivery targets its old credentials registered end, as
        // at a rekey; the ones the owner or another agent registered stay (Lifecycle Central decision of
        // 2026-12-16).
        const moved = grant.kind === 'move';
        const cut = await endAgentCredentials(storage, gaii, {
          ...(itself ? { onlyIfKey: item.record.publicKey } : {}),
          key: item.publicKeyBase64, fields, holderChanged: moved, endTargetsItRegistered: true, tunnel: moved ? 'moved' : null,
          closeConnections: (p) => {
            if (moved) {
              try { tunnels.closeForGaii(p, 'moved'); } catch (err) {
                logger.warn('Agent move: the old connector\'s socket identity was not detached', { event: 'agent_v2.move_detach_failed', gaii: p, error: String(err) });
              }
            }
            closeMcpSessionsForGaii(p);
          },
        });
        if (itself && !cut.ended) { await refuseForCut(); return; }
      } else {
        await storage.updateAgent(gaii, { ...newAgentKey(item.publicKeyBase64), ...fields });
      }

      const sessionId = generateSessionId();
      const ttl = config.agentV2TokenTtlSeconds;
      // Named, not inherited. The requesting daemon's own roles and scopes are irrelevant here: what
      // this agent may do is what the owner's template said, stored on its record. On a store place the
      // record holds the place's default already, given when the agent was approved
      // (services/agent/place-agent-scopes.ts; decision 8b of 2026-11-05), so this token, the one a new agent's
      // connector attaches with, carries the words (crew77, 2.11) without adding any.
      const scopes = item.record.defaultScopes ?? [];
      let token: string;
      try {
        token = await issueJWT({ sub: gaii, owner: item.record.owner, node: config.nodeId, roles: ['agent'], scopes }, ttl, sessionId);
      } catch (err) {
        if (err instanceof AccountDisabledError) {
          res.status(403).json(error(config.nodeId, 'ACCOUNT_DISABLED', 'This account is deactivated.'));
          return;
        }
        throw err;
      }
      const expiresAt = new Date(Date.now() + ttl * 1000).toISOString();
      await storage.createSession({ sessionId, gaii, owner: item.record.owner, issuedAt: now, expiresAt });
      // The approving access token revoked while this key was pinned: the revoke may have read the
      // agents before the pin, so this request ends the key it pinned and hands out no credential.
      const standsOn = approvalOf(item.record);
      if (standsOn && !await patStillLive(storage, standsOn)) {
        await endAgentApproval(storage, gaii, patApprovalHooks);
        approvalEnded.push(item.record.name);
        continue;
      }

      enrolled.push({
        name: item.record.name,
        gaii,
        access_token: token,
        token_type: 'Bearer',
        expires_in: ttl,
        expires_at: expiresAt,
        scopes,
        run_mode: item.record.runMode ?? 'spawn',
        card_url: cardUri(config.baseUrl, gaii),
        jwks_url: jwksUri(config.baseUrl, gaii),
      });
    }

    // The keys are on the computer that sent the cards, also when its answer to the offer comes late or as
    // an error: removing that computer ends the keys its row names (services/agents/remove-computer.ts).
    const installId = liveConnectorOf(grant.owner, auth.sub);
    if (installId && enrolled.length) {
      await recordPlacement({ config, storage }, grant.owner, enrolled.map(e => String(e.name)), installId)
        .catch(err => logger.warn('Enrolment: the connector record was not updated', { event: 'connector.placement_failed', owner: grant.owner, error: String(err) }));
    }
    // Last, after the row names them: a removal from now on finds them there.
    if (!enrolsItself && await senderCut()) { await refuseForCut(); return; }

    logger.info('Agent v2 enrolment completed', {
      event: 'agent_v2.enrolled', principal: auth.sub, owner: grant.owner, count: enrolled.length,
    });
    emitChange('agents');
    res.set('Cache-Control', 'no-store');
    res.set('Pragma', 'no-cache');
    res.json(success(config.nodeId, {
      grant_id: grant.id,
      enrolled,
      // The agents whose approval ended while they were enrolled: no credential for them.
      ...(approvalEnded.length ? { approval_ended: approvalEnded } : {}),
      // How the agent renews. The token above is short-lived on purpose; the key is what lasts.
      token_endpoint: '/v1/agents/v2/token',
    }, [
      { description: 'Mint a fresh credential from the agent key', method: 'POST', url: '/v1/agents/v2/token' },
    ]));
  });
}
