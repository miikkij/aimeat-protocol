/**
 * @file src/storage/types/identity.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Identity + principal record types (owners, agents, ecosystem apps, GHII, sessions, personal nodes, agent activity). Extracted from src/storage/interface.ts to satisfy max-file-lines.
 * @version-history
 *   2026-12-27 — OwnerRecord.readOnlyAt, readOnlyBy and readOnlyReason (consumer accounts phase 7).
 *   2026-12-26 — AgentEnrolmentGrantRecord.approvedByPat, and createdBy names an operator who pressed
 *     (security review portion 73, F-0137bd5d27).
 *   2026-12-25 — AgentRecord.webhookSecret holds the sealed form (services/agent-messages/outbound-secrets.ts;
 *     security review portion 61b, F-7edfe092d0).
 *   2026-12-25 — AgentRecord.platformVersion may be null, which clears it (security review portion 58).
 *   2026-12-25 — EcosystemAppRecord.boundRef may be null, which clears it (security review portion 58).
 *   2026-12-16 — AgentIdentity.verifiedHost: the host a key-on-web check fetched the document from (stored
 *     in the identities JSON, no migration; decision-an-agent-identity-check-shows-the-host-it-was-checked-at).
 *   v1.18.0 — 2026-12-13 — AgentRecord.approvedByPat and EcosystemAppRecord.approvedByPat: the access
 *     token whose session gave the approval, so revoking that token ends it (migration 0163).
 *   v1.17.0 — 2026-12-13 — AgentRecord.identities, helloFacts and capabilityMap: the agent's identities
 *     in other systems, what it said in the introduction, and the node's grading of its capability
 *     test (migration 0161).
 *   v1.16.0 — 2026-12-05 — AgentRecord.managedBy and managedGroups: an agent the organisation's
 *     identity provider connected, and the groups that bound its permissions (migration 0150).
 *   v1.15.0 — 2026-11-19 — AgentRecord.taskStartAppWaits: the owner makes an app's start of a task
 *     that waits for them wait as any other caller's does (migration 0134).
 *   2026-11-19 — verificationLevel's comment says what the code writes: 3 is FTN or the EU wallet, 2 the operator.
 *   2026-12-03 — AgentRecord.pqPublicKey and pqPinnedAt: a v2 agent's pinned ML-DSA-65 key (migration 0142).
 *   v1.14.0 — 2026-10-25 — AgentRecord.credentialsValidAfter: a key rotation ends every credential issued
 *     before it (migration 0117; secaudit2026oct22, mcp-oauth:rekey-leaves-oauth-grant-live).
 *   v1.13.0 — 2026-10-23 — AgentRuntimeSource.llm takes 'local': the model runs on the crew's own
 *     machine (plan doc-mvlftkh9zmc9, C3.4).
 *   v1.12.0 — 2026-10-23 — AgentRecord.taskStartFloor: the floor permissions the owner in person
 *     lets this agent start work with (migration 0115).
 *   v1.11.0 — 2026-10-22 — EcoCapabilityApproval and EcosystemAppRecord.capabilityApprovals: the
 *     capabilities of other accounts the owner allowed to run an action of their outside app
 *     (migration 0112; secaudit 2026-10, capability-invoke.ts:ecosystem-source).
 *   v1.10.0 — 2026-10-20 — GrantsToIdentityCleared: what Storage.clearGrantsToIdentity() took away
 *     when an agent ended (secaudit 2026-10, agent-delete:gaii-keyed-grants-outlive-agent).
 *   v1.9.0 — 2026-10-18 — AgentRecord.clearance: the highest classification label the agent may read
 *     (migration 0107, plan doc-mvdipuyqraas L2).
 *   v1.8.0 — 2026-10-11 — AgentRecord.stoppedAt and stoppedBy: an agent the owner stopped (migration 0101).
 *   v1.7.0 — 2026-10-10 — EnrolmentGrantKind, with 'move': a grant that pins a new key over an
 *     enrolled agent's old one, for an agent the owner moves to another connector.
 *   v1.6.0 — 2026-10-02 — AgentRuntimeSource.llm: where the crew's model calls go ('node' | 'machine').
 *   v1.5.0 — 2026-10-02 — AgentRecord.taskStart: whether the agent's tasks start on their own,
 *     separate from `mode`, which also picks the Hello Integration flow.
 *   v1.4.0 — 2026-08-31 — Agent v2 identity: AgentRecord.runMode (spawn/resident, stored and shown,
 *     never enforced), identityVersion, cardJws/cardIssuedAt/enrolledAt, and the
 *     AgentEnrolmentGrantRecord one button press produces.
 *   v1.3.0 — 2026-08-23 — OwnerRecord.disabledAt/disabledBy/managedBy: the first "account exists
 *     but cannot act" state (BR-04 deactivation), and the SSO-connection fence for SCIM-managed
 *     accounts. Until now the only off switch an account had was erasure.
 *   v1.2.0 — 2026-08-13 — AgentRecord.registeredBy: who asked for this agent. The node recorded it
 *     on the device-authorization record and swept that record on expiry, so the answer survived
 *     about half an hour. Creation ledger, and the fence on agent-initiated deletion.
 *   v1.1.0 — 2026-08-13 — AgentRecord.consoleUrl: where the agent's HOST manages it. The node knows
 *     an agent exists and had no way to send its owner to the place it actually runs.
 *   v1.0.0 — 2026-07-13 — Extracted from src/storage/interface.ts (max-file-lines)
 */
