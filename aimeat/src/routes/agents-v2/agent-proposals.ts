/**
 * @file src/routes/agents-v2/agent-proposals.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The three doors of "an agent proposes a new agent, the owner approves it".
 *
 *   POST   /v1/agents/v2/agent-proposals              any same-owner principal; CREATES NOTHING
 *   GET    /v1/agents/v2/agent-proposals              what is waiting, and what was decided
 *   POST   /v1/agents/v2/agent-proposals/:id/approve  OWNER ONLY; creates and seeds, atomically
 *   POST   /v1/agents/v2/agent-proposals/:id/decline  OWNER ONLY
 *
 *   WHY THE APPROVE DOOR IS OWNER-ONLY AND NOT `requireRole('owner')`. `req.auth!.owner` carries
 *   the human's name on agent JWTs, app grants and PATs alike, so a role check admits everything
 *   acting in this person's name. Adding a principal to an account is a change to the account
 *   itself, so it takes `requireOwnerPrincipal()` — the same gate the basic-agents button uses, for
 *   the same reason.
 *
 *   CREATE AND SEED ARE ONE STEP. An agent that exists with nothing to be is the state the seed
 *   exists to remove: crewaimeat's runtime refuses to start one ("an agent with no definition has
 *   nothing to be"), and `aimeat_crew_publish` cannot fix it afterwards because it asks the target's
 *   runtime to validate and a new agent has none. That circle is what ended crew-forge. So the
 *   definition goes down with the record or neither does, and a failed seed deletes the agent.
 * @structure nextStep() · registerAgentProposalRoutes()
 * @usage registerAgentProposalRoutes(router, config, storage);
 * @version-history
 *   2026-12-27 — An approval past the account's number of agents is refused, 409 AGENT_LIMIT, and the proposal stays open (consumer accounts phase 6).
 *   2026-12-26 — The approval makes the schedule the proposal names, or the one the body names, and
 *     answers with `schedule`: only the new-agent page made one, so an agent approved elsewhere ran once.
 *   2026-12-25 — An approved agent is stored while its account stands (services/account/late-write.ts;
 *     security review portion 58, F-041e263869).
 *   2026-12-22 — An approval of a removed agent's proposal records nobody as the one who registered the new
 *     agent, and an approval that is taken back leaves no note of the defaults it gave; an approval waits
 *     until a removed agent of the name is cleared (services/agent/free-name.ts; security review portion 31).
 *   2026-12-21 — An approved `crew_file` proposal's next_step says it runs the crew file of its name on
 *     its computer, never that it needs a crew definition (crewfive recommendation 08).
 *   2026-12-20 — Approval takes `seen_scopes`, the list the page showed, and refuses 409 SCOPES_CHANGED
 *     when the proposal asks for a word it did not show (crewfive recommendation 05).
 *   2026-12-20 — next_step passes on a refusal that names its own remedy (the computer's agent lacks
 *     agent:write), instead of telling the person to update a current connector.
 *   2026-12-16 — POST passes whether the caller is a visitor or the shared anonymous principal, which
 *     proposeAgent refuses (security review portion 19, F-4d068360f9).
 *   2026-12-13 — An approval by a session on a personal access token records that token on the agent,
 *     and revoking the token ends the agent's credentials; a token revoked while the agent is written
 *     answers 401, takes the agent back and leaves the proposal open (services/owner/pat-approvals.ts;
 *     security review M3).
 *   2026-12-05 — An approval is sent as a security event of the kind `agent` (services/agent/lifecycle-events.ts).
 *   2026-12-02 — GET lists each waiting proposal with `holds` and `place_default`: every permission its
 *     approval would give, the place's default included (Solo walk, A3).
 *   2026-12-02 — Approval takes `task_start` and, by default, makes the agent with `taskStart: automatic`:
 *     the owner's press is the OK, so the first run and the scheduled runs start on their own
 *     (wish-agentin-ensimm-inen-ajo-j-suunnitelmaan-teht-v-ehdotetaan-jo). The safety floor still holds.
 *   2026-11-27 — Approving a proposal for an operator service entry's id is refused 403 OPERATOR_SERVICE_KEY.
 *   2026-11-05 — On a store place the approval gives the agent the place's default (codebase analysis 2026-11-03,
 *     decision 8b of 2026-11-05).
 *   2026-10-31 — approval_url is the proposal's own page on the home (v31 K51).
 *   2026-10-18 — The proposal answer's `next_step` says when the proposed agent may invite people (organism:invite).
 *   2026-10-18 — A new agent gets the node's classification.agent_clearance_default as its clearance (plan doc-mvdipuyqraas, L2.1).
 *   2026-10-18 — An approved proposal's agent is tagged `unlisted` when visibility.agent_listed_default is off (plan doc-mvcn6c7e4e5q, V5.8).
 *   2026-10-15 — The approval's `llm_choice` carries `warning` when the owner's model policy leaves
 *     the picked model out (feature-list audit #82).
 *   2026-10-15 — The approval runs pre_agent_registration before any write and post_agent_registration after (feature-list audit 89).
 *   v1.9.0 — 2026-10-13 — Approval takes `llm_choice`, the model the owner picked for this agent:
 *     checked before anything is created, stored before the agent is offered to its connector, so
 *     the first run already uses it, and answered as `llm_choice`. Measured on aimeat.io the same
 *     day: an agent made on the home ran its first work on the computer's cheapest default, which
 *     the page had neither shown nor asked about, and saved three invented findings.
 *   v1.8.0 — 2026-10-11 — Approval seeds the definition with one offer in it
 *     (services/agent-default-offer.ts): the proposer's own, completed, or one made from the
 *     agent's name and purpose. The crew runtime publishes it when the agent starts.
 *   v1.8.1 — 2026-10-11 — The first run's task text is the example of the definition's first offer
 *     when it has one, and the purpose otherwise.
 *   v1.7.0 — 2026-10-11 — Approval gives the new agent its work once (services/agent-first-run.ts)
 *     and answers with `first_run`; a body `first_run: false` asks for none.
 *   v1.6.0 — 2026-10-10 — Approval takes `install_id` (else the proposal's own), offers the agent to
 *     that connector alone, records the order so a waiting agent waits for that connector, and
 *     answers with `connector`. An unknown connector is refused before anything is created.
 *   v1.5.0 — 2026-10-08 — With no connector connected, the answer carries `waiting_for_connector`
 *     and says the agent gets its key when the connector connects (services/agent-pending-enrolment.ts).
 *   v1.4.0 — 2026-10-02 — Approval decides the run mode again against the connected connector
 *     (a `resident` proposal on a spawning connector is made as spawn, and the answer carries
 *     `run_mode_corrected`), and adds ai:use when the owner's crews think through the node
 *     (services/agent-proposals.ts proposalRunModeFor, proposalScopesFor).
 *   v1.3.0 — 2026-10-02 — Approval gives the agent the crew runtime's scopes (memory:read,
 *     memory:write) whatever the proposal says, so no proposal makes an agent that cannot start.
 *   v1.2.0 — 2026-10-02 — The proposal answer carries `approval_url` and `already_waiting`, and its
 *     `next_step` names the address (services/agent-proposals.ts proposalNextStep). The MCP tool
 *     already said whether the name was waiting; the REST answer, which the connector and the fleet
 *     daemon relay, did not.
 *   v1.1.0 — 2026-09-08 — Approve CREDENTIALS the agent too, through services/agent-enrolment-offer.
 *     It stopped at the seed and told the owner to start their connector, which mints no enrolment
 *     grant: the agent had no key, no token, never reached `serve.json` and never ran. A connector
 *     that cannot be reached now leaves the agent standing and says so, with the attach route in
 *     the answer, because that state is repairable in one press where a missing definition is not.
 *   v1.0.0 — 2026-09-02 — Initial. Replaces crew-forge as how an agent comes into being.
 */
