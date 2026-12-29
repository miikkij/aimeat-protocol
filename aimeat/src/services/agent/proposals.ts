/**
 * @file src/services/agent/proposals.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An agent PROPOSES a new agent; the owner approves; the node creates it.
 *
 *   THIS REPLACES crew-forge, and the reasoning is in the tombstone where its template stood
 *   (src/data/basic-agents.ts). In short: creating an agent is two data writes — a record and a
 *   definition at `crews.registry.<agent>` — and the spawner runs whatever the roster says, so it
 *   does not need an agent of its own. Writing a GOOD definition is a reasoning task, and the
 *   strongest model the owner has is the one they are already talking to.
 *
 *   THE SHAPE IS THE ONE `requestBasicAgents` ALREADY HAD, generalised from three fixed agents to
 *   one proposed agent: an agent asks, it lands on the owner's open-items list, and the owner
 *   approves in their own session through an owner-gated route. Nothing here creates anything.
 *   That separation is the point — the moment an account gains a new principal is exactly the
 *   moment the design says a person belongs in.
 *
 *   THE PROPOSAL IS A MEMORY RECORD, not a table. One key per proposal under
 *   `agents.proposals.<id>` in the owner's own namespace, which is where the owner can already
 *   read, list and delete it with tools they have. A new table would need a reason memory could
 *   not cover, and there isn't one: a proposal is a small document with a lifecycle of exactly two
 *   states.
 *
 *   TWO CEILINGS, BOTH ALREADY WRITTEN. A proposer may not ask for a scope it does not itself hold
 *   (`uncoveredScopes`, the same helper the device-auth escalation check uses, so the two cannot
 *   disagree), and no proposal may exceed what this node allows at all (node-scope-limit.ts, which
 *   leaves such a word out and names it). Neither is re-implemented here.
 * @structure AgentProposal · RunModeCorrection · heldTaskWarnings() · proposalApprovalUrl() · proposalNextStep() · proposalRunModeFor() ·
 *   proposalScopesFor() · approvalPreview() · approvalPreviews() · proposerIsOwnerSession() · proposeAgent() · listProposals() · readProposal() ·
 *   recordProposalDefinition() · settleProposal() · forgetProposer()
 * @usage
 *   const out = await proposeAgent({ config, storage }, principal, { name, purpose, scopes });
 * @version-history
 *   2026-12-29 — A proposal, what its page shows and what its approval gives stay within the most an
 *     agent may hold on this node (config.maxAgentScopes, node-scope-limit.ts), and the warning
 *     SCOPES_ABOVE_SERVER_LIMIT names what is left out (security review portion 92, L-1).
 *   2026-12-29 — approvalPreviews(): the previews of a whole list with one read of the account, for the
 *     lists on the home (security review portion 90). approvalPreview() is the same code for one.
 *   2026-12-26 — A proposal with commerce:*, exchange:* or connections:* also warns that every task waits for
 *     the owner (security review portion 76, coherence C10).
 *   2026-12-26 — A bundled agent whose name an agent or a waiting proposal of another app has gets a
 *     name of its own, and its own waiting proposal is found by the app, not by the name.
 *   2026-12-22 — forgetProposer() and `proposer_removed`: a proposal of a removed agent still waits for the
 *     owner, and approving it gives no later agent of the proposer's name the right to remove the new
 *     agent (security review portion 31).
 *   2026-12-22 — A proposal takes its room before it is stored (services/quota/room.ts).
 *   2026-12-21 — The second read of the waiting list and the write run under one lock per owner
 *     (withKeyLock), for every proposal: two proposals of one name sent together made two on
 *     PostgreSQL, where the awaits between the read and the write interleave (nightly sweep).
 *   2026-12-21 — `crew_file: true` proposes an agent that runs a crew file on the person's computer:
 *     no definition is stored or asked for, and crew_def with it is refused (crewfive recommendation 08).
 *   2026-12-20 — The runtime that checks a proposal's definition also counts its permissions from its
 *     `crew.menu` (proposal-scope-check.ts): the runtime's own words are added after the proposer's
 *     ceiling, each tool's within it, and what a proposer agent could not give is named (warning
 *     SCOPES_LEFT_OUT). With no runtime, or one older than per-tool words, `scope_check.checked` is false,
 *     `scopes` is the node's fallback and the warning SCOPES_NOT_COUNTED says so; proposing again counts
 *     it then (crewfive recommendation 05).
 *   2026-12-20 — A proposal's crew definition is checked by a connected crew runtime when it is
 *     proposed (proposal-def-check.ts): problems refuse the proposal with 422 CREW_INVALID in the
 *     runtime's words; with no runtime to ask it is written with `def_check.checked: false` and the
 *     warning DEFINITION_NOT_CHECKED (crewfive recommendation 07). Proposing a waiting unchecked
 *     proposal again checks it then (recheckWaiting), which its page tells the person to do.
 *   2026-12-20 — A proposal with a crew definition warns COMPUTER_RUNS_NO_CREWS when the computer it
 *     names never said it runs crew definitions, and NO_CREW_COMPUTER when none of the owner's
 *     computers did (wish-linux-koneen-k-ytt-notto-toimii-ohjeilla-crewaimeat-oikeudet).
 *   2026-12-16 — proposeAgent refuses the shared anonymous principal and a visitor from another node
 *     (403 ACCESS_DENIED: nobody could approve what they propose), refuses a proposal past
 *     MAX_WAITING_PROPOSALS waiting on the account (429 TOO_MANY_WAITING_PROPOSALS), and asks the memory
 *     write limits of the record before it writes (security review portion 19, F-4d068360f9).
 *   v1.13.0 — 2026-12-02 — approvalPreview(): every permission an approval would give, the place's
 *     default and the owner's "Allow always" words included, read without writing (Solo walk, A3).
 *   v1.12.1 — 2026-11-27 — A proposal for an operator service entry's id is refused 403 OPERATOR_SERVICE_KEY.
 *   v1.12.0 — 2026-11-12 — A proposal's `warnings` name a permission that holds every task of the
 *     agent for the owner's OK (heldTaskWarnings, code TASKS_WAIT_FOR_OWNER).
 *   v1.11.0 — 2026-11-11 — A proposal made from an app's bundled agent carries `source_app` (the app,
 *     the agent's name in it and the definition's hash). Only the node's own code sets it, through
 *     proposeAgent's fourth argument; a request body cannot. recordProposalDefinition() rewrites the
 *     hash when a newer definition of the app is published to the agent.
 *   v1.10.0 — 2026-10-31 — A proposal may carry `schedule`, a five-field cron the proposal's page
 *     starts with, so the owner's one press creates the agent and its clock together (v31 K47).
 *   v1.9.0 — 2026-10-31 — proposalApprovalUrl(baseUrl, id) is the proposal's own page on the home,
 *     where it is shown whole and started with one press (v31 K51).
 *   v1.8.0 — 2026-10-18 — proposalNextStep takes the proposal's permissions and adds one sentence when
 *     they cover organism:invite: the agent may invite people, and an invitation can create an account
 *     (wish-datakarttaan-ja-agentin-kuvaukseen-tieto-kutsuista-ja-tilien).
 *   v1.7.0 — 2026-10-11 — A proposal carries `warnings` for its definition (crew-def-warnings.ts): a
 *     definition that listens for direct messages and gives no member the dm tool is said at once.
 *   v1.6.0 — 2026-10-10 — A proposal may name one of the owner's connectors (`connector`, by id or
 *     by name); it is stored as `install_id` with `connector_name`, and the run mode is then
 *     corrected against that connector alone.
 *   v1.5.0 — 2026-10-02 — A `resident` ask on an account whose connected connectors all run by
 *     spawning is stored as `spawn` with `run_mode_corrected` saying so (proposalRunModeFor), and a
 *     proposal carries `ai:use` when the owner's crews think through the node (proposalScopesFor).
 *     Both are what the approval re-applies to a proposal stored before this.
 *   v1.4.0 — 2026-10-02 — A proposal always carries the crew runtime's scopes (memory:read,
 *     memory:write), added after the proposer's ceiling. A proposal with memory:write only made an
 *     agent that could not read its own definition.
 *   v1.3.0 — 2026-10-02 — proposerIsOwnerSession() exported, so the bundled-agent proposal caps its
 *     declared scopes by the same test that lifts the ceiling here.
 *   v1.2.0 — 2026-10-02 — proposalApprovalUrl() and proposalNextStep(): the REST answer and the MCP
 *     tool give the person the address of the page where they approve, in one sentence written
 *     once. Both said "in your profile under Agents", with no address to hand over.
 *   v1.1.0 — 2026-09-08 — A name already waiting comes back as the standing proposal instead of a
 *     second line on the owner's open items. Two agents reaching the same conclusion is normal.
 *   v1.0.0 — 2026-09-02 — Initial, replacing crew-forge as the way an agent comes into being.
 */