import type { SemanticAnnotation } from './common.js';
import type { ScheduleConstraint } from './organisms-federation.js';
export interface OwnerRecord {
  name: string;
  displayName?: string;
  publicKey: string;   // base64 Ed25519 public key
  roles: string[];     // ['owner'] or ['owner', 'operator']
  createdAt: string;
  /**
   * Set when the account is deactivated (ISO timestamp). A deactivated account exists — its data,
   * memberships and history remain — but no credential acting in its name authenticates and no new
   * one is minted. This is the state a SCIM `active: false` lands in, and it is reversible:
   * reactivation clears the flag while previously revoked tokens stay dead. Null/absent = active.
   */
  disabledAt?: string | null;
  /** Who deactivated: an operator name or an SSO connection id (`sso:<id>`). Cleared on reactivation. */
  disabledBy?: string | null;
  /**
   * SSO connection id when this account's lifecycle is managed by an organisation's identity
   * provider (created or adopted through SCIM). A connection may only read, update or deactivate
   * accounts carrying ITS id here — this field is what refuses connection B access to A's people.
   */
  managedBy?: string | null;
  /**
   * Set while the operator keeps the account read only (ISO timestamp): the person signs in, reads and
   * exports, and nothing acting in the account's name writes (services/account/read-only.ts). Its own
   * state beside `disabledAt`: closing and opening the account leaves it as it is. Null/absent = writes.
   */
  readOnlyAt?: string | null;
  /** The operator, or their agent, who set it. Cleared with it. */
  readOnlyBy?: string | null;
  /** What the person reads as the reason when a write is refused. Cleared with it. */
  readOnlyReason?: string | null;
}

/**
 * What code backs an agent, as its runtime describes it. Both families answer one question.
 *
 * `kind` is deliberately open rather than a union: the node does not run these processes and has no
 * business deciding which runtimes may exist. `python` and `crew-def` are what exists today.
 */
export interface AgentRuntimeSource {
  /** What kind of thing runs, e.g. `python` for a code-backed crew, `crew-def` for a JSON one. */
  kind: string;
  /** Path to the file that runs, relative to the runtime's own root. */
  file?: string;
  /** Hash of that file's contents. The only field that changes when the code changes but nothing else does. */
  sha256?: string;
  /** Commit the file came from. */
  commit?: string;
  /** Which runtime read it, e.g. `crewaimeat 0.7.0`. */
  runtime?: string;
  /** For a JSON crew: which revision of the definition on this node was live. */
  definitionRevision?: number;
  /**
   * Where the crew's model calls go: `node` when they go through this node's /v1/llm with the agent's
   * own token (the node then picks the key: the agent's own, the owner's own, then the node's), or
   * `machine` when the crew calls its provider itself with a key on the machine that runs it. Absent
   * means the runtime has not said. services/ai/own-key-coverage.ts reads it (2026-10-02).
   * `local` when the model runs on the machine that runs the crew and no prompt leaves it: the one
   * value that lets the agent read content whose label refuses an outside model (2026-10-23, plan
   * doc-mvlftkh9zmc9 C3.4). The node records the claim and cannot check it.
   */
  llm?: 'node' | 'machine' | 'local';
  /** When the node recorded this. The node's clock, not the runtime's. */
  reportedAt?: string;
}