import type { Router } from 'express';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { success, error } from '../../middleware/envelope.js';
import { requireAuth, requireOwnerPrincipal, requireScope } from '../../auth/middleware.js';
import { buildGAII, resolveIdentity } from '../../utils/gaii.js';
import { crewSeedAuthored, type CrewCaller } from '../../services/crews/ops.js';
import { offerEnrolment } from '../../services/agent/enrolment-offer.js';
import { findConnector, setWanted, clearWanted, type ConnectorView } from '../../services/connector/registry.js';
import { emitChange } from '../../services/event-bus.js';
import { executeHooks } from '../../services/hooks/hooks.js';
import { fireHook } from '../../utils/fire-hook.js';
import { recordAccountEvent } from '../../services/account/events.js';
import { giveFirstRun } from '../../services/task/agent-first-run.js';
import { askedSchedule, makeProposalSchedule } from '../../services/schedule/proposal-schedule.js';
import { callerOf } from '../../middleware/caller.js';
import { withDefaultOffer, firstRequestOf } from '../../services/agent/default-offer.js';
import { readerFor } from '../../services/classification/reader.js';
import { checkLlmChoice, writeLlmChoice } from '../../services/crews/menu.js';
import {
  proposeAgent, listProposals, readProposal, settleProposal, proposalApprovalUrl, proposalNextStep,
  proposalRunModeFor, proposalScopesFor, approvalPreview, type ProposerPrincipal,
} from '../../services/agent/proposals.js';
import { logger } from '../../utils/logger.js';
import { uncoveredScopes } from '../../utils/scope-coverage.js';
import { agentListingTags } from '../../services/content-defaults.js';
import { newAgentClearance } from '../../services/agent/clearance.js';
import { applyPlaceDefault, undoPlaceDefault } from '../../services/agent/place-agent-scopes.js';
import { serviceNameRefusal } from '../../services/operator-services-record/service-key.js';
import { mayLoosenStart } from '../../services/agent/task-rules.js';
import { startCallerOf } from '../agent-tasks/helpers.js';
import { agentApproved } from '../../services/agent/lifecycle-events.js';
import { approvingPat, patStillLive } from '../../services/owner/pat-approvals.js';
import { PAT_GONE } from '../../services/credentials/pat-gone.js';
import { removedNameRefusal } from '../../services/agent/free-name.js';
import { accountsNow } from '../../services/account/late-write.js';
import { agentLimitRefusal, storeNewAgent } from '../../services/agent/agent-limit.js';