import { randomUUID } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { CrewDefDoc } from '../../data/basic-agents.js';
import { ownProposedAgentName } from '../../models/crew-def-schemas.js';
import { uncoveredScopes, scopeIsCovered } from '../../utils/scope-coverage.js';
import { placeAgentScopes } from './place-agent-scopes.js';
import { readStanding, standingWordsFor } from '../ai-standing/settings.js';
import { withCrewRuntimeScopes } from '../../data/crew-runtime-scopes.js';
import { addItem, listItems, closeItem } from '../open-items/open-items.js';
import { memoryCeilings } from '../memory/ceilings.js';
import { memoryRoom, reserveRoom } from '../quota/room.js';
import { isAnonymousPrincipal } from '../../auth/anonymous-principal.js';
import { isForeignPrincipal } from '../../utils/gaii.js';
import { basicAgentsApprovalUrl, residentRunnable } from '../node/connected-daemons.js';
import { ownerDefaultIsNode } from '../crews/menu.js';
import { findConnector, listConnectors } from '../connector/registry.js';
import { logger } from '../../utils/logger.js';
import { withKeyLock } from '../signals/signal-service.js';
import { crewDefWarnings, type CrewDefWarning } from '../crews/def-warnings.js';
import { TASK_START_FLOOR } from './task-rules.js';
import { offerSignalError, withDefaultOffer } from './default-offer.js';
import { checkProposalDefinition, pickCrewValidator, type ProposalDefCheck } from './internal/proposal-def-check.js';
import { checkProposalScopes, mergeCounted, scopeCheckWarnings, type ProposalScopeCheck } from './internal/proposal-scope-check.js';
import { nodeLimitWarnings, withinNodeLimit } from './node-scope-limit.js';
import { browserDomainsError } from '../crews/browser-domains.js';
import { withInvitesSentence } from './internal/invites.js';
import { isValidCron } from '../schedule-record/gate.js';
import { updateRecord, UNCHANGED } from '../record-cas.js';
import { serviceNameRefusal } from '../operator-services-record/service-key.js';

/**
 * The warning for a proposal whose permissions hold every task of the agent for the owner's OK
 * (services/agent/task-rules.ts TASK_START_FLOOR). The proposer learns it before the owner
 * approves, and can leave the permission out or say in the purpose that each task waits. Measured
 * on aimeat.io on 2026-11-12: an agent proposed for a daily run with exchange:write, where
 * exchange:invoke was enough for the app tools it calls, waited for the owner on every run.
 */
export function heldTaskWarnings(scopes: readonly string[]): CrewDefWarning[] {
  // The question floorScopesOf asks of a stored agent: a domain wildcard names the permission, a bare `*` does not.
  const named = scopes.filter(s => s !== '*');
  const held = TASK_START_FLOOR.filter(f => scopeIsCovered(named, f.scope)).map(f => f.scope);
  if (held.length === 0) return [];
  return [{
    code: 'TASKS_WAIT_FOR_OWNER',
    message: `With ${held.join(', ')} every task of this agent waits for the owner's OK, on each run of a schedule too, because the agent could spend money, or send or delete in the owner's name. `
      + 'Leave the permission out when the work does not need it: calling an app tool or a capability under what the owner already accepted needs exchange:invoke or work:request, and neither holds a task. '
      + 'When the work does need it, say in the purpose that the owner starts each task.',
  }];
}

/** Where one proposal lives. The prefix is listable, so the owner's tools can find them all. */
export const PROPOSAL_KEY_PREFIX = 'agents.proposals.';

/**
 * Where the person approves a proposal: the proposal's own page on the home, which shows it whole
 * with when it works and the one press that starts it. Without an id, the Agents page that lists
 * what waits. The Agents page was the address for every proposal until 2026-10-31; a buyer opened it
 * from the chat and found the proposal in the page's third section, with nothing at the top to press
 * (v28 #15, v31 K51).
 */
export function proposalApprovalUrl(baseUrl: string, proposalId?: string): string {
  if (!proposalId) return basicAgentsApprovalUrl(baseUrl);
  return `${baseUrl.replace(/\/+$/, '')}/v1/home?new-agent=1&proposal=${encodeURIComponent(proposalId)}`;
}