export interface AgentRecord {
  name: string;
  owner: string;
  gaii: string;
  displayName?: string;
  description?: string;
  capabilities: string[];
  publicKey: string;
  trustScore: number;
  morselBalance: number;
  createdAt: string;
  lastSeen: string;
  semantic?: SemanticAnnotation;  // Phase 0.7b
  defaultScopes?: string[];      // REQ-006 — scopes assigned at registration
  allowedOrigins?: string[];     // CORS — per-agent origin restrictions (Phase 3)
  dailySpendLimit?: number | null;
  /**
   * Default budget/run guards applied to this agent's schedules at creation
   * time (opt-in; the owner toggles these in the Agent Config tab). A schedule
   * inherits these and may override per-schedule. See ScheduleConstraint.
   */
  scheduleConstraintDefaults?: ScheduleConstraint[];
  federate?: boolean;
  technicalCapabilities?: AgentTechnicalCapability[];
  domainCapabilities?: string[];
  /** BCP-47 language codes the agent supports (kept separate from domainCapabilities). */
  languages?: string[];
  activityStats?: AgentActivityStats;
  modulesLoaded?: string[];
  agentLimitations?: string[];
  /** The agent's identities in other systems (Entra, an A2A card, a DID…); never a source of rights. */
  identities?: AgentIdentity[];
  /** What the agent said about how it works in the introduction (services/onboarding/hello-facts.ts). */
  helloFacts?: AgentHelloFacts;
  /** The latest capability test the node graded (services/onboarding/capability-test.ts). */
  capabilityMap?: AgentCapabilityMap;
  // Webhook delivery (Phase A push layer)
  webhookUrl?: string;
  /** Stored sealed with the node's data key; services/agent-messages/outbound-secrets.ts seals and opens it. */
  webhookSecret?: string;
  webhookEnabled?: boolean;
  webhookLastSuccess?: string;
  webhookLastFailure?: string;
  webhookFailCount?: number;
  // Platform identification (Phase B prep)
  platform?: string;
  /** In an update, null clears it: another platform reported with no version. */
  platformVersion?: string | null;
  platformDetectedBy?: 'auto' | 'self_report' | 'message_reply';
  /**
   * The primary LLM model driving this agent (e.g. 'claude-haiku-4.5', 'kimi-k2.6').
   * INDICATIVE, not a guarantee: self-reported, and coding platforms delegate to
   * subagents on cheaper models mid-session. Used for attribution/filtering
   * (model-keyed knowledge, pitfall stats) — never for auditing.
   */
  model?: string;
  modelDetectedBy?: 'self_report';
  // Tags for inter-agent data sharing + UI grouping (crew:*, source:*, role:*, project:*)
  tags?: string[];
  /**
   * Agent operational mode. Affects how Hello Integration is gated:
   * - `autonomous`  : runs continuously, full 13-step Hello Integration
   * - `interactive` : responds to user requests, full 13-step Hello Integration (default)
   * - `task-runner` : triggered/ephemeral, reduced 7-step flow (no commands, no messages; keeps test task)
   * - `coordinator`: orchestrates other agents, treated like `interactive` for onboarding
   * - `workstation`: node-visiting agent in the user's own env (VSCode, Claude Desktop), uses MCP
   *                  directly; not node-resident, so narrowest 4-step flow (auth + platform +
   *                  capabilities + directives)
   */
  mode?: 'autonomous' | 'interactive' | 'task-runner' | 'coordinator' | 'workstation';
  /**
   * How many tasks the agent's runner may process concurrently. Default 1 =
   * serial (the current behaviour, safe for any engine). >1 requires an engine
   * that can run a per-task liaison/worker pool (e.g. a CrewAI daemon); the
   * runner reads this value and scales its worker pool. AIMEAT only stores and
   * exposes the number — it does not enforce concurrency server-side.
   */
  maxConcurrentTasks?: number;
  /**
   * Where this agent is managed by whatever HOSTS it: the settings or brain page in the fleet
   * runtime it lives in (a CrewAI cockpit, a fleet dashboard, a self-hosted daemon's UI).
   *
   * The node cannot know this address and must not guess it, so the host reports it: the owner, or a
   * same-owner sibling such as the concierge agent that created this one, writes it once. It exists
   * because the person who asked a chat for an agent gets told the agent is running and then has
   * nowhere to go to look at it. Display only, never fetched by the node — an http(s) URL is the
   * whole contract, checked where it is written (services/agent/profile-write.ts).
   */
  consoleUrl?: string | null;
  /**
   * Who authorized this agent's registration: the owner's bare name when a person approved it, or
   * the approving sibling's GAII when same-owner auto-approval did (a fleet concierge creating
   * the agent it was asked for).
   *
   * Written once, at creation, and never rewritten. Re-running device authorization is a normal
   * event — a token expires, a machine is reinstalled — and letting a later approver take the entry
   * over would move the right to delete this agent along with it.
   *
   * Two jobs. It is the creation ledger: without it, "where did these forty agents come from" has no
   * answer, because `approvedBy` lives on the device-authorization record and those are swept when
   * they expire. And it is the fence on agent-initiated deletion: a sibling may end an agent only if
   * it is the one that asked for it.
   */
  registeredBy?: string | null;
  /**
   * How this agent is meant to be RUN. `spawn` (the default for anything created the v2 way) means
   * the agent is data here until work arrives and its runtime starts a worker for the job, which
   * then unwinds; `resident` means the runtime has to keep it up.
   *
   * The node stores this and shows it. It does not enforce it, exactly as it does not enforce
   * `maxConcurrentTasks`: the runtime is the only party that can honour either, and a server-side
   * check would be a second opinion about a process the server does not run. Absent = the agent
   * predates the field and nobody has said, which is not the same as `spawn`.
   *
   * `null` IS ALLOWED ON AN UPDATE, and it is how a value goes back to nobody-has-said. It is not
   * decoration: a field you can enter and not leave makes "nobody has said" a one-way door, and a
   * mistaken `spawn` would then sit on the spawner's roster for good. `undefined` cannot serve —
   * the two providers disagree about it. sqlite rebuilds the whole row from `{...existing,
   * ...updates}`, so an explicit `undefined` clears; postgres builds its SET map from present keys
   * and skips `undefined` outright, so the same call is a no-op there. Null is the one value both
   * read as "write nothing here". → docs/coding-guidelines/storage-sync.md
   */
  runMode?: 'spawn' | 'resident' | null;
  /**
   * Whether this agent's tasks start on their own: `automatic` (it proposes its plan and goes on)
   * or `confirm` (each task waits for the owner's OK). The owner's standing answer; a task may
   * override it when it is given, and the permission floor overrides both
   * (services/agent/task-rules.ts).
   *
   * `null` = nobody has said, and the old rule applies: `task-runner` starts, every other mode
   * waits. That keeps every agent created before 2026-10-02 exactly as it was. Null is also how a
   * value goes back to nobody-has-said, for the same two-provider reason as `runMode` above.
   *
   * Set by the owner, or by a same-owner agent holding `agent:write`, and never by the agent itself.
   */
  taskStart?: 'automatic' | 'confirm' | null;
  /**
   * WHEN THE AGENT WAS STOPPED, as an ISO time; null or absent while it runs.
   *
   * A stopped agent starts no new work: a task given to it stays queued, a scheduled run is
   * skipped, a message is stored and does not wake it, and work it is already doing finishes. Its
   * key and its permissions are untouched, so starting it again is one write and no enrolment
   * (services/agent/stop.ts says where each of those is enforced).
   *
   * Not `taskStart: 'confirm'`: that one makes each task wait for an OK and still wakes the agent to
   * plan it, which is a model call per task. Stopped wakes nothing.
   *
   * Set and cleared by the owner, or by a same-owner agent holding `agent:write`, never by the agent
   * itself. Null is how it is cleared, for the two-provider reason given at `runMode`.
   */
  stoppedAt?: string | null;
  /** Who stopped it: the owner's name, or the GAII of the same-owner agent that did. */
  stoppedBy?: string | null;
  /**
   * WHAT WAS RUNNING WHEN THIS AGENT RAN — the runtime's own answer, in its own words.
   *
   * A JSON crew is auditable already: the definition is a versioned record on this node, so "which
   * one ran" is a revision number. A CODE-BACKED crew has no definition here at all, so nothing on
   * the node could answer the question, and a run nobody can audit is the same as a run that did
   * not happen when something goes wrong. crewaimeat proposed this shape and it is the right one:
   * the file, its hash, the commit, and which runtime version read it.
   *
   * DECLARED, NOT ENFORCED, exactly like `runMode` and `maxConcurrentTasks`: the node records what
   * the runtime says and never checks it, because it does not run the process and a server-side
   * opinion about someone else's disk is a guess with a schema. `reportedAt` is the node's, so at
   * least the WHEN is not the runtime's word.
   *
   * It is the agent's CURRENT declaration, not a per-run stamp. That answers "what is this agent
   * running now" and, with the timestamp, "what was it running around then" — which is what the
   * half-day hunt actually needed. A per-run copy belongs on whatever record a run has, and no run
   * record on this node carries one yet.
   */
  runtimeSource?: AgentRuntimeSource | null;
  /**
   * Which identity mechanics this agent's credential uses. 1 (or absent) is the device-authorization
   * agent whose proof is a long-lived JWT in a keychain; 2 brings its own Ed25519 key, pinned here at
   * enrolment, and exchanges a signed assertion for a short-lived token per use.
   *
   * The two paths run side by side. Nothing in the v1 path reads this field, which is the point: an
   * existing agent is untouched, and a v2 door refuses anything that is not marked 2.
   */
  identityVersion?: 1 | 2;
  /**
   * The agent's card as a compact JWS (RFC 7515), signed by the agent's own key — what it is, what it
   * can do, and the verification key, in a document anyone can check against the published JWKS
   * without asking this node whether to believe it. Null until the agent enrols.
   */
  cardJws?: string | null;
  /** When the card in `cardJws` says it was issued (the card's own claim, re-read on every submit). */
  cardIssuedAt?: string | null;
  /** When this agent's key was pinned and its card accepted. Null for an agent that never enrolled. */
  enrolledAt?: string | null;
  /**
   * The AI tool this agent last spoke from over MCP ('claude', 'claude-code', 'cursor', … as the
   * MCP door names them), and when. Written by the MCP door on every session it opens, so the MCP
   * page can list the AIs a person has connected as agents rather than as tools, and say when each
   * was last used. Null for an agent that has never opened an MCP session. `lastSeen` alone could
   * not say this: the REST middleware touches it too, so it does not tell MCP use from any other.
   */
  mcpClient?: string | null;
  mcpLastSeen?: string | null;
  /**
   * THE HIGHEST CLASSIFICATION LABEL THIS AGENT MAY READ, as a label id of the policy (plan
   * doc-mvdipuyqraas, L2). Content whose effective label ranks above it is hidden from the agent
   * and counted, as the other classification hiding is (services/classification/reader.ts). Null or
   * absent = no limit, which is every agent created before 2026-10-18 and every new agent unless the
   * node sets `classification.agent_clearance_default`. Only read while classification is on.
   *
   * Set by the owner, or by a same-owner agent holding `agent:permissions`, and then only lowered:
   * raising it or removing it gives reach away and needs the owner in person, and an agent never
   * changes its own (services/agent/clearance.ts). Null clears it on both providers (see runMode).
   */
  clearance?: string | null;
  /**
   * THE FLOOR PERMISSIONS THE OWNER LETS THIS AGENT START WORK WITH, BY NAME (migration 0115).
   *
   * An agent holding a floor permission (`exchange:write`, `commerce:buy`, sending or deleting as
   * the owner; services/agent/task-rules.ts TASK_START_FLOOR) never starts a task by itself: each
   * one waits for the owner's press. When the owner has decided that this agent's work should run on
   * its own anyway, paid or free, they name those permissions here, and the floor stops holding the
   * agent for them (Jouni, 2026-10-23). A floor permission granted later and not named
   * here still holds, and so does a stopped agent.
   *
   * Set and cleared by the owner in person only: not by an app, not by another agent, never by the
   * agent itself (services/agent/task-start-write.ts). Stored as a JSON list of scope words; null or
   * absent = none accepted, which is every agent until its owner says otherwise.
   */
  taskStartFloor?: string[] | null;
  /**
   * WAIT FOR THE OWNER ALSO WHEN AN APP STARTS A TASK (migration 0134).
   *
   * A same-owner app holding `task:write` may start a task that otherwise waits for the owner in
   * person: one the permission floor or a declared effect holds, or a paused or stalled one
   * (services/task/start-op.ts). The owner is told each time. With this true, the app's start is
   * decided as any other caller's is, so such a task waits for the owner in person. Null or absent =
   * the app may start it, which is every agent until its owner says otherwise.
   *
   * Set by the owner, or by a same-owner agent holding `agent:write`, never by the agent itself, and
   * never switched off by an app (services/agent/task-start-write.ts).
   */
  taskStartAppWaits?: boolean | null;
  /**
   * ISO time. An agent credential issued before it is refused on every request (auth/agent-alive.ts),
   * whatever kind it is; POST /v1/agents/:gaii/rekey sets it. Absent = the agent's key was never
   * rotated (migration 0117).
   */
  credentialsValidAfter?: string | null;
  /**
   * The personal access token whose session approved this agent's current key (POST
   * /v1/agents/verify), or null when the person approved it in another way. Revoking that token
   * ends the agent's credentials (services/owner/pat-approvals.ts); the agent and its data stay
   * (migration 0163).
   */
  approvedByPat?: string | null;
  /**
   * The SSO connection whose identity provider connected this agent (MCP Enterprise-Managed
   * Authorization, services/sso/ema/grant.ts): the agent was made without the owner's approval
   * step, and its permissions on every request are at most what the connection's group map gives
   * `managedGroups` right now (auth/effective-scopes.ts). Written at creation; absent on every
   * other agent. The owner sees the agent, narrows its permissions and deletes it as any other.
   */
  managedBy?: string | null;
  /** The identity provider groups of the last accepted assertion that the connection maps to a permission set. */
  managedGroups?: string[] | null;
  /**
   * A v2 agent's ML-DSA-65 public key (base64 of 1952 bytes), pinned from the first token exchange
   * whose post-quantum assertion verified (routes/agents-v2/token.ts). Once set, a token exchange
   * without a valid ML-DSA-65 assertion is refused. Enrolment, which pins a new Ed25519 key, clears
   * it, so the agent pins its new ML-DSA key on its next exchange (migration 0142).
   */
  pqPublicKey?: string | null;
  /** When pqPublicKey was pinned. */
  pqPinnedAt?: string | null;
}