const VALID_MODES = ['autonomous', 'interactive', 'task-runner', 'coordinator', 'workstation'];
const VALID_RUN_MODES = ['resident', 'spawn'];

/**
 * What is true now and what the person does next, in one sentence, for the four states an approval
 * can land in. Written out rather than assembled from fragments because the wrong half of this
 * sentence is what cost six days: "start your connector and it will come up" was said about an
 * agent that had no credentials, so starting the connector changed nothing.
 *
 * `waiting` is the case with no connector connected at all. Since 2026-10-08 that one IS true to
 * say "it starts when your connector connects": the connect offers the key on its own
 * (services/agent/pending-enrolment.ts). A connector that was reached and did not take the agent
 * is a different case, and it still needs the person.
 */
function nextStep(displayName: string, defined: boolean, attached: boolean, waiting: boolean, problem?: { code: string; message: string }, crewFile = false): string {
  // A refusal that names its own remedy (the computer's agent lacks a permission) is the next step.
  if (!attached && !waiting && problem?.code === 'COMPUTER_SCOPE_MISSING') return `${displayName} exists${defined ? ' and has its instructions' : ''}, but ${problem.message.charAt(0).toLowerCase()}${problem.message.slice(1)}`;
  // An agent that runs a crew file on its computer has its instructions there, not on the node
  // (crewfive recommendation 08): it needs no definition, and the crew file starts it.
  if (crewFile && attached) return `${displayName} exists and your connector has taken it on. It runs the crew file of its name on that computer, which starts it.`;
  if (crewFile && waiting) return `${displayName} exists and is waiting for your connector, which gives it its key when it connects. It runs the crew file of its name on that computer.`;
  if (crewFile) return `${displayName} exists, but your connector did not take it on. Update your connector and press Attach; it runs the crew file of its name on that computer.`;
  if (attached && defined) return `${displayName} is running: it has its instructions and your connector has taken it on.`;
  if (attached) return `${displayName} exists and your connector has taken it on. It needs a crew definition before it can run.`;
  if (waiting && defined) return `${displayName} exists and has its instructions. It is waiting for your connector: when your connector connects, it gets its key and starts, with nothing for you to press.`;
  if (waiting) return `${displayName} exists and is waiting for your connector, which gives it its key when it connects. It needs a crew definition before it can run.`;
  if (defined) return `${displayName} exists and has its instructions, but your connector did not take it on. Update your connector and press Attach.`;
  return `${displayName} exists. It needs a crew definition, and your connector did not take it on.`;
}

/** The refusals that mean "no connector is connected", which the next connect repairs on its own. */
const NO_CONNECTOR = new Set(['NO_DAEMON', 'DAEMON_NOT_CONNECTED']);