/**
 * What a proposing agent tells the person, written once for the REST answer and the MCP tool. It
 * names the address, because "in your profile under Agents" left an agent with nothing to hand
 * over and a person with a page to look for. When the proposal's permissions cover organism:invite,
 * the answer says that the agent may invite people and that an invitation can create an account
 * (services/agent/internal/invites.ts), so the person reads it before approving.
 */
export function proposalNextStep(
  displayName: string, approvalUrl: string, alreadyWaiting: boolean, scopes?: readonly string[],
): string {
  return withInvitesSentence(alreadyWaiting
    ? `${displayName} is already waiting for your approval. Open ${approvalUrl} and approve it there; nothing is made until you do.`
    : `Nothing has been created yet. Open ${approvalUrl} and approve ${displayName} there; your press makes it and gives it its instructions.`,
  scopes);
}

export type ProposalState = 'proposed' | 'approved' | 'declined';

/**
 * The app definition an agent was made from: the app (`<owner>/<filename>`), the agent's name inside
 * the app's manifest, and the hash of that definition (models/crew-def-schemas.ts crewDefHash).
 */
export interface BundledAgentSource {
  app_id: string;
  agent_name: string;
  definition_hash: string;
}

/** A run mode the proposer asked for and no connected connector of the owner's could run. */
export interface RunModeCorrection {
  asked: string;
  reason: string;
}

/**
 * The run mode a proposal is stored and approved with, and the correction when it differs. A
 * `resident` ask on an account whose connected connectors all run agents by spawning (every
 * `aimeat connect serve`, and so every hosted place) is `spawn`: measured 2026-10-02 on a hosted
 * place, a chat proposed `resident`, the owner approved, and the task stayed active for twelve
 * minutes because nothing there keeps an agent up. With no connector connected nothing can be
 * said, and the ask stands. Ruled by Jouni on 2026-10-02.
 */
export function proposalRunModeFor(owner: string, asked: string | undefined, installId?: string | null): { run_mode: string; corrected: RunModeCorrection | null } {
  const wanted = String(asked ?? 'spawn');
  // With a connector named, the answer is that connector's: the agent runs the way the machine it
  // is ordered to runs agents. A named connector that is not connected says nothing, and the ask stands.
  if (wanted !== 'resident' || residentRunnable(owner, installId) !== false) return { run_mode: wanted, corrected: null };
  return {
    run_mode: 'spawn',
    corrected: {
      asked: wanted,
      reason: 'Your connector runs agents by starting a worker per job, so this agent runs as spawn; nothing on this account keeps an agent resident.',
    },
  };
}

/**
 * The scopes an agent is proposed and approved with: the job's, the crew runtime's
 * (data/crew-runtime-scopes.ts), and `ai:use` when the owner's crews think through this node
 * (services/crews/menu.ts ownerDefaultIsNode), because /v1/llm requires that word and an agent
 * approved onto the node road without it is refused on its first model call. Added after the
 * proposer's ceiling, like the runtime's scopes: they are what the agent needs to run at all, and
 * the owner sees the whole list before pressing. Ruled by Jouni on 2026-10-02. None of them is above
 * the most an agent may hold on this node (node-scope-limit.ts).
 */
export async function proposalScopesFor(ctx: ProposalContext, owner: string, asked: readonly string[]): Promise<string[]> {
  return withinNodeLimit(ctx.config, await proposalWords(ctx, owner, asked)).scopes;
}

/** The words of proposalScopesFor() before the node's limit, which the proposal's warning names. */
async function proposalWords(ctx: ProposalContext, owner: string, asked: readonly string[]): Promise<string[]> {
  const scopes = withCrewRuntimeScopes(asked);
  if (!scopes.includes('ai:use') && await ownerDefaultIsNode(ctx, owner)) scopes.push('ai:use');
  return scopes;
}

/** What an approval now would give the agent, read without writing anything. */
export interface ApprovalPreview {
  /** Every permission word the agent would hold, in the order the approval adds them. */
  holds: string[];
  /** True when the place's default for agents is part of it (a node the store sold). */
  place_default: boolean;
  /**
   * On a store place, the words the agent would hold beyond the place's default: what the proposal
   * asked that the default leaves with the owner (sending in their name, a payment). The page names
   * them, because its one sentence about the default says the agent cannot do them. Empty elsewhere.
   */
  beyond_place: string[];
}

/**
 * The permissions an approval of this proposal would give the agent, the same three sources the
 * approval route writes (routes/agents-v2/agent-proposals.ts): the proposal's own words with the
 * runtime's (proposalScopesFor), the place's default on a store place (services/agent/place-agent-scopes.ts
 * placeAgentScopes), and the owner's "Allow always" words (services/ai-standing/settings.ts). Nothing
 * is recorded: the approval's own steps mark the agent as having had the default.
 *
 * WHY. The proposal page said "your saved data, notifications to you, your AI budget", and the agent
 * the owner started held about 25 permissions, agent deletion and the marketplace among them (Solo
 * walk 2026-12-02, A3). Jouni kept the place's default and asked the page to say it before the press
 * (decision-an-agent-proposal-shows-every-permission-the-agent-will-hold).
 */
export async function approvalPreview(ctx: ProposalContext, owner: string, asked: readonly string[]): Promise<ApprovalPreview> {
  return (await approvalPreviews(ctx, owner, [asked]))[0];
}

/**
 * approvalPreview() for a list of proposals of one owner, in the list's order: the owner's AI default and
 * "Allow always" words are the same for every proposal, so they are read once and not per proposal.
 */
export async function approvalPreviews(ctx: ProposalContext, owner: string, asked: ReadonlyArray<readonly string[]>): Promise<ApprovalPreview[]> {
  if (asked.length === 0) return [];
  const lists = asked.map(a => withCrewRuntimeScopes(a));
  // The rule of proposalScopesFor, with its one read shared by the list.
  if (lists.some(l => !l.includes('ai:use')) && await ownerDefaultIsNode(ctx, owner)) {
    for (const l of lists) if (!l.includes('ai:use')) l.push('ai:use');
  }
  const place = placeAgentScopes(ctx.config);
  let standing: readonly string[] = [];
  try {
    standing = standingWordsFor(ctx.config, await readStanding(ctx.storage, `${owner}@${ctx.config.nodeId}`));
  } catch (err) {
    // The preview without them still says everything the place's default gives; the approval adds them.
    logger.warn(`[agent-proposals] the owner's "Allow always" words were not read for a preview: ${(err as Error).message}`);
  }
  return lists.map(list => {
    const holds = withinNodeLimit(ctx.config, list).scopes;
    for (const w of [...(place ?? []), ...standing]) if (!scopeIsCovered(holds, w)) holds.push(w);
    return { holds, place_default: place !== null, beyond_place: place ? holds.filter(w => !scopeIsCovered(place, w)) : [] };
  });
}