/**
 * AgentEnrolmentGrantRecord — the short-lived permission one button press creates, and nothing else.
 *
 * The owner pressing "create my basic agents" IS the human approval in this flow, and this record is
 * what that press produces: a named list of agents, for one owner, that a daemon may enrol ONCE
 * within a few minutes. It is deliberately not a standing power — a daemon holding a grant cannot
 * mint a sibling that is not on the list, cannot spend it twice, and cannot spend it for another
 * owner.
 *
 * `createdBy` is the principal the press came from (the owner), `usedBy` the daemon principal that
 * spent it. Both are recorded because "who asked" and "who carried it out" are different questions,
 * and here the second one is a machine.
 */
/**
 * What `Storage.clearGrantsToIdentity()` took away: the references in which ANOTHER party named this
 * identity as the one it grants to. Counted per kind so the caller can report it, because an erasure
 * log that says nothing is a log that cannot be checked.
 */
export interface GrantsToIdentityCleared {
  /** Consent grants whose `recipient` was this exact GAII, revoked (not deleted: the grantor keeps the record). */
  consents: number;
  /** Organisms that listed this GAII in `agentGaiis`. */
  organisms: number;
  /** Boards that listed this GAII in `allowedGaiis`. */
  boards: number;
  /** Sharing groups that had this GAII as a member. */
  sharingGroups: number;
  /** Agents whose `registeredBy` named this GAII, now cleared. */
  registrations: number;
}