export function registerAgentProposalRoutes(router: Router, config: AimeatConfig, storage: Storage): void {
  // ── PROPOSE. Creates nothing; puts it in front of the owner. ────────────────
  // `memory:write` is the gate the sibling ask-route already uses (basic-agents/request), and it
  // is the honest one: a proposal IS a memory write — a record under `agents.proposals.` plus a row
  // on the owner's open-items list. Middleware, not a check inside the handler, because a mutating
  // route behind requireAuth() alone is reachable by any app-grant token whatever single scope its
  // owner approved. The app/ecosystem refusal below is the SECOND condition, not the first.
  router.post('/v1/agents/v2/agent-proposals', requireAuth(), requireScope('memory:write'), async (req, res) => {
    const principal: ProposerPrincipal = {
      sub: req.auth!.sub,
      owner: req.auth!.owner,
      roles: (req.auth!.roles ?? []) as string[],
      scopes: (req.auth!.scopes ?? []) as string[],
      // The service refuses a visitor and the shared anonymous principal (proposeAgent).
      ...(req.auth!.federated !== undefined ? { federated: req.auth!.federated } : {}),
      ...(req.auth!.anonymous !== undefined ? { anonymous: req.auth!.anonymous } : {}),
    };
    const body = req.body ?? {};

    if (body.mode !== undefined && !VALID_MODES.includes(body.mode)) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', `mode must be one of: ${VALID_MODES.join(', ')}`));
      return;
    }
    if (body.run_mode !== undefined && !VALID_RUN_MODES.includes(body.run_mode)) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', `run_mode must be one of: ${VALID_RUN_MODES.join(', ')}`));
      return;
    }

    const out = await proposeAgent({ config, storage }, principal, body);
    if (!out.ok) {
      res.status(out.status).json(error(config.nodeId, out.code, out.message));
      return;
    }
    const approvalUrl = proposalApprovalUrl(config.baseUrl, out.proposal.id);
    res.status(201).json(success(config.nodeId, {
      proposal: out.proposal,
      created: false,
      already_waiting: out.alreadyWaiting ?? false,
      approval_url: approvalUrl,
      // Said plainly, because an agent relaying this to a person should be able to say it as-is.
      next_step: proposalNextStep(out.proposal.display_name, approvalUrl, out.alreadyWaiting ?? false, out.proposal.scopes),
    }, [
      { description: 'The owner approves it', method: 'POST', url: `/v1/agents/v2/agent-proposals/${out.proposal.id}/approve` },
      { description: 'See it in the profile', method: 'GET', url: '/v1/profile?tab=agents' },
    ]));
    emitChange('open-items');
  });

  // ── LIST ───────────────────────────────────────────────────────────────────
  router.get('/v1/agents/v2/agent-proposals', requireAuth(), requireScope('memory:read'), async (req, res) => {
    const roles = (req.auth!.roles ?? []) as string[];
    if (roles.includes('app') || roles.includes('ecosystem')) {
      res.status(403).json(error(config.nodeId, 'ACCESS_DENIED',
        'This is for the account holder and their own agents.'));
      return;
    }
    const owner = req.auth!.owner;
    const listed = await listProposals({ config, storage }, owner);
    // A waiting proposal carries what its approval would give the agent (`holds`, `place_default`),
    // so the page shows the whole list before the press, the place's default included
    // (services/agent/proposals.ts approvalPreview; decision of 2026-12-02).
    const proposals = await Promise.all(listed.map(async p => p.state === 'proposed'
      ? { ...p, ...await approvalPreview({ config, storage }, owner, p.scopes) }
      : p));
    res.json(success(config.nodeId, { proposals, waiting: proposals.filter(p => p.state === 'proposed').length }));
  });

  // ── APPROVE. The owner, in person. Creates AND seeds, or does neither. ─────
  router.post('/v1/agents/v2/agent-proposals/:id/approve', requireAuth(), requireOwnerPrincipal(), async (req, res) => {
    const owner = req.auth!.owner;
    const id = req.params.id as string;
    const account = await accountsNow(storage, `${owner}@${config.nodeId}`);

    const proposal = await readProposal({ config, storage }, owner, id);
    if (!proposal) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'No such proposal on this account.'));
      return;
    }
    if (proposal.state !== 'proposed') {
      res.status(409).json(error(config.nodeId, 'ALREADY_SETTLED',
        `This proposal was already ${proposal.state}.`));
      return;
    }

    // Re-checked at approval, not only at proposal: the name may have been taken in between, and
    // the owner is approving a NAME as much as a purpose.
    const existing = await storage.getAgentsByOwner(owner);
    if (existing.some(a => a.name === proposal.name)) {
      res.status(409).json(error(config.nodeId, 'NAME_TAKEN',
        `You already have an agent called "${proposal.name}". Nothing was created.`));
      return;
    }
    // The operator may have set a service under the name since the proposal (services/operator-services-record/service-key.ts).
    const reserved = serviceNameRefusal(config, proposal.name);
    if (reserved) {
      res.status(reserved.status).json(error(config.nodeId, reserved.code, reserved.message));
      return;
    }
    const nameHeld = await removedNameRefusal({ storage, config }, buildGAII(proposal.name, owner, config.nodeId));
    if (nameHeld) {
      res.status(nameHeld.status).json(error(config.nodeId, nameHeld.code, `${nameHeld.message} The proposal is still open.`));
      return;
    }

    const full = await agentLimitRefusal({ storage, config }, { owner, name: proposal.name });
    if (full) {
      res.status(full.status).json(error(config.nodeId, full.code, `${full.message} The proposal is still open.`));
      return;
    }

    // A PERMISSION THE OWNER DID NOT SEE IS NOT GIVEN. A waiting proposal can gain words after its page
    // was opened (proposed again once a crew runtime counted it, proposals.ts recheckWaiting), so a page
    // sends the list it showed as `seen_scopes`, and an approval of a list that grew since is refused with
    // the new words; the page reloads and the owner sees them. Without `seen_scopes` (a tool, an API call)
    // the proposal as it stands is what the caller read.
    if (Array.isArray(req.body?.seen_scopes)) {
      const seen = (req.body.seen_scopes as unknown[]).filter((s): s is string => typeof s === 'string');
      const unseen = uncoveredScopes(seen, await proposalScopesFor({ config, storage }, owner, proposal.scopes));
      if (unseen.length > 0) {
        res.status(409).json(error(config.nodeId, 'SCOPES_CHANGED',
          `The proposal now also asks for ${unseen.join(', ')}, which the page you approved from did not show. Nothing was created. Open the proposal again and approve the list it shows.`));
        return;
      }
    }

    // WHICH MACHINE. The approval's own choice first, then the proposal's. Decided before any
    // write: a connector this account does not have is refused with nothing created, because an
    // agent ordered to a machine that does not exist would wait for it for ever.
    const askedInstall = typeof req.body?.install_id === 'string' ? req.body.install_id.trim() : (proposal.install_id ?? '');
    let target: ConnectorView | null = null;
    if (askedInstall) {
      const hit = await findConnector({ config, storage }, owner, askedInstall);
      if (!hit || hit === 'ambiguous') {
        res.status(409).json(error(config.nodeId, 'UNKNOWN_CONNECTOR',
          'You have no such connector. Nothing was created; choose one of your connectors, or none.'));
        return;
      }
      target = hit;
    }

    // HOW ITS WORK STARTS. The owner's press on the approval page is the OK the page asks for: it
    // says the agent does its work once now and then on its schedule. Unless the body asks
    // `task_start: 'confirm'`, the agent is made with the owner's standing answer `automatic`
    // (services/agent/task-rules.ts agentStartDefault), so its first run and its scheduled runs start
    // on their own. Without it an agent proposed in any mode but task-runner waited for a second OK
    // that no page asked for: on a store's test place on 2026-12-02 the first run of a news agent
    // stayed queued all day while its runtime planned it again every hour. The safety floor still
    // holds an agent that can spend, send or delete as the owner, and such a task is listed under
    // "Waiting for you" (services/home/waiting.ts). Only a caller who may loosen how an agent's work
    // starts sets `automatic`; another caller's approval leaves the setting unset, as before.
    const askedStart = req.body?.task_start;
    if (askedStart !== undefined && askedStart !== null && askedStart !== 'automatic' && askedStart !== 'confirm') {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT',
        'task_start is "automatic" (the agent starts its work on its own) or "confirm" (each task waits for your OK). Nothing was created.'));
      return;
    }
    const mayLoosen = mayLoosenStart(startCallerOf(req.auth!, resolveIdentity(req.auth!, config.nodeId)), buildGAII(proposal.name, owner, config.nodeId));
    const taskStart: 'automatic' | 'confirm' | undefined = askedStart === 'confirm' ? 'confirm'
      : mayLoosen ? 'automatic' : undefined;

    // WHEN IT WORKS. The proposal's own rhythm unless the body names another one or none. Read before
    // any write, so a rhythm or a time zone the node cannot read is refused with nothing created.
    const rhythm = askedSchedule(req.body, proposal);
    if (!rhythm.ok) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', rhythm.message));
      return;
    }

    // WHICH MODEL, when the owner picked one for this agent on the approval (`llm_choice`). Checked
    // before any write, as the connector is: a choice the node would not store is refused with
    // nothing created. `null` or absent means no choice, and the owner's default or the agent's
    // computer decides, as before.
    let llmChoice: Record<string, unknown> | null = null;
    if (req.body?.llm_choice !== undefined && req.body.llm_choice !== null) {
      const checked = await checkLlmChoice(req.body.llm_choice);
      if (!checked.ok) {
        res.status(checked.status).json(error(config.nodeId, checked.code, `${checked.message} Nothing was created.`));
        return;
      }
      llmChoice = checked.choice;
    }

    // Extension hook: pre_agent_registration, before any write, as on every agent-creating route
    // (feature-list audit 89). The proposal stays open, so the owner can approve it later.
    const hookResult = await executeHooks(config, storage, 'pre_agent_registration',
      { name: proposal.name, owner, display_name: proposal.display_name, via: 'proposal' });
    if (!hookResult.allowed) {
      res.status(403).json(error(config.nodeId, 'HOOK_REJECTED',
        `${hookResult.reason ?? 'An extension on this server refused the new agent.'} Nothing was created, and the proposal is still open, so you can approve it later.`,
        403, { hook: 'pre_agent_registration' },
        [{ description: 'See the agent proposals waiting for you', method: 'GET', url: '/v1/agents/v2/agent-proposals' }]));
      return;
    }

    // A session on a personal access token approves and stays able to; the agent records the token,
    // so revoking it ends the agent's credentials, and the enrolment refuses it once the token is
    // gone (services/owner/pat-approvals.ts). The person's own sign-in records null.
    const viaPat = await approvingPat(storage, req.auth);
    if (viaPat === false) {
      res.status(401).json(error(config.nodeId, 'UNAUTHORIZED', PAT_GONE));
      return;
    }

    const now = new Date().toISOString();
    const gaii = buildGAII(proposal.name, owner, config.nodeId);
    // What any crew agent needs to start, whatever the proposer wrote (services/agent/proposals.ts
    // proposalScopesFor: the runtime's words, and ai:use when the owner's crews think through the
    // node). A proposal stored before 2026-10-02 can lack them, and an agent approved with
    // memory:write alone could not read its own definition and never ran. Proposing adds them too,
    // so the owner sees them on the proposal; this is the same list again.
    // The owner approves the agent here, so on a store place it gets the place's default now, and the
    // credential enrolment mints copies the record (services/agent/place-agent-scopes.ts; decision 8b of 2026-11-05).
    const scopes = await applyPlaceDefault(storage, config, gaii, await proposalScopesFor({ config, storage }, owner, proposal.scopes));
    // The run mode the connected connector can run, decided again now: the proposal may be older
    // than the connector, and an approved `resident` agent on a spawning connector sits active and
    // never runs (measured 2026-10-02 on a hosted place).
    const runMode = proposalRunModeFor(owner, proposal.run_mode, target?.id);
    const runModeCorrected = runMode.corrected ?? proposal.run_mode_corrected ?? null;
    await storeNewAgent({ storage, config }, account, {
      name: proposal.name,
      owner,
      gaii,
      displayName: proposal.display_name,
      description: proposal.purpose,
      capabilities: [],
      // No key yet: the agent brings its own at enrolment and it is pinned there, exactly as the
      // basic-agents button leaves it.
      publicKey: '',
      defaultScopes: scopes,
      trustScore: 50,
      morselBalance: 0,
      createdAt: now,
      lastSeen: now,
      mode: proposal.mode as never,
      ...(taskStart ? { taskStart } : {}),
      // `unlisted` too when new agents are listed nowhere (visibility.agent_listed_default, plan V5.8).
      ...agentListingTags(config, ['agent.proposed']),
      ...newAgentClearance(config),
      runMode: runMode.run_mode as never,
      identityVersion: 2,
      // WHO ASKED, not who approved. `registeredBy` is the creation ledger and the fence the
      // sibling-delete gate reads; the owner approving is recorded as an account event below. Nobody
      // when the proposer was removed since, as removing an agent leaves the ones it registered.
      registeredBy: proposal.proposer_removed ? null : proposal.proposed_by,
      approvedByPat: viaPat,
    });
    // The token revoked while the agent was written: the agent holds nothing yet, so it is taken back
    // as a failed seed takes it back, and the proposal stays open for the person to approve.
    if (viaPat && !await patStillLive(storage, viaPat)) {
      await storage.deleteAgent(gaii);
      await undoPlaceDefault(storage, config, gaii);
      res.status(401).json(error(config.nodeId, 'UNAUTHORIZED', `${PAT_GONE}. Nothing was created, and the proposal is still open.`));
      return;
    }
    // Recorded as soon as the agent exists, so no other connector of this owner is offered it in
    // the meantime (services/agent/pending-enrolment.ts reads this).
    if (target) await setWanted({ config, storage }, owner, proposal.name, target.id);

    // ── Something to BE, or nothing at all ──
    if (proposal.crew_def) {
      const seedCaller: CrewCaller = {
        principal: `${owner}@${config.nodeId}`,
        owner,
        scopes: ['memory:write'],
        roles: ['owner'],
        pipeline: 'rest.agent-proposal.seed',
      };
      const record = (await storage.getAgentsByOwner(owner)).find(a => a.name === proposal.name);
      // The definition is seeded with one offer in it (services/agent/default-offer.ts): the crew
      // runtime publishes a definition's first offer when the agent starts, which is what puts the
      // agent on the owner's Offerings page. What the proposer wrote is kept and completed.
      const definition = withDefaultOffer(proposal.crew_def as unknown as Record<string, unknown>, {
        name: proposal.name, displayName: proposal.display_name, purpose: proposal.purpose,
      });
      const seeded = record
        ? await crewSeedAuthored({ storage, config }, seedCaller, record, definition)
        : { ok: false as const, code: 'RECORD_MISSING', message: 'the agent record could not be read back' };

      if (!seeded.ok && seeded.code !== 'ALREADY_DEFINED') {
        // All or nothing. An agent with no definition cannot start and cannot be given one
        // afterwards, so leaving it behind would recreate the exact state this path removes.
        try {
          await storage.deleteAgent(gaii);
          await undoPlaceDefault(storage, config, gaii);
          if (target) await clearWanted({ config, storage }, owner, proposal.name);
        } catch (err) {
          logger.error('Agent proposal rollback failed; an agent may be left without a definition', {
            event: 'agent_v2.proposal_rollback_failed', owner, name: proposal.name, error: String(err),
          });
        }
        logger.warn('Agent proposal seed failed; nothing was created', {
          event: 'agent_v2.proposal_seed_failed', owner, name: proposal.name, reason: seeded.code,
        });
        res.status(502).json(error(config.nodeId, 'CREW_SEED_FAILED',
          `${proposal.display_name} could not be given anything to run, so it was not made. Nothing changed.`));
        return;
      }
    }

    // ── The model the owner picked, stored before anything can run the agent ──
    // The agent's computer reads the choice when it starts the agent, and the first run starts
    // within seconds of the enrolment below, so a choice written after this answer would miss it.
    // A choice that could not be saved is reported in the answer and undoes nothing: the agent
    // runs on the default, and the owner can set the model on the agent's page.
    let llmProblem: { code: string; message: string } | null = null;
    let llmWarning: string | null = null;
    if (llmChoice) {
      const saved = await writeLlmChoice({ storage, config }, {
        principal: `${owner}@${config.nodeId}`, owner, scopes: ['memory:write'], roles: ['owner'], pipeline: 'rest.agent-proposal.llm',
      }, proposal.name, llmChoice);
      if (!saved.ok) {
        llmProblem = { code: saved.code, message: saved.message };
        logger.warn('Agent proposal: the model choice could not be saved', {
          event: 'agent_v2.proposal_llm_failed', owner, name: proposal.name, reason: saved.code,
        });
      } else if (saved.warning) {
        llmWarning = saved.warning;
      }
    }

    // ── Credentials, so something actually runs it ──
    //
    // WHY THIS IS HERE AND NOT LEFT TO A RESTART. Until 2026-09-08 this route stopped at the seed
    // and told the owner to start their connector. That sentence was not true: a connector start
    // mints no enrolment grant, so the agent had no key and no token, never appeared in the
    // daemon's `serve.json`, and never reached the spawner's roster. It existed, fully defined, and
    // nothing ever ran it.
    //
    // WHY A FAILURE HERE DOES NOT UNDO THE AGENT, where a failed seed does. The seed is about what
    // the agent IS, and one with nothing to be cannot be fixed afterwards. Credentials are about
    // what is running right now on a machine the owner may simply not have switched on, and that
    // state is repairable in one press: POST /v1/agents/v2/agents/:name/attach. So an unreachable
    // connector leaves the agent standing and says so, rather than throwing away an approval the
    // owner just made.
    const enrolment = await offerEnrolment({ config, storage }, owner, [{
      name: proposal.name,
      gaii,
      displayName: proposal.display_name,
      description: proposal.purpose,
      runMode: runMode.run_mode,
      mode: proposal.mode,
      // From the record we just wrote: the proposal the owner approved, with the runtime's words.
      scopes,
    }], { installId: target?.id });

    await settleProposal({ config, storage }, owner, proposal, 'approved');
    // The approval as a security event (services/agent/lifecycle-events.ts): the account holder decided it.
    agentApproved(gaii, owner, scopes);

    // ── Its work, once, now (services/task/agent-first-run.ts) ──
    // Only an agent that was given something to run, and unless the caller says `first_run: false`.
    // A failure here is reported in the answer and undoes nothing: the agent is made.
    const firstRun = proposal.crew_def && req.body?.first_run !== false
      ? await giveFirstRun({ storage, config }, {
          agentGaii: gaii,
          displayName: proposal.display_name,
          purpose: proposal.purpose,
          // One real request, when the definition's offer carries one: an agent that needs an input
          // has none in its purpose (services/agent/default-offer.ts firstRequestOf).
          request: firstRequestOf(proposal.crew_def),
          // The resolved identity of the person approving, which on this route is always the owner.
          creator: { gaii: resolveIdentity(req.auth!, config.nodeId), sub: req.auth!.sub, owner, reader: readerFor({ storage, config }, req.auth) },
          actor: resolveIdentity(req.auth!, config.nodeId),
        })
      : null;

    // ── Its work, from now on, when a rhythm was asked for (services/schedule/proposal-schedule.ts) ──
    const schedule = await makeProposalSchedule({ storage, config }, callerOf(req, config.nodeId, storage), {
      name: proposal.name, displayName: proposal.display_name, purpose: proposal.purpose,
    }, rhythm.asked);

    fireHook(config, storage, 'post_agent_registration', { gaii, owner, via: 'proposal' });
    void recordAccountEvent(storage, {
      ownerGhii: `${owner}@${config.nodeId}`,
      kind: 'agent_connected',
      actorGaii: proposal.proposed_by,
      subject: gaii,
      link: '/v1/profile?tab=agents',
      data: { name: proposal.name, via: 'proposal' },
    }, config);

    logger.info('Agent proposal approved', {
      event: 'agent_v2.proposal_approved', owner, name: proposal.name, by: proposal.proposed_by,
      enrolled: enrolment.ok,
    });
    res.json(success(config.nodeId, {
      created: true,
      agent: { name: proposal.name, gaii, mode: proposal.mode, run_mode: runMode.run_mode, scopes, task_start: taskStart ?? null },
      // The run mode the proposer asked for and this account's connector cannot run, when the
      // agent was made with the one it can; null when what was asked is what was made.
      run_mode_corrected: runModeCorrected,
      seeded: !!proposal.crew_def,
      attached: enrolment.ok,
      // The reason, verbatim, when it is not attached: "unconnected" without a why sends the owner
      // looking at the wrong machine.
      attach_problem: enrolment.ok ? null : { code: enrolment.code, message: enrolment.message },
      // True when no connector was connected: the agent gets its key when one connects.
      waiting_for_connector: !enrolment.ok && NO_CONNECTOR.has(enrolment.code),
      // The connector the agent was ordered to, or null when none was chosen. With a choice, a
      // waiting agent waits for THIS connector, and no other one of the owner's is offered it.
      connector: target ? { id: target.id, name: target.name } : null,
      // The model the owner picked on this approval: whether it was stored for the agent; null
      // when none was picked; `problem` when it was picked and could not be saved; `warning` when
      // it was saved and the owner's model policy leaves that model out.
      llm_choice: llmChoice === null ? null
        : llmProblem ? { saved: false, problem: llmProblem }
          : { saved: true, kind: llmChoice.kind, label: llmChoice.label ?? llmChoice.profile ?? null, ...(llmWarning ? { warning: llmWarning } : {}) },
      // The agent's work given once now: the task's id and whether it started at once; null when
      // the caller asked for none or the agent has nothing to run; `problem` when it was not made.
      first_run: firstRun === null ? null
        : firstRun.ok ? { task_id: firstRun.task_id, started: firstRun.started }
          : { task_id: null, started: false, problem: { code: firstRun.code, message: firstRun.message } },
      // The schedule this approval made; null when no rhythm was asked for; `problem` when it was
      // asked for and could not be made.
      schedule,
      next_step: nextStep(proposal.display_name, !!proposal.crew_def, enrolment.ok,
        !enrolment.ok && NO_CONNECTOR.has(enrolment.code), enrolment.ok ? undefined : { code: enrolment.code, message: enrolment.message },
        proposal.crew_file === true),
    }, [
      { description: 'See it in your fleet', method: 'GET', url: `/v1/agents?owner=${owner}` },
      ...(enrolment.ok ? [] : [{
        description: 'Attach it once the connector is running',
        method: 'POST',
        url: `/v1/agents/v2/agents/${encodeURIComponent(proposal.name)}/attach`,
      }]),
    ]));
    emitChange('agents');
  });

  // ── DECLINE ────────────────────────────────────────────────────────────────
  router.post('/v1/agents/v2/agent-proposals/:id/decline', requireAuth(), requireOwnerPrincipal(), async (req, res) => {
    const owner = req.auth!.owner;
    const proposal = await readProposal({ config, storage }, owner, req.params.id as string);
    if (!proposal) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'No such proposal on this account.'));
      return;
    }
    if (proposal.state !== 'proposed') {
      res.status(409).json(error(config.nodeId, 'ALREADY_SETTLED', `This proposal was already ${proposal.state}.`));
      return;
    }
    await settleProposal({ config, storage }, owner, proposal, 'declined');
    res.json(success(config.nodeId, { declined: true, created: false }));
    emitChange('open-items');
  });
}