export interface AgentProposal {
  id: string;
  /** The bare agent name the proposer suggests. The GAII is built at creation, never here. */
  name: string;
  display_name: string;
  /** Why this agent should exist, in the proposer's words. This is what the owner reads. */
  purpose: string;
  scopes: string[];
  mode: string;
  run_mode: string;
  /**
   * Set when the proposer asked for a run mode none of the owner's connected connectors can honour,
   * and `run_mode` is the one they can: what was asked, and why it changed. Absent or null otherwise.
   */
  run_mode_corrected?: RunModeCorrection | null;
  /**
   * The connector the agent is proposed for, by install id, and its name when the proposal was
   * written. Absent or null when the proposer named none: the approval then decides, or the first
   * connected connector takes it.
   */
  install_id?: string | null;
  connector_name?: string | null;
  /** What it would BE. Optional: an owner may approve a proposal and seed it later. */
  crew_def: CrewDefDoc | null;
  /**
   * Whether a connected crew runtime checked `crew_def` when it was proposed, and which agent's
   * runtime did (proposal-def-check.ts). `checked: false` when none could be asked; absent on a
   * proposal with no definition and on one stored before 2026-12-20, which nothing checked either.
   */
  def_check?: ProposalDefCheck | null;
  /**
   * True when the agent runs a crew file on the person's computer: the node stores no definition for
   * it and the approval does not ask for one. Absent otherwise (crewfive recommendation 08).
   */
  crew_file?: boolean;
  /**
   * Whether the same crew runtime counted the permissions `crew_def` needs (its `crew.menu`: the
   * runtime's own words and each tool's), what that added to `scopes`, and which tool words a proposer
   * agent could not give (proposal-scope-check.ts). `checked: false` when none could be asked, so
   * `scopes` is the node's fallback; absent on a proposal with no definition or stored before 2026-12-20.
   */
  scope_check?: ProposalScopeCheck | null;
  /**
   * When it would work on a clock, as a five-field cron in the owner's time zone ("0 7 * * *" every
   * morning at 7, "0 7 * * 1-5" on weekdays). The proposal's page starts with this time chosen, and
   * the owner's one press creates the agent and its schedule together. Absent or null: no clock.
   * Added 2026-10-31: the chat asked a buyer to come back and say "continue" for the schedule (v31 K47).
   */
  schedule?: string | null;
  /**
   * What the definition would do that its author very likely did not intend
   * (services/crews/def-warnings.ts). Empty when there is nothing to say; absent on a proposal
   * stored before 2026-10-11.
   */
  warnings?: CrewDefWarning[];
  /**
   * Set when the proposal was made from an agent an app bundles (services/app/agent-propose.ts).
   * The app's status, its list of running copies and its stop action find the approved agent by
   * this, never by the agent's name. Absent on any other proposal and on one stored before 2026-11-11.
   */
  source_app?: BundledAgentSource | null;
  /** Who asked. A GAII, or the owner's own name when a person drafted it in their session. */
  proposed_by: string;
  /**
   * The agent that asked was removed while the proposal waited. An approval then records nobody as the
   * one who registered the new agent: `proposed_by` is an address a later agent of the same name has too,
   * and the one who registered an agent may remove it.
   */
  proposer_removed?: true;
  proposed_at: string;
  state: ProposalState;
  settled_at: string | null;
  /** The open-items row this proposal put on the owner's list, so settling can close it. */
  item_id: string | null;
}

export interface ProposalContext { config: AimeatConfig; storage: Storage }

type Fail = { ok: false; status: number; code: string; message: string };
const fail = (status: number, code: string, message: string): Fail => ({ ok: false, status, code, message });

const proposalKey = (id: string) => `${PROPOSAL_KEY_PREFIX}${id}`;

/** Only a name a GAII can carry, and one a person can say. Matches the agent-name rule elsewhere. */
const NAME_SHAPE = /^[a-z][a-z0-9-]{1,38}[a-z0-9]$/;

export interface ProposerPrincipal {
  /** The full identity that is asking: a GAII, or the bare owner name for an owner session. */
  sub: string;
  owner: string;
  roles: string[];
  scopes: string[];
  /** A visitor from another node (isForeignPrincipal). */
  federated?: boolean;
  /** The identity anonymous mode injects (isAnonymousPrincipal). */
  anonymous?: boolean;
}

/** The most proposals one account may have waiting for the owner's decision. */
export const MAX_WAITING_PROPOSALS = 50;

/**
 * The account holder in person: an owner or operator session that is not an agent. Its session IS
 * the permission, so the proposal ceiling does not apply to it. One copy, read by proposeAgent and
 * by the bundled-agent proposal, which caps rather than refuses (app-agent-propose.ts).
 */
export function proposerIsOwnerSession(principal: ProposerPrincipal): boolean {
  return (principal.roles.includes('owner') || principal.roles.includes('operator'))
    && !principal.roles.includes('agent');
}

/**
 * Put a proposed agent in front of its owner. CREATES NOTHING.
 *
 * `forOwner` is what the caller said the agent is for; it must be the caller's own owner. A
 * proposal for somebody else's account is refused rather than quietly retargeted, which is the
 * same rule the enrolment and basic-agents doors already apply.
 */
