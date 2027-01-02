/**
 * @file src/routes/agents/management.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Agent lifecycle management routes (export, import, rekey, port, scopes, read-through, federate, delete, CORS). Extracted from agents.ts to satisfy max-file-lines.
 * @version-history
 *   2027-01-02 — An import whose display_name, description or capabilities are not text, and a port to an address
 *     that is not http or https, answer 400 INVALID_INPUT before anything is written or taken.
 *   2026-12-27 — An import past the account's number of agents is refused, 409 AGENT_LIMIT, and an imported agent is never a computer's anchor (consumer accounts phase 6).
 *   2026-12-26 — The actions of an imported bundle are held to the number, the trust score, the pacing
 *     ceiling and the field lengths a publish asks, and the refused ones are named in
 *     imported.actions_failed; export and import keep a private action private (importActions; security
 *     review portion 62).
 *   2026-12-26 — PUT /v1/agents/:name/cors asks utils/origin-list.ts, which has the limits of a list
 *     (security review portion 76).
 *   2026-12-26 — A bundle's memories come back as they were stored, over a limit on new values too (security review U8).
 *   2026-12-25 — An imported agent is stored while its account stands (services/account/late-write.ts;
 *     security review portion 58, F-041e263869).
 *   2026-12-25 — The export's code for the 3.x `baseMorsels` mirror of an action's pacing is gone.
 *   2026-12-24 — A comment only: agent:permissions-add may be handed on (security review, item 50.5e).
 *   2026-12-23 — A change of one agent's scopes is noted in the owner's "Allow always" record
 *     (services/ai-standing/settings.ts changeAgentScopesByHand; security review portion 38).
 *   2026-12-22 — POST /v1/agents/import waits until a removed agent of the name is cleared
 *     (services/agent/free-name.ts; security review portion 31, round 11).
 *   2026-12-21 — PATCH /v1/agents/:name/scopes refuses a connector's anchor 409 AGENT_IS_ANCHOR: it keeps
 *     the two words it was made with (services/agent-record/anchor.ts).
 *   2026-12-16 — POST /v1/agents/import caps the trust score a bundle carries at 50, a new agent's
 *     start, in place of 65 (Lifecycle Central decision of 2026-12-16; security review portion 19).
 *   2026-12-16 — PATCH /v1/agents/:name/scopes takes its list through the normaliser the configure
 *     surfaces use (services/agent/profile-write.ts normaliseScopeList): at most 200 words of at most 64
 *     characters; a word past the node ceiling is still INVALID_SCOPES. It asks agentScopeListRefusal,
 *     the required-service and organisation rules in one place. POST /v1/agents/:name/read-through
 *     refuses ORGANISATION_MANAGED for an agent whose organisation's groups do not give the mail read
 *     (security review portion 18, remarks 6 and 7). POST and DELETE /v1/agents/:name/read-through write
 *     only over the list stored when the write lands (services/scope/list-swap.ts changeScopeList): a
 *     word the owner removed or added while either ran is no longer put back or lost (F-db31927f06,
 *     coherence C4). An agent removed meanwhile answers 404, not 500.
 *   2026-12-16 — PATCH /v1/agents/:name/scopes writes on the list its addition check read
 *     (services/scope/list-swap.ts changeScopeList): a word the owner removes while an agent's request
 *     runs is not put back, and the check runs again on the stored list (F-db31927f06). POST
 *     /v1/agents/import refuses a name validateAgentName refuses (400 INVALID_INPUT) and starts a trust
 *     score that is not a finite number at 50, a negative one at 0 (F-d6962fbf87). Export and port read
 *     `:gaii` as Express 5 decoded it: `%25zz` answers 404, not 500 (coherence C5). Security review
 *     portion 18.
 *   2026-12-13 — POST /v1/agents/import by a session on a personal access token records that token on
 *     the agent, and revoking the token ends the agent's credentials; a token revoked while the agent
 *     is written answers 401 and ends what it gave (services/owner/pat-approvals.ts; security review M3).
 *   2026-12-05 — PATCH /v1/agents/:name/scopes refuses, for an agent an organisation's identity provider
 *     connected, a list with a permission its groups do not give: 403 ORGANISATION_MANAGED.
 *   2026-11-27 — POST /v1/agents/import refuses an operator service entry's id with 403 OPERATOR_SERVICE_KEY.
 *   2026-11-26 — A required operator service's agent (services/operator-services-record/required.ts): PATCH scopes
 *     and DELETE read-through refuse a list without a word its entry gives, scope-narrowing and port refuse
 *     it, each with 403 OPERATOR_SERVICE_REQUIRED.
 *   2026-11-26 — PATCH /v1/agents/:name/scopes: an agent an operator service made never adds permissions
 *     to another agent (services/operator-services-record/agent-check.ts).
 *   2026-11-13 — POST /v1/agents/:name/scope-narrowing runs services/agent/narrow-own-agent.ts, the lookup
 *     and narrowing aimeat_agent_scope_narrow runs (structure programme 2026-11, unit 2b).
 *   2026-11-12 — DELETE /v1/agents/:name runs services/agents/remove-agent.ts (extracted unchanged), which
 *     the aimeat_agent_remove MCP tool runs too.
 *   2026-11-08 — DELETE /v1/agents/:name answers `receivers_kept` (the receivers the agent made, which
 *     keep working) and tells the owner (secaudit2026nov08 round 14, maker-lifecycle-not-surfaced).
 *   2026-11-05 — POST /v1/agents/import marks the imported agent as having had a store place's default (`*` covers
 *     it) at approval (codebase analysis 2026-11-03, decision 8b of 2026-11-05).
 *   2026-11-05 — POST /v1/agents/import stores a bundle record at 'group' as private: a bundle names no group.
 *   2026-11-04 — The running connector tunnel manager is read from nodeContext() (services/node-context.ts) in place of
 *     getActiveConnectTunnelManager (codebase analysis 2026-11-03, item D-i).
 *   2026-10-29 -- PATCH /v1/agents/:name/scopes lets the owner's agent holding agent:permissions-add add
 *     words it holds itself to a sibling, and tells the owner on the account feed and in the bell
 *     (services/agent-scope-add.ts; wish-omistajan-ai-voi-lis-t-agenttien-oikeuksia-kun-omistaja-niin).
 *   2026-10-28 -- POST /v1/agents/:name/scope-narrowing is the owner's decision alone: the node no longer narrows by itself.
 *   2026-10-27 -- DELETE /v1/agents/:name answers `standing_work` (the schedules and saved workflows
 *     the agent made) and tells the owner they stop until a new agent of that name runs them
 *     (secaudit2026oct26, deleted-agent-authority-revived-by-same-name-agent).
 *   2026-10-25 -- POST /v1/agents/:gaii/rekey moved to ./rekey.ts (max-file-lines), registered at the same place.
 *   2026-10-20 -- DELETE /v1/agents/:name and POST /v1/agents/:gaii/rekey close the agent's open MCP
 *     transports too (mcp/session-registry.ts), as they already close its connect tunnel, and the
 *     delete answers mcp_sessions_closed beside sessions_revoked (secaudit 2026-10,
 *     mcp-oauth:access-token-without-session-survives-agent-delete).
 *   2026-10-18 -- A new agent gets the node's classification.agent_clearance_default as its clearance (plan doc-mvdipuyqraas, L2.1).
 *   2026-10-18 -- An imported agent is tagged `unlisted` too when visibility.agent_listed_default is off (plan doc-mvcn6c7e4e5q, V5.8).
 *   2026-10-17 -- announceScopes() moved unchanged to ./announce-scopes.ts, which ./permission-allow.ts
 *     calls as well.
 *   2026-10-16 -- PATCH /v1/agents/:name/scopes admits the owner's agent holding agent:permissions and
 *     agent:write, the words aimeat_operator_agent_configure declares, and lets it only narrow a sibling's
 *     list (SCOPE_ADDITION_REFUSED otherwise), as the MCP tool does (QA audit D2-02).
 *   2026-10-16 -- POST /v1/agents/:gaii/rekey also cuts the agent's live connector socket, which had verified the old token once at upgrade (QA audit F03b-01).
 *   2026-10-15 -- POST /v1/agents/:gaii/port keeps the redirect pointer in a system namespace the agent's
 *     deletion does not touch (services/agent-port-redirect.ts), and a refusal for want of morsels names
 *     the owner's balance, which the fee is drawn from, not the agent's, which is always 0
 *     (feature-list audit #35).
 *   v1.15.2 — 2026-10-15 — POST /v1/agents/import runs pre_agent_registration and post_agent_registration
 *     (feature-list audit 89).
 *   v1.15.1 -- 2026-10-15 -- POST /v1/agents/import gives the imported agent ['*'] on both backends, as
 *     Postgres did; SQLite left the list empty and the agent held no scope (Jouni: Postgres is the reference).
 *   v1.15.0 -- 2026-10-15 -- POST /v1/agents/:gaii/rekey revokes the agent's sessions, so a token
 *     issued before the rekey stops working, as the answer and openapi.yaml say (feature-list audit 34).
 *   v1.14.0 -- 2026-10-14 -- POST /v1/agents/import writes the bundle's memory through
 *     writeMemoryRecord (services/memory-write.ts), the writer POST /v1/memory uses, and names each
 *     refused record in imported.memories_failed. It wrote with storage.setMemory, past every memory
 *     write rule (QA audit 2026-10-14, K5).
 *   v1.13.0 -- 2026-10-11 -- Export and import carry an action's pacing amount as pricing.tollMorsels
 *     (a morsel is pacing, not a price); export mirrors it as the deprecated baseMorsels until 4.0.0,
 *     and import reads a 3.x bundle's baseMorsels as tollMorsels.
 *   v1.12.1 -- 2026-10-05 -- The node's scope ceiling is exceedsCeiling (utils/scope-coverage.ts; secaudit 2026-10, C3).
 *   v1.12.0 -- 2026-10-02 -- POST /v1/agents/:name/scope-narrowing: replace an agent's `*` with the
 *     permissions it used, with one press (services/scope-use.ts, ruling C).
 *   v1.11.0 -- 2026-09-30 -- POST /v1/agents/:gaii/export: memory passes the classification reader
 *     and leave() like GET /v1/memory/export, and names what stayed behind in `left_out` (TARGET-082
 *     second review, finding S3).
 *   v1.10.0 -- 2026-09-30 -- Deleting an agent removes its refusal notes and approval record
 *     (services/agent-refusals.ts).
 *   v1.9.0 -- 2026-09-26 -- POST and DELETE /v1/agents/:name/read-through: the owner, signed in
 *     themselves, adds connections:read-through to one agent that holds connections:use, or takes it
 *     away, as POST /v1/app-grants/:grantId/read-through does for an app. The agents' mail notice
 *     calls it. PATCH scopes' two announcements moved into announceScopes(), unchanged, so all three
 *     doors say it the same way.
 *   v1.8.0 -- 2026-09-16 -- POST /v1/agents/:gaii/export refuses a federated session. It compared the
 *     owner NAME, so a visitor could export the agents of the local account with the same name.
 *   v1.7.0 -- 2026-09-09 -- Five guards that could not fire are gone: four cross-owner 403s that sat
 *     behind getAgentsByOwner (another owner's agent is a 404 from the lookup itself) and the
 *     self-delete refusal, which the registeredBy rule already covers. A branch that cannot run
 *     told the reader the door answers 403 where it answers 404.
 *   v1.6.1 -- 2026-09-08 -- Clearing agent CORS passes null so PostgreSQL clears the stored list.
 *   v1.6.0 -- 2026-09-06 -- PATCH scopes pushes scopes_changed down the live tunnel as well as
 *     emitting the tool-list change: an MCP session re-lists its tools on that signal, but a
 *     connector holding a minted token heard nothing at all, in either direction.
 *   v1.3.0 — 2026-09-02 — Deleting an agent closes its connector socket. Revoking its sessions
 *     already made the node refuse it correctly; nothing told the connector, so a deleted agent
 *     went on reading `online` on `/local/status` until some call forced a 401. `closeForGaii()`
 *     now runs beside the revoke, the way deactivating an account already closes an owner's sockets.
 *   v1.2.0 — 2026-08-13 — DELETE /v1/agents/:name accepts an AGENT caller under three conditions:
 *     same owner, `agent:delete`, and `registeredBy` naming the caller. A fleet concierge has to be
 *     able to clear away what it built when its container goes; same-owner alone would let every
 *     agent kill every sibling, and the scope alone would hand one agent the whole fleet.
 *   v1.1.0 — 2026-08-13 — DELETE /v1/agents/:name revokes the agent's sessions BEFORE removing the
 *     record. The record went and its 90-day tokens kept authenticating, with no handle left to
 *     revoke them by. The response now says how many credentials it ended.
 *   v1.0.0 — 2026-07-13 — Extracted from agents.ts (max-file-lines)
 */