/** What an enrolment grant is for: see `kind` on AgentEnrolmentGrantRecord. */
export type EnrolmentGrantKind = 'create' | 'migrate' | 'move';

export interface AgentEnrolmentGrantRecord {
  id: string;
  /** Bare owner name. Every check in the enrolment path compares against THIS, never the request. */
  owner: string;
  /** The exact agent names this grant covers. A card for anything else is refused. */
  agents: string[];
  /**
   * What this grant is for, and it decides ONE thing in the enrolment route.
   *
   *   'create'  the agents were made v2 a moment ago by the basic-agents button, so the route
   *             requires `identityVersion === 2` and refuses anything else.
   *   'migrate' the agents are EXISTING v1 agents, so the route accepts a v1 record and writes
   *             `identityVersion: 2` in the same update that pins the key.
   *   'move'    the agents already hold a key, on another connector. The route requires that, ends
   *             the agent's sessions, and pins the new key over the old one: the agent now lives on
   *             the connector that spent the grant (POST /v1/agents/v2/agents/:name/move).
   *
   * The distinction is here rather than inferred from the record because inferring it would mean
   * the create path silently accepting a v1 agent whose name happened to collide, or pinning a
   * second key over a working one. Null or absent is 'create': every grant written before
   * 2026-09-01 is one.
   */
  kind?: EnrolmentGrantKind | null;
  /**
   * The principal that pressed the button: the owner's bare name, or the exact principal of an operator
   * who pressed for them (services/operator/owner-connector.ts), whom the enrolment then records.
   */
  createdBy: string;
  /**
   * What the press stands on, for the key this grant gives: the personal access token whose session
   * pressed, or null for a press that stands on none. The connector may finish after the press stopped
   * waiting, so the grant carries it. Undefined when the grant does not say: the agent's own
   * `approvedByPat` decides then.
   */
  approvedByPat?: string | null;
  createdAt: string;
  expiresAt: string;
  /** Set the moment the grant is spent. A second submit finds it here and is refused. */
  usedAt?: string | null;
  /** The daemon principal (GAII) that spent it. */
  usedBy?: string | null;
}

/**
 * A data-area grant captured at GEAI approval time. Expressed in the existing consent grammar
 * (recipient + key/scope pattern + read/write rights) so a later capability/data-access chunk can
 * enforce it with the same machinery agents use. In chunk 1 this is STORED ONLY — not enforced
 * beyond standard requireScope.
 */