export async function proposeAgent(
  ctx: ProposalContext,
  principal: ProposerPrincipal,
  input: {
    name: string; display_name?: string; purpose: string; scopes?: string[];
    mode?: string; run_mode?: string; crew_def?: CrewDefDoc | null; for_owner?: string;
    /** The agent runs a crew file on the person's computer, so the node keeps no definition for it. */
    crew_file?: boolean;
    /** One of the owner's connectors, by install id or by name. */
    connector?: string;
    /** A five-field cron the proposal's page starts with (AgentProposal.schedule). */
    schedule?: string | null;
  },
  /**
   * What the node's own code states about the proposal. Kept out of `input` because the REST route
   * and the MCP tool pass a request body there, and a caller must not be able to claim an app.
   */
  stated?: { sourceApp?: BundledAgentSource },
): Promise<{ ok: true; proposal: AgentProposal; alreadyWaiting?: boolean } | Fail> {
  const { config, storage } = ctx;
  const schedule = typeof input.schedule === 'string' ? input.schedule.trim() : '';
  if (input.schedule != null && (typeof input.schedule !== 'string'
    || (schedule !== '' && (schedule.split(/\s+/).length !== 5 || !isValidCron(schedule))))) {
    return fail(400, 'INVALID_INPUT', 'schedule is a five-field cron such as "0 7 * * *" (every morning at 7) or "0 7 * * 1-5" (weekdays at 7).');
  }

  // An app grant is consent to USE this account; an ecosystem app is a different principal class
  // with its own onboarding. Neither has any business adding a principal to somebody's account.
  if (principal.roles.includes('app') || principal.roles.includes('ecosystem')) {
    return fail(403, 'ACCESS_DENIED',
      'This is for the account holder and their own agents. An app cannot propose a new agent on your behalf.');
  }

  // A proposal waits for the account holder in person (the approve route is requireOwnerPrincipal).
  // The shared anonymous principal's account is reserved and nobody holds it, and a visitor from
  // another node holds no account here, so what either proposes can never be approved; each proposal
  // still added a record and an open item, without limit (security review portion 19, F-4d068360f9).
  if (isAnonymousPrincipal(principal) || isForeignPrincipal(principal)) {
    return fail(403, 'ACCESS_DENIED',
      'A new agent is proposed for your own account on this server, and you approve it there. Sign in with your own account and propose it again.');
  }

  const owner = principal.owner;
  if (input.for_owner && input.for_owner !== owner) {
    return fail(403, 'ACCESS_DENIED',
      'You can only propose an agent for your own account.');
  }

  let name = String(input.name ?? '').trim();
  if (!NAME_SHAPE.test(name)) {
    return fail(400, 'INVALID_INPUT',
      'An agent name is 3 to 40 characters, lowercase letters, digits and hyphens, starting with a letter.');
  }
  const purpose = String(input.purpose ?? '').trim();
  if (purpose.length < 10) {
    return fail(400, 'INVALID_INPUT',
      'Say what this agent is for, in a sentence the owner can decide from.');
  }

  const existing = await storage.getAgentsByOwner(owner);
  const all = await listProposals({ config, storage }, owner);
  // TWO APPS CAN GIVE ONE NAME, because a bundled agent's name is cut to 40 characters. The app is
  // what identifies such a proposal: its own waiting one comes back whatever its name is, and a name
  // that an agent or a waiting proposal of another app has is not used for this one.
  const from = stated?.sourceApp;
  if (from) {
    const own = all.find(p => p.state === 'proposed' && isFromBundled(p, from));
    if (own) return recheckWaiting(ctx, principal, own);
    const holder = all.find(p => p.name === name
      && (p.state === 'proposed' || (p.state === 'approved' && existing.some(a => a.name === name))));
    if (holder?.source_app && !isFromBundled(holder, from)) name = ownProposedAgentName(name, from.app_id);
  }
  if (existing.some(a => a.name === name)) {
    return fail(409, 'NAME_TAKEN', `You already have an agent called "${name}".`);
  }
  // An operator service's name is its service's while the entry exists (services/operator-services-record/service-key.ts).
  const reserved = serviceNameRefusal(config, name);
  if (reserved) return fail(reserved.status, reserved.code, reserved.message);

  // ALREADY WAITING IS NOT A NEW ASK. Two agents reaching the same conclusion about what this
  // account needs is the normal case, and a second line on the owner's open items for the same name
  // is noise they have to read twice to find out it says the same thing. The standing proposal
  // comes back instead, so the caller can tell the person what is already in front of them. Same
  // shape as `already_asked` on the basic-agents request, for the same reason.
  const waitingAll = all.filter(p => p.state === 'proposed');
  const waiting = waitingAll.find(p => p.name === name);
  if (waiting) return recheckWaiting(ctx, principal, waiting);
  // A BOUNDED QUEUE. Each waiting proposal is a record and a line on the owner's open items, and the
  // owner decides each one in person, so more than MAX_WAITING_PROPOSALS is not a queue they work.
  if (waitingAll.length >= MAX_WAITING_PROPOSALS) {
    return fail(429, 'TOO_MANY_WAITING_PROPOSALS',
      `${waitingAll.length} proposed agents already wait for the owner's decision. The owner approves or declines them `
      + `on the Agents page (${config.baseUrl}/v1/profile?tab=agents), and then a new one can be proposed.`);
  }

  // IF A DEFINITION IS OFFERED, IT HAS TO BE ABLE TO RUN. The seed door validates nothing — it
  // cannot, which is its whole justification: there is no runtime to ask, and asking the target's
  // own runtime is the circle that ended crew-forge. So an empty or shapeless definition would be
  // written down happily and then refused by the runtime at first start, which is exactly the
  // "an agent with nothing to be" state the seed exists to remove.
  //
  // This is the cheap subset that decides whether a definition can do anything at all, and the
  // same rule check:crew-defs applies to what this repo ships. crewaimeat's validator remains the
  // authority on everything past it; refusing here means the owner is never shown a proposal that
  // could not have worked.
  // A CREW FILE IS ITS OWN DEFINITION. The computer runs the crew file of the agent's name (crewaimeat's
  // spawner reads the file, not crews.registry.<agent>), so the proposal stores no definition and the
  // approval does not ask for one (crewfive recommendation 08). Both at once say two different things.
  if (input.crew_file != null && typeof input.crew_file !== 'boolean') {
    return fail(400, 'INVALID_INPUT', 'crew_file is true when the agent runs a crew file on the person\'s computer, else leave it out.');
  }
  if (input.crew_file === true && input.crew_def) {
    return fail(400, 'INVALID_INPUT', 'Send crew_def or crew_file, not both: an agent that runs a crew file on its computer gets no definition on the node.');
  }
  const def = input.crew_def ?? null;
  if (def) {
    const agents = Array.isArray(def.agents) ? def.agents : [];
    const tasks = Array.isArray(def.tasks) ? def.tasks : [];
    if (agents.length === 0 || tasks.length === 0) {
      return fail(400, 'INVALID_CREW_DEF',
        'The crew definition needs at least one agent and one task, or the agent has nothing to run.');
    }
    if (!tasks.some(t => typeof t?.description === 'string' && t.description.includes('{{ctx.prompt}}'))) {
      return fail(400, 'INVALID_CREW_DEF',
        'At least one task must take {{ctx.prompt}}, or the agent answers the same thing every run.');
    }
    // THE REFERENCE IS `name` FIRST AND `role` ONLY WHEN THERE IS NO NAME — crewaimeat's
    // `_agent_key`, which is the validator that actually runs the thing. This read the role alone,
    // so every definition the Crew tab's own starting shapes produce (member `name: 'researcher'`,
    // task `agent: 'researcher'`) was refused here as naming nobody. Measured in a browser
    // 2026-09-08: all three shapes, every time.
    const keys = new Set(agents.map(x => x?.name || x?.role).filter(Boolean));
    const orphan = tasks.find(t => !keys.has(t?.agent));
    if (orphan) {
      return fail(400, 'INVALID_CREW_DEF',
        `Task "${orphan.id}" names "${orphan.agent}", which is not one of the definition's agents.`);
    }
    // The workflow signals of its first offer are whole and name a key the runtime can write, or
    // there are none (agent-default-offer.ts offerSignalError).
    const signals = offerSignalError(def, name);
    if (signals) return fail(400, 'INVALID_CREW_DEF', signals);
    // A member with the tool `browser` needs the hostnames it may open, each a plain public
    // hostname, so the owner is never shown an agent with a browser and no limit
    // (crew-browser-domains.ts).
    const browser = browserDomainsError(def);
    if (browser) return fail(400, 'INVALID_CREW_DEF', browser);
  }

  const asked = Array.isArray(input.scopes) ? input.scopes.filter(s => typeof s === 'string') : [];

  // THE CEILING. An agent may not propose a principal that can do more than the agent proposing
  // it — otherwise a narrow agent becomes a way to mint a wide one, and the owner approving it is
  // reading a name and a purpose, not a scope diff. The same helper and the same rule as the
  // device-auth escalation check. An OWNER session holds no scopes because its session IS the
  // permission, so the ceiling does not apply to it.
  if (!proposerIsOwnerSession(principal)) {
    const beyond = uncoveredScopes(principal.scopes, asked);
    if (beyond.length > 0) {
      return fail(403, 'SCOPE_ESCALATION',
        `You cannot propose an agent that would hold more than you do. Beyond yours: ${beyond.join(', ')}.`);
    }
  }

  // THE RUNTIME'S OWN WORDS ARE ADDED, NOT ASKED FOR, and after the ceiling, because they are not
  // the proposer's grant: they are what any crew agent needs to start (data/crew-runtime-scopes.ts).
  // Measured 2026-10-02 on a hosted place: a chat proposed memory:write only, as the guidance then
  // said, and the approved agent could not read its own definition and never ran. The owner sees
  // the whole list on the proposal before pressing, and approving adds them again for a proposal
  // stored before this.
  const words = await proposalWords(ctx, owner, asked);
  let scopes = withinNodeLimit(config, words).scopes;

  // WHICH MACHINE, when the proposer says. Resolved now to the install id, so the owner approves a
  // machine and not a name that could mean another one by then. A name nobody has is refused
  // before anything is written, and the refusal lists what there is to choose from.
  let installId: string | null = null;
  let connectorName: string | null = null;
  let chosenRunsCrews = false;
  const askedConnector = typeof input.connector === 'string' ? input.connector.trim() : '';
  if (askedConnector) {
    const hit = await findConnector(ctx, owner, askedConnector);
    if (hit === 'ambiguous') {
      return fail(400, 'AMBIGUOUS_CONNECTOR',
        `More than one of this account's connectors is called "${askedConnector}". Name it by its id (GET /v1/agents/v2/connectors).`);
    }
    if (!hit) {
      const known = (await listConnectors(ctx, owner)).map(c => c.name ?? c.id);
      return fail(400, 'UNKNOWN_CONNECTOR', known.length
        ? `This account has no connector called "${askedConnector}". It has: ${known.join(', ')}.`
        : `This account has no connector yet, so none can be named. Leave connector out, and the agent goes to the first one that connects.`);
    }
    installId = hit.id;
    connectorName = hit.name;
    chosenRunsCrews = hit.runs_crews;
  }
  // A definition runs only where crewaimeat runs it: said now, so the owner does not approve an agent
  // nothing will ever start (seen on a Linux computer with the connector alone, 2026-12-20).
  const computerWarnings: CrewDefWarning[] = [];
  if (input.crew_def) {
    if (installId && !chosenRunsCrews) {
      computerWarnings.push({
        code: 'COMPUTER_RUNS_NO_CREWS',
        message: `The computer ${connectorName ?? installId} has not said that it runs crew definitions, so nothing on it will start this agent. Choose a computer that runs crewaimeat, or install crewaimeat on this one by its README (github.com/miikkij/crewaimeat).`,
      });
    } else if (!installId && !(await listConnectors(ctx, owner)).some(c => c.runs_crews)) {
      computerWarnings.push({
        code: 'NO_CREW_COMPUTER',
        message: 'None of your computers has said that it runs crew definitions, so this agent waits until one does. Install crewaimeat on a computer by its README (github.com/miikkij/crewaimeat); it connects the computer itself.',
      });
    }
  }

  // THE RUNTIME HAS THE SAY ON THE DEFINITION, asked now rather than at the first run: the approval
  // writes it without asking anyone (crewSeedAuthored), so a tool the runtime does not have was
  // approved and the agent's first run refused to load it. The document checked is the one the
  // approval writes, completed with its offer. Refused here, nothing is written; unchecked, the
  // proposal says so to the proposer and on the owner's page (proposal-def-check.ts).
  const displayName = String(input.display_name ?? '').trim() || name;
  let defCheck: ProposalDefCheck | null = null;
  let scopeCheck: ProposalScopeCheck | null = null;
  if (input.crew_def) {
    const written = withDefaultOffer(input.crew_def as unknown as Record<string, unknown>, { name, displayName, purpose });
    const validator = await pickCrewValidator(ctx, owner);
    const checked = await checkProposalDefinition(ctx, owner, principal, written, validator ?? null);
    if (!checked.ok) {
      return fail(422, 'CREW_INVALID',
        `${checked.byName}'s crew runtime found ${checked.errors.length} problem${checked.errors.length === 1 ? '' : 's'} `
        + `in the definition, so nothing was proposed: ${checked.errors.map((e, i) => `${i + 1}) ${e}`).join(' ')} `
        + 'Fix the definition and propose again.');
    }
    defCheck = checked.check;
    // THE RUNTIME COUNTS THE PERMISSIONS, the same runtime that checked the definition: its own words
    // after the ceiling, each tool's within it, and what a proposer agent could not give named
    // (proposal-scope-check.ts). Before the waiting list is read again below, because this is a
    // tunnel round trip too.
    const counted = mergeCounted(scopes, await checkProposalScopes(ctx, validator, principal, written),
      proposerIsOwnerSession(principal) ? null : principal, config);
    scopes = counted.scopes;
    scopeCheck = counted.check;
    computerWarnings.push(...scopeCheckWarnings(scopeCheck, config));
    if (!defCheck.checked) {
      computerWarnings.push({
        code: 'DEFINITION_NOT_CHECKED',
        message: (defCheck.reason === 'no_runtime'
          ? 'No computer that runs crew definitions was connected, so nothing checked this definition.'
          : 'The computer asked to check this definition did not answer, so nothing checked it.')
          + ' The owner sees that before approving, and the first run may refuse it. Propose the same agent again once crewaimeat runs on one of the owner\'s computers, and the waiting proposal is checked then.',
      });
    }
  }

  // A run mode nobody connected here can run is corrected now, so the owner approves what will run.
  const runMode = proposalRunModeFor(owner, input.run_mode, installId);

  const now = new Date().toISOString();
  const proposal: AgentProposal = {
    id: randomUUID(),
    name,
    display_name: displayName,
    purpose,
    scopes,
    mode: String(input.mode ?? 'task-runner'),
    run_mode: runMode.run_mode,
    run_mode_corrected: runMode.corrected,
    install_id: installId,
    connector_name: connectorName,
    crew_def: input.crew_def ?? null,
    ...(input.crew_file === true ? { crew_file: true } : {}),
    ...(defCheck ? { def_check: defCheck } : {}),
    ...(scopeCheck ? { scope_check: scopeCheck } : {}),
    ...(schedule ? { schedule } : {}),
    warnings: [
      ...crewDefWarnings(input.crew_def), ...heldTaskWarnings(scopes), ...computerWarnings,
      ...nodeLimitWarnings(config, [...words, ...(scopeCheck?.checked ? scopeCheck.left_out : [])]),
    ],
    ...(stated?.sourceApp ? { source_app: stated.sourceApp } : {}),
    proposed_by: principal.sub,
    proposed_at: now,
    state: 'proposed',
    settled_at: null,
    item_id: null,
  };

  const ownerGhii = `${owner}@${config.nodeId}`;
  // ONE WRITER PER OWNER, from the second read of the waiting list to the write. The checks above
  // await the store and, for a definition, a tunnel round trip, so the same name may have been
  // proposed meanwhile; and a read that is not held to the write lets two requests sent together
  // both find no proposal and both write one (two proposals for one name on PostgreSQL, where the
  // awaits between the read and the write interleave). In this process; the node runs one.
  return withKeyLock(`agent-proposal:${ownerGhii}`, async (): Promise<{ ok: true; proposal: AgentProposal; alreadyWaiting?: boolean } | Fail> => {
    const waitingNow = (await listProposals({ config, storage }, owner)).filter(p => p.state === 'proposed');
    if (from && waitingNow.some(p => p.name === name && p.source_app && !isFromBundled(p, from))) {
      proposal.name = ownProposedAgentName(name, from.app_id);
    }
    const arrived = waitingNow.find(p => (from && isFromBundled(p, from)) || p.name === proposal.name);
    if (arrived) return { ok: true, proposal: arrived, alreadyWaiting: true };
    if (waitingNow.length >= MAX_WAITING_PROPOSALS) {
      return fail(429, 'TOO_MANY_WAITING_PROPOSALS',
        `${waitingNow.length} proposed agents already wait for the owner's decision. The owner approves or declines them `
        + `on the Agents page (${config.baseUrl}/v1/profile?tab=agents), and then a new one can be proposed.`);
    }

    // The record answers to the memory write limits (value size, key count, the owner's byte budget),
    // refused before anything is written: it is stored below with setMemory, which asks none of them.
    const ceilings = await memoryCeilings({ storage, config }, ownerGhii, [{ key: proposalKey(proposal.id), value: proposal }]);
    if (!ceilings.ok) return fail(ceilings.refusal.status, ceilings.refusal.code, ceilings.refusal.message);
    const room = await reserveRoom({ storage, config }, memoryRoom({ storage, config }, ownerGhii, ceilings.measured.addedBytes, principal));
    if (!room.ok) return fail(413, 'QUOTA_EXCEEDED', room.reason);
    try {
      const item = await addItem(storage, ownerGhii, {
        title: `Approve a new agent: ${proposal.display_name} — ${purpose.slice(0, 100)}`,
        kind: 'decision',
        origin: principal.sub,
        by: principal.sub === owner ? 'person' : 'ai',
      });
      proposal.item_id = item?.id ?? null;

      await storage.setMemory({
        key: proposalKey(proposal.id),
        ownerGaii: ownerGhii,
        value: proposal as unknown as Record<string, unknown>,
        visibility: 'owner',
        tags: ['agent-proposal'],
        ttlHours: null,
        version: 1,
        createdAt: now,
        updatedAt: now,
      });
    } finally { await room.release(); }

    logger.info('Agent proposed', {
      event: 'agent_v2.proposed', owner, name: proposal.name, by: principal.sub, item: proposal.item_id,
    });
    return { ok: true, proposal };
  });
}