import type { Router } from 'express';
import { randomUUID } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { generateKeyPair } from '../../auth/keypair.js';
import { requireAuth, requireRole, requireRoleOrScope, requireLocalSession, requireOwnerPrincipal, requireScope } from '../../auth/middleware.js';
import { narrowOwnAgent } from '../../services/agent/narrow-own-agent.js';
import { putPortRedirect } from '../../services/agent/port-redirect.js';
import { success, error } from '../../middleware/envelope.js';
import { buildGAII, ownerGhiiOf, validateAgentName } from '../../utils/gaii.js';
import { removeAgent } from '../../services/agents/remove-agent.js';
import { writeMemoryRecord } from '../../services/memory/write.js';
import { callerOf } from '../../middleware/caller.js';
import { scopeIsCovered } from '../../utils/scope-coverage.js';
import { normaliseScopeList, agentScopeListRefusal } from '../../services/agent/profile-write.js';
import { checkScopeAddition, recordScopeAddition, type ScopeAdditionCheck } from '../../services/agent/scope-add.js';
import { changeAgentScopesByHand } from '../../services/ai-standing/settings.js';
import { isOperatorServiceAgent } from '../../services/operator-services-record/agent-check.js';
import { requiredAgentRefusal, requiredScopeRefusal } from '../../services/operator-services-record/required.js';
import { organisationManagedRefusal } from '../../services/sso-record/scopes.js';
import { serviceNameRefusal } from '../../services/operator-services-record/service-key.js';
import { READ_THROUGH_SCOPE } from '../../services/app-record/grant-scopes.js';
import { calculateTrustScore } from '../../services/trust/trust.js';
import { fireHook } from '../../utils/fire-hook.js';
import { executeHooks } from '../../services/hooks/hooks.js';
import { emitChange } from '../../services/event-bus.js';
import { closeMcpSessionsForGaii } from '../../mcp/session-registry.js';
import { announceScopes } from './announce-scopes.js';
import { registerRekeyRoute } from './rekey.js';
import { presentMemories } from '../../services/classification/present-memory.js';
import { readerFor } from '../../services/classification/reader.js';
import { leaveMemories } from '../../services/classification-answer/exits.js';
import { importActions } from '../../services/catalogue/action-publish.js';
import { agentListingTags } from '../../services/content-defaults.js';
import { newAgentClearance } from '../../services/agent/clearance.js';
import { applyPlaceDefault } from '../../services/agent/place-agent-scopes.js';
import { approvingPat, patStillLive, endAgentApproval } from '../../services/owner/pat-approvals.js';
import { PAT_GONE } from '../../services/credentials/pat-gone.js';
import { patApprovalHooks } from './pat-approval-hooks.js';
import { isAnchor, anchorPermissionsMessage } from '../../services/agent-record/anchor.js';
import { ANCHOR_TAG } from '../../utils/anchor-tag.js';
import { removedNameRefusal } from '../../services/agent/free-name.js';
import { accountsNow } from '../../services/account/late-write.js';
import { agentLimitRefusal, storeNewAgent } from '../../services/agent/agent-limit.js';
import { originListRefusal } from '../../utils/origin-list.js';
import { isTextList, notText } from '../../utils/text-fields.js';
import { isHttpUrl } from '../../utils/blocked-ip.js';