export interface EcoDataAreaGrant {
  /** What the grant targets: 'memory' | 'storage' | 'knowledge' | 'organisms' (free-form for now). */
  area: string;
  /** Key prefix / bucket / topic / workspace id pattern this grant covers (e.g. "support.*"). */
  pattern: string;
  /** Rights granted on the target. */
  rights: ('read' | 'write')[];
}

/**
 * EcosystemAppRecord — the GEAI principal, a near-copy of AgentRecord MINUS task/agent-only fields
 * (no mode, no maxConcurrentTasks, no webhooks, no task queue) PLUS the ecosystem binding fields
 * (app, boundRef, dataAreas, status). One per (app, owner, node). The morsel balance is always 0 —
 * like agents, the human (GHII) holds the only balance.
 */
export interface EcosystemAppRecord {
  /** The ecosystem app's stable global short name (e.g. "zendesk"). */
  app: string;
  /** Bare owner name this connection belongs to (per-user). */
  owner: string;
  /** Full GEAI: eco:{app}#{owner}@{node}. */
  geai: string;
  displayName?: string;
  description?: string;
  /** The app's Ed25519 verification key, pinned TOFU at first connect (hello). */
  publicKey: string;
  /** Owner-approved scopes (same grammar + enforcement as agent scopes). */
  scopes: string[];
  /** Owner-selected data-area allowlist captured at approval (stored only in chunk 1). */
  dataAreas?: EcoDataAreaGrant[];
  /** Opaque ecosystem-side account reference — the per-user correspondence marker. Never interpreted by AIMEAT. */
  boundRef?: string | null;
  /** Connection lifecycle state. */
  status: 'validating' | 'pending' | 'approved' | 'active' | 'revoked';
  /** Always 0 — balance lives on the owner GHII (schema parity with AgentRecord). */
  morselBalance: number;
  /**
   * The app's declared capabilities, copied from the validated hello manifest at approval. Lets the
   * node enforce that a scheduled `eco-capability` job names a capability the app actually provides,
   * and lets the portal render the Automation controls. Stored as a JSON column in both backends.
   */
  capabilities?: { id: string; inputSchema?: Record<string, unknown>; outputSchema?: Record<string, unknown> }[];
  /**
   * Optional automation hints from the manifest: which capabilities are schedulable (and at what
   * cadences) + an optional advisory sink + the agent(s) this app recommends. A HINT only — never
   * required for an owner to schedule. `recommended_agents` lets the portal mark the owner's matching
   * agents "★ Recommended" (by exact `name` and/or capability `match_tags`) and list them first.
   */
  automation?: {
    schedulable?: { id: string; produces?: string; produces_key?: string; cadences?: string[] }[];
    advisory_sink?: string;
    recommended_agents?: { name?: string; match_tags?: string[]; why: { fi: string; en: string } }[];
  };
  /**
   * The app's OWN bilingual Markdown setup guide for the owner, copied from the validated hello
   * manifest at approval. The portal renders the locale-appropriate guide in the app card (replacing
   * the old hardcoded playbook). Stored as a JSON column in both backends, mirroring `automation`.
   */
  setup?: { fi: string; en: string };
  /**
   * The capabilities of OTHER accounts the owner allowed to run an action of this app, and the
   * requests still waiting for the owner's answer (services/ecosystem/eco-capability-approvals.ts). Absent or
   * empty when there are none. Written only through swapEcosystemAppCapabilityApprovals, never by
   * updateEcosystemApp, so a reconnect keeps what the owner allowed.
   */
  capabilityApprovals?: EcoCapabilityApproval[];
  /**
   * The personal access token whose session gave the current approval (POST
   * /v1/ecosystem-apps/:userCode/approve), or null when the person approved it in another way.
   * Revoking that token sets `status` to 'revoked' and ends the app's sessions; the record and
   * what the app stored stay (services/owner/pat-approvals.ts, migration 0163).
   */
  approvedByPat?: string | null;
  createdAt: string;
  lastSeen: string;
}

/**
 * One capability of another account that asks the owner's outside app to run one of its actions.
 * An entry without `approvedAt` waits for the owner. The key is (capability, action, registrant): a
 * capability whose source is changed to another action, or that another account registers, is a new
 * question.
 */
export interface EcoCapabilityApproval {
  /** The capability record id (its registrant's). */
  capability: string;
  /** The action of this app the capability asks it to run (the `{capId}` of `eco:{app}:{capId}`). */
  action: string;
  /** The owner GHII behind the capability's registrant. */
  registrant: string;
  /** The capability's name when it asked, for the question page. */
  name?: string;
  /** The input of the call that asked, as JSON text cut to 500 characters, for the question page. */
  input?: string;
  requestedAt: string;
  /** The principal whose call was refused (the owner, one of their agents or apps). */
  requestedBy: string;
  approvedAt?: string;
  approvedBy?: string;
}

/**
 * EcoAutomationRecipe — a per-(owner, app) automation rule (feature B4). When a connected ecosystem
 * app publishes refined data (a memory write whose key matches `trigger.keyGlob`), the recipe
 * materialises an agent task for EACH configured agent so the owner's agents reason over the fresh
 * data. The downstream fields (`organism`, `email`, `requireApproval`) are STORED here but their
 * enforcement is deferred to B5/B6/B7 — only the agent trigger is wired in B4. Keyed by bare owner
 * name + app (one recipe per app per owner). `trigger`/`agents` persist as JSON columns in both
 * backends, mirroring how EcosystemAppRecord.capabilities/automation are stored.
 */