/**
 * The standing proposal, for a proposer who asks again. A proposal whose definition nothing checked
 * is checked now when a crew runtime of the owner can be asked, which is what the proposal's page
 * tells the person to do: start crewaimeat and ask their AI again. Found problems are refused in the
 * runtime's words, and the waiting proposal stays for the owner to decline; a clean check is written
 * to the proposal on its version and its DEFINITION_NOT_CHECKED warning goes.
 */
async function recheckWaiting(
  ctx: ProposalContext, principal: ProposerPrincipal, waiting: AgentProposal,
): Promise<{ ok: true; proposal: AgentProposal; alreadyWaiting: true } | Fail> {
  const needDef = waiting.def_check?.checked !== true;
  // A proposal stored before the count has no scope_check: counting it now would add words to a list
  // the owner may already have read, so only a proposal that recorded "not counted" is counted again.
  const needScopes = waiting.scope_check?.checked === false;
  if (!waiting.crew_def || (!needDef && !needScopes)) return { ok: true, proposal: waiting, alreadyWaiting: true };
  const written = withDefaultOffer(waiting.crew_def as unknown as Record<string, unknown>, {
    name: waiting.name, displayName: waiting.display_name, purpose: waiting.purpose,
  });
  const validator = await pickCrewValidator(ctx, principal.owner);
  if (!validator) return { ok: true, proposal: waiting, alreadyWaiting: true };
  let check: ProposalDefCheck | null = null;
  if (needDef) {
    const checked = await checkProposalDefinition(ctx, principal.owner, principal, written, validator);
    if (!checked.ok) {
      return fail(422, 'CREW_INVALID',
        `${checked.byName}'s crew runtime found ${checked.errors.length} problem${checked.errors.length === 1 ? '' : 's'} `
        + `in the definition of the proposal that waits: ${checked.errors.map((e, i) => `${i + 1}) ${e}`).join(' ')} `
        + `The owner declines it on its page (${proposalApprovalUrl(ctx.config.baseUrl, waiting.id)}), and then a fixed one can be proposed.`);
    }
    if (checked.check.checked) check = checked.check;
  }
  let counted: { scopes: string[]; check: ProposalScopeCheck } | null = null;
  if (needScopes) {
    const c = mergeCounted(waiting.scopes, await checkProposalScopes(ctx, validator, principal, written),
      proposerIsOwnerSession(principal) ? null : principal, ctx.config);
    if (c.check.checked) counted = c;
  }
  if (!check && !counted) return { ok: true, proposal: waiting, alreadyWaiting: true };
  const settled = new Set([...(check ? ['DEFINITION_NOT_CHECKED'] : []), ...(counted ? ['SCOPES_NOT_COUNTED', 'TASKS_WAIT_FOR_OWNER'] : [])]);
  const next = await updateRecord<AgentProposal | null>(
    ctx.storage, `${principal.owner}@${ctx.config.nodeId}`, proposalKey(waiting.id),
    v => (v && typeof v === 'object' ? v as AgentProposal : null),
    cur => (cur && cur.state === 'proposed'
      ? {
        ...cur,
        ...(check ? { def_check: check } : {}),
        ...(counted ? { scopes: counted.scopes, scope_check: counted.check } : {}),
        warnings: [
          ...(cur.warnings ?? []).filter(w => !settled.has(w.code)),
          ...(counted ? [...scopeCheckWarnings(counted.check, ctx.config), ...heldTaskWarnings(counted.scopes)] : []),
          ...(counted?.check.checked ? nodeLimitWarnings(ctx.config, counted.check.left_out) : []),
        ],
      }
      : UNCHANGED),
    { tag: 'agent-proposal', visibility: 'owner' },
  );
  return { ok: true, proposal: next ?? waiting, alreadyWaiting: true };
}