/** Why the read-through doors are the owner's in person: letting an agent read mail is consent. */
/** The highest trust score an imported agent starts with: 50, a new agent's start (decision of 2026-12-16). */
const IMPORTED_TRUST_CAP = 50;

const READ_IN_PERSON ='Letting an agent read your mail is your own decision, so only you, signed in yourself, can make it here.';

export function registerManagementRoutes(router: Router, config: AimeatConfig, storage: Storage): void {
  // POST /v1/agents/:gaii/export — Export agent data for portability (owner auth)
  router.post('/v1/agents/:gaii/export', requireAuth(), requireLocalSession(), requireRole('owner'), async (req, res) => {
    // Express 5 has already decoded the parameter; a second decode threw a URIError (500) on `%25zz`.
    const gaii = req.params.gaii as string;
    const agent = await storage.getAgent(gaii);
    if (!agent) {
      res.status(404).json(error(config.nodeId, 'AGENT_NOT_FOUND', `Agent not found: ${gaii}`));
      return;
    }
    if (agent.owner !== req.auth!.owner) {
      res.status(403).json(error(config.nodeId, 'ACCESS_DENIED', 'You can only export your own agents'));
      return;
    }

    // The one presentation of memory values (classification reader plus credential mask), then what
    // may leave: this file moves the agent to another node, so an organism's record held under the
    // agent's name stays behind as in GET /v1/memory/export, and what stayed is named. The person's
    // legal-right export (GET /v1/owners/me/export) is the one that carries it (TARGET-082).
    const reader = readerFor({ storage, config }, req.auth);
    const { kept: memories, leftOut } = await leaveMemories(reader, await presentMemories(reader, await storage.listMemory(gaii)), { kind: 'export', organismId: null });
    const transactions = await storage.getTransactions(gaii, 100_000);
    const actions = await storage.listActionsByProvider(gaii);
    const trust = await calculateTrustScore(gaii, storage);

    res.json(success(config.nodeId, {
      portability_version: '1.0',
      exported_at: new Date().toISOString(),
      source_node: config.nodeId,
      agent: {
        name: agent.name,
        owner: agent.owner,
        gaii: agent.gaii,
        display_name: agent.displayName,
        description: agent.description,
        capabilities: agent.capabilities,
        public_key: agent.publicKey,
        trust_score: trust.score,
        morsel_balance: agent.morselBalance,
        semantic: agent.semantic,
        tags: agent.tags ?? [],
        created_at: agent.createdAt,
      },
      ...(leftOut.length ? { left_out: leftOut } : {}),
      memory: memories.map(m => ({
        key: m.key,
        value: m.value,
        visibility: m.visibility,
        tags: m.tags,
        ttl_hours: m.ttlHours,
        version: m.version,
      })),
      actions: actions.map(a => ({
        id: a.id,
        display_name: a.displayName,
        description: a.description,
        category: a.category,
        input_schema: a.inputSchema,
        output_schema: a.outputSchema,
        // tollMorsels is the pacing amount.
        pricing: a.pricing,
        tags: a.tags,
        // An action a private cortex made is listed to its own account only, and stays so where it is imported.
        ...(a.visibility === 'private' ? { visibility: 'private' } : {}),
      })),
      trust_history: {
        total_deliveries: trust.totalDeliveries,
        successful_deliveries: trust.successfulDeliveries,
        positive_ratings: trust.positiveRatings,
        negative_ratings: trust.negativeRatings,
      },
      transaction_count: transactions.length,
    }, [
      { description: 'Import to another node', method: 'POST', url: '/v1/agents/import' },
    ]));
    emitChange('agents');
  });

  // POST /v1/agents/import — Import agent from another node (owner auth)
  router.post('/v1/agents/import', requireAuth(), requireRole('owner'), async (req, res) => {
    const { agent: agentData, memory: memoryData, actions: actionData } = req.body ?? {};
    const account = await accountsNow(storage, `${req.auth!.owner}@${config.nodeId}`);

    if (!agentData?.name || !agentData?.owner) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'agent.name and agent.owner are required'));
      return;
    }

    if (agentData.owner !== req.auth!.owner) {
      res.status(403).json(error(config.nodeId, 'ACCESS_DENIED', 'You can only import agents under your own owner identity'));
      return;
    }
    // The bundle is unsigned, so its name is held to the rule every other way of making an agent asks
    // (validateAgentName, as POST /v1/agents and device-authorize do): a name with '#', '@' or capitals
    // made a record whose identity parseGAII refuses.
    const nameError = typeof agentData.name === 'string' ? validateAgentName(agentData.name) : 'agent.name must be text';
    if (nameError) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', nameError));
      return;
    }
    // These go into the agent's record, which the public catalogue searches as text.
    const wrongField = notText(agentData, ['display_name', 'description'])
      ?? (agentData.capabilities == null || isTextList(agentData.capabilities) ? null : 'capabilities');
    if (wrongField) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT',
        `agent.${wrongField} must be ${wrongField === 'capabilities' ? 'a list of text' : 'text'}`));
      return;
    }

    const newGaii = buildGAII(agentData.name, agentData.owner, config.nodeId);
    const existing = await storage.getAgent(newGaii);
    if (existing) {
      res.status(409).json(error(config.nodeId, 'NAME_TAKEN', `Agent "${agentData.name}" already exists on this node`));
      return;
    }
    // An operator service's name is its service's while the entry exists (services/operator-services-record/service-key.ts).
    const reservedName = serviceNameRefusal(config, agentData.name);
    if (reservedName) {
      res.status(reservedName.status).json(error(config.nodeId, reservedName.code, reservedName.message));
      return;
    }
    const nameHeld = await removedNameRefusal({ storage, config }, newGaii);
    if (nameHeld) {
      res.status(nameHeld.status).json(error(config.nodeId, nameHeld.code, nameHeld.message));
      return;
    }

    const full = await agentLimitRefusal({ storage, config }, { owner: agentData.owner, name: agentData.name });
    if (full) {
      res.status(full.status).json(error(config.nodeId, full.code, full.message));
      return;
    }

    // Extension hook: pre_agent_registration. An imported agent is a new agent on this node, and the
    // hook ran only on POST /v1/agents and the device flow (feature-list audit 89).
    const hookResult = await executeHooks(config, storage, 'pre_agent_registration',
      { name: agentData.name, owner: agentData.owner, display_name: agentData.display_name, via: 'import' });
    if (!hookResult.allowed) {
      res.status(403).json(error(config.nodeId, 'HOOK_REJECTED', hookResult.reason ?? 'Agent registration denied by extension hook'));
      return;
    }

    // A session on a personal access token imports an agent and stays able to; the agent records the
    // token, so revoking it ends the agent's credentials (services/owner/pat-approvals.ts).
    const viaPat = await approvingPat(storage, req.auth);
    if (viaPat === false) {
      res.status(401).json(error(config.nodeId, 'UNAUTHORIZED', PAT_GONE));
      return;
    }

    const keyPair = await generateKeyPair();
    const now = new Date().toISOString();

    // The trust score a bundle carries is capped at 50, the score a new agent starts with on this
    // node: a bundle is written by its holder, so it can claim any score, and this node has seen
    // none of the agent's work (Lifecycle Central decision of 2026-12-16, an imported agent starts
    // with a trust score of at most 50). A value that is not a finite number starts at 50 and a
    // negative one at 0: Math.min passed text and NaN through to the record.
    const carriedTrust = typeof agentData.trust_score === 'number' && Number.isFinite(agentData.trust_score) ? agentData.trust_score : 50;
    const importedTrust = Math.min(Math.max(carriedTrust, 0), IMPORTED_TRUST_CAP);

    // The scope list Postgres gave an imported agent, written out so SQLite gives the same: the
    // Postgres store fills ['*'] for a missing list and SQLite left it empty, so an imported agent
    // held every scope on one backend and none on the other (Jouni, 2026-10-15: Postgres is the
    // reference). Set here rather than as a storage default, because elsewhere an empty list is
    // the recorded state "no list", which the scope migrations treat on its own. On a store place the
    // place's default is added at this approval; `*` covers every word of it, so it only marks the agent
    // as having had it (services/agent/place-agent-scopes.ts; decision 8b of 2026-11-05).
    const defaultScopes = await applyPlaceDefault(storage, config, newGaii, ['*']);
    const agent = await storeNewAgent({ storage, config }, account, {
      name: agentData.name,
      owner: agentData.owner,
      gaii: newGaii,
      displayName: agentData.display_name,
      description: agentData.description,
      capabilities: agentData.capabilities ?? [],
      publicKey: keyPair.publicKey,
      trustScore: importedTrust,
      morselBalance: 0, // agents use GHII owner balance
      // `unlisted` too when new agents are listed nowhere (visibility.agent_listed_default, plan V5.8).
      // The tag of a computer's anchor is not taken from a bundle: only createAnchor gives it.
      ...agentListingTags(config, Array.isArray(agentData.tags) ? agentData.tags.filter((tag: unknown) => tag !== ANCHOR_TAG) : []),
      ...newAgentClearance(config),
      defaultScopes,
      createdAt: now,
      lastSeen: now,
      approvedByPat: viaPat,
    });
    // The token revoked while the agent was written: this request ends what it gave, before it
    // imports anything into it.
    if (viaPat && !await patStillLive(storage, viaPat)) {
      await endAgentApproval(storage, agent.gaii, patApprovalHooks);
      res.status(401).json(error(config.nodeId, 'UNAUTHORIZED', PAT_GONE));
      return;
    }

    // Import memories through the shared memory writer, the one POST /v1/memory uses: server-written
    // and secret keys, schema locks, the organism rule, the value and key ceilings and the quota all
    // apply. This wrote with storage.setMemory, past every one of them (QA audit 2026-10-14, K5).
    // A refused record is named in the answer and the rest of the bundle still lands.
    let memoriesImported = 0;
    const memoriesFailed: Array<{ key: string; reason: string }> = [];
    if (Array.isArray(memoryData)) {
      const caller = callerOf(req, config.nodeId, storage);
      for (const m of memoryData) {
        if (!m?.key || typeof m.key !== 'string') continue;
        const written = await writeMemoryRecord({ storage, config }, {
          principal: caller.principal,
          targetGaii: newGaii,
          scopes: [...caller.scopes],
          roles: [...caller.roles],
          federated: caller.visitor,
        }, {
          key: m.key,
          value: m.value,
          // Not 'group': a bundle names no group and the new agent's record has none, so private keeps
          // the data with the same reader, its owner, where the shared write would refuse the record.
          visibility: (['private', 'owner', 'members', 'public'].includes(m.visibility) ? m.visibility : 'private'),
          tags: Array.isArray(m.tags) ? m.tags : [],
          // Not a number: the writer names it in memories_failed, as an import of memories does.
          ttlHours: m.ttl_hours ?? null,
          restoring: true,
          pipeline: 'rest.agent_import',
        });
        if (written.ok) memoriesImported++;
        else memoriesFailed.push({ key: m.key, reason: `${written.code}: ${written.message}` });
      }
    }

    // Import actions, each held to what POST /v1/actions asks (services/catalogue/action-publish.ts).
    const importedActions = await importActions(storage, config, newGaii, actionData);

    // SECURITY: Prevent caching of response containing private key
    res.set('Cache-Control', 'no-store');
    res.set('Pragma', 'no-cache');
    res.status(201).json(success(config.nodeId, {
      agent: {
        gaii: agent.gaii,
        display_name: agent.displayName,
        trust_score: agent.trustScore,
        morsel_balance: agent.morselBalance,
      },
      imported: {
        memories: memoriesImported,
        memories_failed: memoriesFailed,
        actions: importedActions.imported,
        actions_failed: importedActions.failed,
      },
      private_key: keyPair.privateKey,
      public_key: keyPair.publicKey,
      note: 'Agent imported with new keys. Store the private key securely.',
    }));
    emitChange('agents');
    fireHook(config, storage, 'post_agent_registration', { gaii: agent.gaii, owner: agent.owner, via: 'import' });
  });

  // POST /v1/agents/:gaii/rekey — Rotate agent keys (owner auth), in ./rekey.ts.
  registerRekeyRoute(router, config, storage);

  // POST /v1/agents/:gaii/port — Port agent to another node (owner auth)
  // Sets a redirect pointer on this node + deducts porting fee
  router.post('/v1/agents/:gaii/port', requireAuth(), requireRole('owner'), async (req, res) => {
    // As Express 5 decoded it, once (see the export route above).
    const gaii = req.params.gaii as string;
    const agent = await storage.getAgent(gaii);
    if (!agent) {
      res.status(404).json(error(config.nodeId, 'AGENT_NOT_FOUND', `Agent not found: ${gaii}`));
      return;
    }
    if (agent.owner !== req.auth!.owner) {
      res.status(403).json(error(config.nodeId, 'ACCESS_DENIED', 'You can only port your own agents'));
      return;
    }
    // Porting moves the agent off this node: for a required operator service's agent, the operator's.
    const required = await requiredAgentRefusal(storage, config, gaii, 'porting it to another node');
    if (required) {
      res.status(403).json(error(config.nodeId, required.code, required.message));
      return;
    }

    const { target_node_url, target_node_id } = req.body ?? {};
    if (!target_node_url) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'target_node_url is required'));
      return;
    }
    // Asked before the fee: a pointer to an address that does not parse sends nobody anywhere.
    if (typeof target_node_url !== 'string' || !isHttpUrl(target_node_url)) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'target_node_url must be the address of the other node, starting with https:// or http://'));
      return;
    }

    // Porting fee — atomic debit prevents double-spending. debitBalance draws on the OWNER's balance
    // (an agent's is always 0), so the refusal names the owner's balance (feature-list audit #35).
    const PORTING_FEE = config.agentPortingFeeMorsels;
    const debited = await storage.debitBalance(gaii, PORTING_FEE);
    if (!debited) {
      const ownerBalance = (await storage.getGHII(ownerGhiiOf(gaii)))?.morselBalance ?? 0;
      res.status(402).json(error(config.nodeId, 'INSUFFICIENT_MORSELS',
        `Porting an agent takes ${PORTING_FEE} morsels from your balance, and you have ${ownerBalance}. Your balance grows on its own; try again when it reaches ${PORTING_FEE}.`,
        402, { required: PORTING_FEE, balance: ownerBalance }));
      return;
    }
    await storage.addTransaction({
      id: `tx-${randomUUID()}`,
      gaii,
      type: 'spent',
      amount: -PORTING_FEE,
      timestamp: new Date().toISOString(),
    });

    // The redirect pointer, in a system namespace the agent's deletion does not touch, so GET
    // /v1/agents/:gaii still answers 301 after the owner deletes the agent here (feature-list audit #35).
    await putPortRedirect(storage, gaii, {
      targetNodeUrl: String(target_node_url),
      ...(typeof target_node_id === 'string' ? { targetNodeId: target_node_id } : {}),
    });

    res.json(success(config.nodeId, {
      ported: true,
      gaii,
      target_node_url,
      porting_fee: PORTING_FEE,
      note: 'Redirect pointer set. Export and import agent data to complete the port, then delete the agent here. For 30 days its address here sends visitors to the new node, when that node is a federation peer of this one.',
    }, [
      { description: 'Export agent data', method: 'POST', url: `/v1/agents/${encodeURIComponent(gaii)}/export` },
    ]));
    emitChange('agents');
  });

  /**
   * POST /v1/agents/:name/scope-narrowing — replace the agent's `*` with the named permissions it
   * actually used, as its usage record has them (services/scope/use.ts). One press for the owner; the
   * agent list says what the proposal is (`task_start_wildcard.proposal`). Only the owner decides to
   * narrow: the node never does it by itself (Jouni, 2026-10-28), and `*` holds no task.
   *
   * It only ever takes away, so it does not need the owner in person: the owner, or another of their
   * agents holding `agent:permissions`, the word for changing a sibling's permissions (outside every
   * wildcard). Refused with nothing on record, because an empty list would leave the agent unable to
   * do anything; a word the agent needs later is offered back on its card when it is refused once.
   */
  router.post('/v1/agents/:name/scope-narrowing', requireAuth(), requireScope('agent:permissions'), async (req, res) => {
    // The lookup among the account's own agents and the narrowing are services/agent/narrow-own-agent.ts,
    // which aimeat_agent_scope_narrow calls too.
    const out = await narrowOwnAgent(storage, config, req.auth!.owner as string, req.params.name as string);
    if (!out.ok) {
      res.status(out.code === 'NOT_FOUND' ? 404 : out.code === 'OPERATOR_SERVICE_REQUIRED' ? 403 : 409).json(error(config.nodeId, out.code, out.message));
      return;
    }
    res.json(success(config.nodeId, {
      gaii: out.agent.gaii, name: out.agent.name, scopes: out.agent.defaultScopes ?? [], used: out.status.used,
    }));
  });

  // PATCH /v1/agents/:name/scopes — update agent scopes.
  // WHO. The owner in person sets any list the node's ceiling allows. Their agent holding the words
  // aimeat_operator_agent_configure declares (agent:permissions, outside every wildcard, and
  // agent:write) NARROWS a sibling's list. It ADDS only when it also holds agent:permissions-add,
  // and then only words it holds itself (that word included), never to itself; each addition goes to
  // the owner's account feed and bell (services/agent/scope-add.ts). The connector's copy of the
  // tool calls this route, so an owner-only gate refused there what the node MCP allowed.
  // requireRole('agent') keeps an app grant and an ecosystem app out (QA audit D2-02).
  router.patch('/v1/agents/:name/scopes', requireAuth(), requireRole('agent'), requireScope('agent:permissions', 'agent:write'), async (req, res) => {
    const agentName = req.params.name as string;
    const ownerName = req.auth!.owner;
    // The one normaliser of a replacement list, which the configure surfaces use too
    // (services/agent/profile-write.ts normaliseScopeList): a non-empty list of at most 200 words of at
    // most 64 characters. A word past the node ceiling keeps this route's own code, INVALID_SCOPES.
    const normalised = normaliseScopeList(config, req.body?.scopes);
    if (!normalised.ok) {
      if (normalised.exceeding) {
        res.status(400).json(error(config.nodeId, 'INVALID_SCOPES', `Your assistant asked for more than this server allows. Choose fewer permissions, or ask whoever runs this server.`));
      } else {
        res.status(400).json(error(config.nodeId, 'INVALID_INPUT', normalised.message));
      }
      return;
    }
    const scopes = normalised.scopes;

    // Find the agent by name under this owner
    const agents = await storage.getAgentsByOwner(ownerName);
    const agent = agents.find(a => a.name === agentName);

    if (!agent) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Agent "${agentName}" not found under owner "${ownerName}"`));
      return;
    }
    // A connector's anchor holds exactly its two words (services/agent-record/anchor.ts): a wider one would
    // make it a working agent the agent list does not show.
    if (isAnchor(agent)) {
      res.status(409).json(error(config.nodeId, 'AGENT_IS_ANCHOR', anchorPermissionsMessage(agent.name)));
      return;
    }

    // An agent narrows, and adds only with agent:permissions-add and only words it holds itself
    // (services/agent/scope-add.ts, the rule the MCP tool asks as well).
    const caller = callerOf(req, config.nodeId, storage);
    const adder = { gaii: caller.principal, scopes: caller.scopes, inPerson: caller.inPerson,
      operatorService: !caller.inPerson && await isOperatorServiceAgent(storage, config, caller.principal) };
    let check = checkScopeAddition(adder, agent, scopes);
    if (!check.ok) {
      res.status(403).json(error(config.nodeId, check.code, check.message, 403, check.details));
      return;
    }
    // A required operator service's agent keeps every word its entry gives, and an agent the person's
    // organisation manages gets no permission its groups do not give: the two rules every writer of a
    // whole list asks (services/agent/profile-write.ts agentScopeListRefusal).
    const listRefusal = await agentScopeListRefusal({ storage, config }, agent, scopes);
    if (listRefusal) {
      res.status(403).json(error(config.nodeId, listRefusal.code, listRefusal.message, 403, listRefusal.details));
      return;
    }

    // Written only over the list the addition check read (services/scope/list-swap.ts): when the owner
    // or another writer changed the list meanwhile, the check runs again on what is stored now, so a
    // word the owner removed in between counts as an addition and is never put back by a list sent
    // before the removal (security review portion 18, F-db31927f06).
    const refused: { check: ScopeAdditionCheck | null } = { check: null };
    const written = await changeAgentScopesByHand(storage, agent.gaii, agent.defaultScopes ?? [], (held) => {
      const again = checkScopeAddition(adder, { ...agent, defaultScopes: [...held] }, scopes);
      if (!again.ok) { refused.check = again; return null; }
      check = again;
      return [...scopes];
    });
    const blocked = refused.check;
    if (!written && blocked && !blocked.ok) {
      res.status(403).json(error(config.nodeId, blocked.code, blocked.message, 403, blocked.details));
      return;
    }
    const updated = written ? await storage.getAgent(agent.gaii) : null;
    if (!updated || !check.ok) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Agent "${agentName}" not found under owner "${ownerName}"`));
      return;
    }

    announceScopes(updated.gaii);
    // The owner reads every addition an agent made on the account feed and in the bell.
    if (!caller.inPerson) await recordScopeAddition({ storage, config }, caller.principal, updated, check.added);

    res.json(success(config.nodeId, {
      gaii: updated.gaii,
      scopes: updated.defaultScopes,
    }, [
      { description: 'Re-authenticate to get a new JWT with updated scopes', method: 'POST', url: '/v1/auth/token' },
    ]));
    emitChange('agents');
  });

  /**
   * POST /v1/agents/:name/read-through — let this agent read what is in its connected accounts: its
   * mail, the attachments, the addresses it sends from. Adds connections:read-through to this one
   * agent's permissions and nothing else, the owner signed in themselves. The agents' mail notice
   * (services/connections/mail-read-consent.ts) puts this door on a button per agent, as the apps' notice puts
   * POST /v1/app-grants/:grantId/read-through on one per app.
   *
   * Only for an agent that already holds connections:use. Until 2026-09-24 that word also opened the
   * mailbox, so this gives such an agent back the reach it had, on the owner's say; any other
   * widening is the agent's page. Idempotent: an agent that can already read answers `added: false`.
   */
  router.post('/v1/agents/:name/read-through', requireAuth(), requireOwnerPrincipal(READ_IN_PERSON), async (req, res) => {
    const agent = (await storage.getAgentsByOwner(req.auth!.owner)).find(a => a.name === (req.params.name as string));
    if (!agent) return res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Agent not found'));
    const held = agent.defaultScopes ?? [];
    if (scopeIsCovered(held, READ_THROUGH_SCOPE)) {
      return res.json(success(config.nodeId, { agent: agent.name, gaii: agent.gaii, added: false, scopes: held }));
    }
    if (!held.includes('connections:use')) {
      return res.status(409).json(error(config.nodeId, 'NOT_ELIGIBLE',
        `${agent.name} may not use its connected accounts, so there is nothing for it to read through. `
        + 'If it should read mail, give it that permission on its page under Agents.'));
    }
    // The server's ceiling for agents, read the way every scope door reads it: a word "*" or
    // "connections:*" covers counts as allowed.
    if (!scopeIsCovered(config.maxAgentScopes, READ_THROUGH_SCOPE)) {
      return res.status(400).json(error(config.nodeId, 'INVALID_SCOPES', 'This server does not let agents read what is in connected accounts. Ask whoever runs it.'));
    }
    // An agent the person's organisation manages gets no permission its groups do not give, as PATCH
    // scopes and POST /allow ask (services/sso-record/scopes.ts; security review portion 18, remark 6).
    const managed = await organisationManagedRefusal(storage, config, agent, [READ_THROUGH_SCOPE]);
    if (managed) {
      return res.status(403).json(error(config.nodeId, managed.code, managed.message, 403, { withheld: managed.withheld }));
    }
    // Written only over the list stored when the write lands (services/scope/list-swap.ts changeScopeList):
    // a word the owner or another writer removed while this ran stays removed, and the two answers above
    // are asked again on the stored list (security review portion 18, F-db31927f06 / coherence C4).
    let found = 'added' as 'added' | 'held' | 'not-eligible';
    const written = await changeAgentScopesByHand(storage, agent.gaii, held, (cur) => {
      if (scopeIsCovered(cur, READ_THROUGH_SCOPE)) { found = 'held'; return null; }
      if (!cur.includes('connections:use')) { found = 'not-eligible'; return null; }
      found = 'added';
      return [...cur, READ_THROUGH_SCOPE];
    });
    if (!written) {
      const now = await storage.getAgent(agent.gaii);
      if (!now) return res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Agent not found'));
      if (found === 'not-eligible') {
        return res.status(409).json(error(config.nodeId, 'NOT_ELIGIBLE',
          `${agent.name} may not use its connected accounts, so there is nothing for it to read through. `
          + 'If it should read mail, give it that permission on its page under Agents.'));
      }
      return res.json(success(config.nodeId, { agent: agent.name, gaii: agent.gaii, added: false, scopes: now.defaultScopes ?? [] }));
    }
    announceScopes(agent.gaii);
    res.json(success(config.nodeId, { agent: agent.name, gaii: agent.gaii, added: true, scopes: written.after }, [
      { description: 'Take it away again', method: 'DELETE', url: `/v1/agents/${encodeURIComponent(agent.name)}/read-through` },
    ]));
    emitChange('agents');
  });

  /**
   * DELETE /v1/agents/:name/read-through — this agent no longer reads its mail. Takes
   * connections:read-through out of its permissions and leaves everything else; a wider word ("*",
   * "connections:*") is the agent's page. Idempotent: an agent without the word answers
   * `removed: false`.
   */
  router.delete('/v1/agents/:name/read-through', requireAuth(), requireOwnerPrincipal(READ_IN_PERSON), async (req, res) => {
    const agent = (await storage.getAgentsByOwner(req.auth!.owner)).find(a => a.name === (req.params.name as string));
    if (!agent) return res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Agent not found'));
    const held = agent.defaultScopes ?? [];
    if (!held.includes(READ_THROUGH_SCOPE)) {
      return res.json(success(config.nodeId, { agent: agent.name, gaii: agent.gaii, removed: false, scopes: held }));
    }
    const scopes = held.filter(s => s !== READ_THROUGH_SCOPE);
    if (scopes.length === 0) {
      return res.status(400).json(error(config.nodeId, 'BAD_REQUEST', 'This is the only permission the agent holds. Change its permissions on its page under Agents instead.'));
    }
    const required = await requiredScopeRefusal(storage, config, agent.gaii, scopes);
    if (required) return res.status(403).json(error(config.nodeId, required.code, required.message));
    // Written only over the list stored when the write lands (changeScopeList): a word the owner or
    // another writer added while this ran stays (security review portion 18, F-db31927f06 / coherence C4).
    let found = 'removed' as 'removed' | 'absent' | 'only';
    const written = await changeAgentScopesByHand(storage, agent.gaii, held, (cur) => {
      if (!cur.includes(READ_THROUGH_SCOPE)) { found = 'absent'; return null; }
      const next = cur.filter(s => s !== READ_THROUGH_SCOPE);
      if (next.length === 0) { found = 'only'; return null; }
      found = 'removed';
      return next;
    });
    if (!written) {
      const now = await storage.getAgent(agent.gaii);
      if (!now) return res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Agent not found'));
      if (found === 'only') {
        return res.status(400).json(error(config.nodeId, 'BAD_REQUEST', 'This is the only permission the agent holds. Change its permissions on its page under Agents instead.'));
      }
      return res.json(success(config.nodeId, { agent: agent.name, gaii: agent.gaii, removed: false, scopes: now.defaultScopes ?? [] }));
    }
    announceScopes(agent.gaii);
    res.json(success(config.nodeId, { agent: agent.name, gaii: agent.gaii, removed: true, scopes: written.after }));
    emitChange('agents');
  });

  // PATCH /v1/agents/:name/federate — toggle agent federation visibility (owner only)
  router.patch('/v1/agents/:name/federate', requireAuth(), requireRole('owner'), async (req, res) => {
    const agentName = req.params.name as string;
    const ownerName = req.auth!.owner;
    const { federate } = req.body ?? {};

    if (typeof federate !== 'boolean') {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'federate must be a boolean'));
      return;
    }

    const agents = await storage.getAgentsByOwner(ownerName);
    const agent = agents.find(a => a.name === agentName);
    if (!agent) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Agent "${agentName}" not found under owner "${ownerName}"`));
      return;
    }

    const updated = await storage.updateAgent(agent.gaii, { federate });
    if (!updated) {
      res.status(500).json(error(config.nodeId, 'INTERNAL', 'Failed to update agent'));
      return;
    }

    res.json(success(config.nodeId, {
      gaii: updated.gaii,
      name: updated.name,
      federate: updated.federate ?? false,
    }));
    emitChange('agents');
  });

  /**
   * DELETE /v1/agents/:name — end an agent.
   *
   * Two callers, and the second one is narrow on purpose.
   *
   * The OWNER may delete any of their own agents, as before.
   *
   * An AGENT may delete an agent only when all three hold: same owner, it is the principal that
   * authorized this agent's registration (`registeredBy`), and it carries `agent:delete`. The case
   * is a fleet concierge clearing away what it built when its container is deprovisioned — it has to
   * be able to end those agents, and must not be able to end the ones it never made.
   *
   * Why not same-owner alone, which is what /tags, /mode and /console-url use. Those write a field;
   * this ends another principal's work and its credentials. Same-owner on THIS door would mean every
   * agent an owner has may kill every sibling it has never seen, granted by nothing more than
   * existing. Why not the scope alone: it would hand a single approved agent the whole fleet. The
   * two conditions together are the narrow thing, and neither is sufficient by itself.
   */
  router.delete('/v1/agents/:name', requireAuth(), requireRoleOrScope('owner', 'agent:delete'), async (req, res) => {
    const agentName = req.params.name as string;
    const ownerName = req.auth!.owner;
    const roles = req.auth!.roles;
    // The account layer, matching requireRole('owner'): an operator satisfies owner, and an agent or
    // ecosystem principal never does even when its token carries the owner's name (that field is the
    // human this acts FOR, which is exactly the confusion invariant 11 exists about).
    const isOwnerSession = (roles.includes('owner') || roles.includes('operator'))
      && !roles.includes('agent') && !roles.includes('ecosystem');

    // The second condition for an agent caller (it registered this agent), the order the sign-out
    // and the delete run in, and what the answer says are services/agents/remove-agent.ts, shared with
    // the aimeat_agent_remove MCP tool.
    const out = await removeAgent({ storage, config, closeMcpSessions: closeMcpSessionsForGaii },
      { owner: ownerName, principal: req.auth!.sub, ownerInPerson: isOwnerSession }, agentName);
    if (!out.ok) {
      res.status(out.status).json(error(config.nodeId, out.code, out.message));
      return;
    }
    res.json(success(config.nodeId, out.data));
  });

  // ── CORS per-agent management ──

  // GET /v1/agents/:name/cors — Get agent CORS allowed origins
  router.get('/v1/agents/:name/cors', requireAuth(), requireRole('owner'), async (req, res) => {
    const agentName = req.params.name as string;
    const ownerName = req.auth!.owner;

    const agents = await storage.getAgentsByOwner(ownerName);
    const agent = agents.find(a => a.name === agentName);
    if (!agent) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Agent "${agentName}" not found`));
      return;
    }

    // Resolve effective origins: agent → GHII owner → node default
    let effective = config.corsAllowedOrigins;
    let inherited = 'node';
    if (agent.allowedOrigins?.length) {
      effective = agent.allowedOrigins;
      inherited = 'none';
    } else {
      const ghii = await storage.getGHIIByOwner(ownerName);
      if (ghii?.allowedOrigins?.length) {
        effective = ghii.allowedOrigins;
        inherited = 'ghii';
      }
    }

    res.json(success(config.nodeId, {
      gaii: agent.gaii,
      allowed_origins: agent.allowedOrigins ?? null,
      effective,
      inherited_from: inherited,
    }));
  });

  // PUT /v1/agents/:name/cors — Set agent CORS allowed origins
  router.put('/v1/agents/:name/cors', requireAuth(), requireRole('owner'), async (req, res) => {
    const agentName = req.params.name as string;
    const ownerName = req.auth!.owner;

    const agents = await storage.getAgentsByOwner(ownerName);
    const agent = agents.find(a => a.name === agentName);
    if (!agent) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Agent "${agentName}" not found`));
      return;
    }

    const { allowed_origins } = req.body ?? {};

    const originsRefused = originListRefusal(allowed_origins, agent.allowedOrigins);
    if (originsRefused) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', originsRefused));
      return;
    }

    const updated = await storage.updateAgent(agent.gaii, {
      // Undefined leaves the PostgreSQL column unchanged; null restores inherited origins.
      allowedOrigins: allowed_origins,
    });
    if (!updated) {
      res.status(500).json(error(config.nodeId, 'INTERNAL', 'This one is on us — the change could not be saved. It is already reported; try again in a moment.'));
      return;
    }

    res.json(success(config.nodeId, {
      gaii: updated.gaii,
      allowed_origins: updated.allowedOrigins ?? null,
    }));
    emitChange('agents');
  });
}