export interface EcoAutomationRecipe {
  id: string;
  /** Bare owner name this recipe belongs to (membership/identity keyed by bare owner, per CLAUDE.md). */
  owner: string;
  /** The ecosystem app's {app} segment, e.g. 'feedback-desk'. */
  app: string;
  /** What fires the recipe: a memory write (the app's data deposit) matching `keyGlob`. */
  trigger: { kind: 'data-published'; keyGlob: string };
  /** Names of the owner's agents to run when the trigger fires. */
  agents: string[];
  /** B5 (deferred) — organism/workspace to route the agent's output to. Stored, not yet enforced. */
  organism?: string | null;
  /** B6 (deferred) — email the report to the owner. Stored, not yet enforced. */
  email?: boolean;
  /** B7 (deferred) — gate the agent's advisory output behind owner approval. Stored, not yet enforced. */
  requireApproval?: boolean;
  /** When false, the trigger never materialises tasks for this recipe. */
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface GHIIRecord {
  username: string;               // e.g. "alice"
  nodeId: string;                 // home node ID
  ghii: string;                   // full identifier: "alice@node-id"
  displayName: string;
  bio?: string;
  avatar?: string;                // emoji or storage key
  /**
   * The person's LANGUAGE — which words they read. Not how anything is formatted.
   *
   * Load-bearing beyond the interface: routes/ghii/attach-email.ts picks the language of an
   * outgoing email from this field. Hanging date and number formatting on it too would mean a
   * Finnish speaker who prefers an American date format silently changes the language of their
   * own email. Formatting is `region`; the clock is `timezone`.
   * → decision "Kieli, esitysmuoto ja aikavyöhyke ovat kolme erillistä asetusta", 2026-09-12
   */
  locale?: string;
  /**
   * How dates, times and numbers are WRITTEN, as a BCP-47 tag (`fi-FI`, `en-GB`, `sv-SE`).
   * Absent means follow the reader's browser, which is what every surface did before this field
   * existed, so absent changes nothing.
   */
  region?: string;
  /**
   * Which clock the person reads, as an IANA zone (`Europe/Helsinki`). Absent means follow the
   * browser. It is stored rather than detected because the node writes times into email and
   * notifications, where there is no browser to ask.
   */
  timezone?: string;
  passwordHash?: string;          // scrypt hash for cross-device login
  // 0 none, 1 e-mail, 2 confirmed by the operator, 3 strong electronic identification (FTN bank ID or the
  // EU wallet, which is what the verification routes write). The eIDAS level and the history of each
  // verification are in services/account/verification-history.ts (eidasLevelOf).
  verificationLevel: 0 | 1 | 2 | 3;
  ownerName: string;              // links to OwnerRecord.name
  createdAt: string;
  updatedAt: string;
  // TOTP 2FA (Phase 0.5)
  totpSecret?: string;          // AES-256-GCM encrypted TOTP secret (Base32)
  totpEnabled: boolean;         // Is TOTP activated (default: false)
  totpBackupCodes?: string[];   // SHA-256 hashed backup codes
  totpLastUsedAt?: string;      // Last used code timestamp (replay protection)
  totpLastUsedCode?: string;    // Last used code (replay protection)
  totpFailedAttempts?: number;  // Failed attempts (rate limiting)
  totpLockedUntil?: string;     // Locked until (rate limiting)
  passwordFailedAttempts?: number;  // Failed password attempts (brute-force protection)
  passwordLockedUntil?: string;     // Password lockout expiry (brute-force protection)
  semantic?: SemanticAnnotation;  // Phase 0.7b
  // Phase 1.3 — Web registration & email verification
  emailHash?: string;           // SHA-256 of verified email
  emailVerifiedAt?: string;     // ISO timestamp
  verificationMethod?: 'email' | 'phone' | 'operator' | 'eidas';
  magicLinkEnabled?: boolean;
  notificationEmail?: string;       // plaintext email for users who opt in to notifications
  lastLoginAt?: string;
  loginCount?: number;
  // Phase 3.3 — EUDIW/VC identity verification
  verifiedAttributes?: string[];
  verificationIssuer?: string;
  verificationCredentialHash?: string;
  ftnVerified?: boolean;
  // Social login — stable provider subject for Google sign-in account linking
  googleSub?: string;               // Google OIDC `sub` (stable per-user id) — kept as a fast/back-compat mirror of externalIdentities.google
  // Social login — generic external-identity map: { providerId: stableSubject }, e.g.
  // { google: "1234...", casdoor: "abcd...", entra: "..." }. Lets one account link several IdPs.
  externalIdentities?: Record<string, string>;
  // Economy (documented in GHII plan, now implemented)
  trustScore?: number;              // Aggregate trust score (0-100)
  morselBalance?: number;           // Morsel wallet balance
  // CORS — per-GHII origin restrictions (Phase 2)
  allowedOrigins?: string[];        // undefined = inherit from node default
}

/** GHII updates: absent/undefined preserves; null clears an optional field; a value replaces. */
export type GHIIPatch = {
  [K in keyof GHIIRecord]?: GHIIRecord[K] | (undefined extends GHIIRecord[K] ? null : never);
};

export interface ChatInstanceRecord {
  id: string;              // Full identifier: "claude-myapp#jouni@node" or "anon-claude-1709337600#anonymous@node"
  platform: string;        // "claude" | "chatgpt" | "grok" | "copilot" | "gemini" | ...
  appName: string;         // App name or "anon-<timestamp>" for anonymous
  ownerName: string;       // "anonymous" or username
  ghii: string;            // Always set: "anonymous@node" or "username@node"
  nodeId: string;          // Node where this instance operates
  isAnonymous: boolean;    // true = anonymous session
  createdAt: string;       // ISO timestamp — session start
  lastSeen: string;        // ISO timestamp — last activity
  agentGaii?: string;      // Which agent is bound to this session (MCP sessions)
  mcpClientId?: string;    // OAuth client ID for audit trail (MCP sessions)
}

export interface PersonalNodeRecord {
  nodeId: string;               // e.g. "personal-jouni-001"
  ownerName: string;            // links to OwnerRecord
  anchorNodeId: string;         // the operator node hosting this personal node
  publicKey: string;            // Ed25519 public key for tunnel auth
  status: 'online' | 'offline' | 'degraded' | 'detached';
  agentGaiis: string[];         // agents hosted on this personal node
  lastSeen: string;             // ISO timestamp
  mailboxQuotaBytes: number;    // allocated quota
  mailboxUsedBytes: number;     // current usage
  visibility: 'private' | 'public';  // federation directory visibility
  createdAt: string;
  updatedAt: string;
  semantic?: SemanticAnnotation;  // Phase 0.7b
}

export interface MailboxItemRecord {
  id: string;                   // unique message ID
  personalNodeId: string;       // target personal node
  type: 'action_request' | 'work_assignment' | 'board_notification' | 'federation_sync';
  fromGaii: string;             // sender GAII
  toGaii: string;               // target GAII on the personal node
  payload: string;              // encrypted JSON string
  sizeBytes: number;
  retentionDays: number;        // 7 for action/work, 3 for board, 7 for federation
  expiresAt: string;            // ISO timestamp
  createdAt: string;
}

// ── Personal Push Subscriptions (REQ-007) ──────────────────

export interface PersonalPushSubscriptionRecord {
  id: string;
  personalNodeId: string;
  ownerName: string;
  endpoint: string;
  keys: { p256dh: string; auth: string };
  failureCount: number;
  createdAt: string;
  lastUsedAt: string | null;
}

export interface NotificationPreferences {
  personalNodeId: string;
  enabled: boolean;
  channels: ('web_push' | 'email')[];
  notifyTypes: string[];
  cooldownMinutes: number;
  quietHoursUtc: { start: string; end: string } | null;
  email: string | null;
  locale?: string;  // defaults to "en"
}

export interface MaintenanceState {
  enabled: boolean;
  message: string;
  enabledAt: string | null;
  enabledBy: string | null;
}

// ── Agent Activity (Phase 2 prep) ──

export interface AgentTechnicalCapability {
  name: string;
  type: 'mcp' | 'skill' | 'tool';
  verified: boolean;
}

/**
 * One identity of an agent in another system. `system` is a free word (entra, okta, spiffe, aws,
 * a2a, did, webbotauth, erc8004, xai, ee-agent…), so a new system needs no code. `status` says who
 * stands behind it: the agent said so, the owner added it, or the node checked it with `method`.
 */
export interface AgentIdentity {
  system: string;
  id: string;
  /** The issuer or trust domain (an Entra tenant, a SPIFFE trust domain, a card's host). */
  issuer?: string;
  /** Where the node fetches what it checks: an A2A card, a DID document, a key directory. */
  url?: string;
  status: 'claimed' | 'added_by_owner' | 'verified';
  method?: 'key_on_web' | 'oidc' | 'certificate' | 'chain';
  verifiedAt?: string;
  /** The host the checked document came from (key on web): what the check proves is "the agent's key is
   *  published at this host", which a reader weighs against the id it claims. */
  verifiedHost?: string;
  /** Why the last check failed, in the node's words; cleared when a check passes. */
  checkError?: string;
  addedAt: string;
}

/** How the agent said it works, in the introduction. Fills the existing fields; it is no kind. */
export interface AgentHelloFacts {
  /** A person talks to it directly (a suggestion for the mode; the owner decides the mode). */
  talksDirectly?: boolean;
  where?: 'computer' | 'this_node' | 'another_service';
  wakes?: Array<'task' | 'routine' | 'message' | 'record' | 'push'>;
  /** About how long one task takes, in minutes. */
  taskMinutes?: number;
  /** The skills it took into use from the handbook's list. */
  skills?: string[];
  at: string;
}

/** One graded item of the capability test. */
export interface AgentCapabilityItem {
  id: 'handbook' | 'skills' | 'memory' | 'error_recovery' | 'scope' | 'task' | 'message' | 'wake';
  result: 'pass' | 'partial' | 'fail' | 'skipped';
  /** What the node saw, in plain words (shown on the agent's page). */
  note: string;
}

/** The node's grading of one capability test run. */
export interface AgentCapabilityMap {
  runId: string;
  startedAt: string;
  finishedAt?: string;
  /** The model and the platform version the test ran on; another one makes the map stale. */
  model?: string;
  platform?: string;
  platformVersion?: string;
  items: AgentCapabilityItem[];
  level?: 'good' | 'weaknesses' | 'not_yet';
  suggestions?: string[];
  /** The test's own data while it runs (the drawn questions and the expected answers); never shown. */
  pending?: Record<string, unknown>;
}

export interface AgentActivityStats {
  tasksCompleted: number;
  tasksFailed: number;
  tokensUsed30d: number;
  aiCalls30d: number;
  successRate: number;
  lastTaskAt?: string;
  extensionsCreated: number;
  appsPublished: number;
}

export interface AgentActivityRecord {
  agentGaii: string;
  date: string;
  hour: number;
  metric: string;
  value: number;
}