/** Whether a proposal was made from this app's bundled agent. */
export function isFromBundled(p: AgentProposal, from: Pick<BundledAgentSource, 'app_id' | 'agent_name'>): boolean {
  return p.source_app?.app_id === from.app_id && p.source_app.agent_name === from.agent_name;
}

/** Every proposal on this account, newest first. */
export async function listProposals(ctx: ProposalContext, owner: string): Promise<AgentProposal[]> {
  const ownerGhii = `${owner}@${ctx.config.nodeId}`;
  const rows = await ctx.storage.listMemory(ownerGhii, { prefix: PROPOSAL_KEY_PREFIX });
  return rows
    .map(r => r.value as unknown as AgentProposal)
    .filter(p => p && typeof p.id === 'string')
    .sort((a, b) => (b.proposed_at ?? '').localeCompare(a.proposed_at ?? ''));
}

/** Mark the waiting proposals of a removed agent (AgentProposal.proposer_removed; services/agent/internal/forget-agent-grants.ts). */
export async function forgetProposer(ctx: ProposalContext, owner: string, gaii: string): Promise<void> {
  const theirs = (p: AgentProposal | null) => p?.state === 'proposed' && p.proposed_by === gaii && !p.proposer_removed;
  for (const p of await listProposals(ctx, owner)) {
    if (!theirs(p)) continue;
    await updateRecord<AgentProposal | null>(
      ctx.storage, `${owner}@${ctx.config.nodeId}`, proposalKey(p.id),
      v => (v && typeof v === 'object' ? v as AgentProposal : null),
      cur => (cur && theirs(cur) ? { ...cur, proposer_removed: true as const } : UNCHANGED),
      { tag: 'agent-proposal', visibility: 'owner' },
    );
  }
}

export async function readProposal(ctx: ProposalContext, owner: string, id: string): Promise<AgentProposal | null> {
  const ownerGhii = `${owner}@${ctx.config.nodeId}`;
  const row = await ctx.storage.getMemory(ownerGhii, proposalKey(id));
  return row ? (row.value as unknown as AgentProposal) : null;
}

/**
 * Record that the agent made from an approved proposal now runs another definition of its app:
 * `source_app.definition_hash` becomes `definitionHash`. Called after a newer definition of the
 * app's bundled agent was published to the agent (services/app/agent-deploy.ts). A proposal with no
 * `source_app` is left as it is. Written on the record's version, so a concurrent settle is not lost.
 */
export async function recordProposalDefinition(
  ctx: ProposalContext, owner: string, proposalId: string, definitionHash: string,
): Promise<void> {
  await updateRecord<AgentProposal | null>(
    ctx.storage, `${owner}@${ctx.config.nodeId}`, proposalKey(proposalId),
    v => (v && typeof v === 'object' ? v as AgentProposal : null),
    cur => (cur?.source_app && cur.source_app.definition_hash !== definitionHash
      ? { ...cur, source_app: { ...cur.source_app, definition_hash: definitionHash } }
      : UNCHANGED),
    { tag: 'agent-proposal', visibility: 'owner' },
  );
}

/** Record the owner's decision on the proposal and close the item it put on their list. */
export async function settleProposal(
  ctx: ProposalContext, owner: string, proposal: AgentProposal, state: 'approved' | 'declined',
): Promise<void> {
  const ownerGhii = `${owner}@${ctx.config.nodeId}`;
  const now = new Date().toISOString();
  const row = await ctx.storage.getMemory(ownerGhii, proposalKey(proposal.id));
  const next: AgentProposal = { ...proposal, state, settled_at: now };
  await ctx.storage.setMemory({
    key: proposalKey(proposal.id),
    ownerGaii: ownerGhii,
    value: next as unknown as Record<string, unknown>,
    visibility: 'owner',
    tags: ['agent-proposal'],
    ttlHours: null,
    version: (row?.version ?? 1) + 1,
    createdAt: row?.createdAt ?? now,
    updatedAt: now,
  });
  if (proposal.item_id) {
    // Best effort: the decision is recorded above, and a stale row on a list is a smaller problem
    // than a failed approval.
    try {
      const items = await listItems(ctx.storage, ctx.config, ownerGhii, owner);
      if (items.some(i => i.id === proposal.item_id)) {
        await closeItem(ctx.storage, ownerGhii, proposal.item_id, 'person');
      }
    } catch (err) {
      logger.warn('Agent proposal: could not close the owner list item', {
        owner, proposal: proposal.id, error: String(err),
      });
    }
  }
}
