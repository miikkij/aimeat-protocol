/**
 * @file src/storage/types/agents-messaging.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Capability, agent-task, directive, sharing, usage-ledger, and messaging record types. Extracted from src/storage/interface.ts to satisfy max-file-lines.
 * @version-history
 *   2026-12-25 — AgentOnboardingPatch: null clears an optional onboarding field (security review portion 58).
 *   v1.8.1 — 2026-12-24 — AgentUsageDailyRecord.reported: a read marks the row of reported node-key calls.
 *   v1.8.0 — 2026-12-08 — AgentTaskRecord.telemetry.costUsd: what the agent reported the work cost on completion
 *     (the same JSON column, no migration; workflow pipelines plan, landing L4b).
 *   v1.7.0 — 2026-12-08 — AgentTaskRecord.telemetry.model and .provider: what the agent reported on completion
 *     (the existing telemetry JSON column, so no migration; workflow pipelines plan, landing L2).
 *   v1.6.0 — 2026-10-04 — Task status and event type 'declined' (an agent's refusal with its reason),
 *     and TERMINAL_TASK_STATUSES / isTerminalTaskStatus, the one list of end statuses.
 *   v1.5.0 — 2026-10-02 — AgentTaskRecord.startPolicy and AgentTaskTodo.effects: how a task was meant
 *     to start, and what a step declares it will do that the owner must see first.
 *   v1.4.0 — 2026-09-30 — AgentTaskEventRecord type 'scope_denied': the node refused the task's agent
 *     a call for a missing permission, noted on the task where the person who ordered it looks.
 *   v1.3.0 — 2026-08-23 — Direct-message types moved to ./direct-messages.ts (max-file-lines) and
 *     re-exported from here, so nothing that imported them has to change. Pure extraction, the same
 *     shape the Capability Layer was split out in; ConversationRecord.remote was what pushed the
 *     file over the limit.
 *   2026-08-22 — DirectMessageRecord.ownerReadAt: has the MAILBOX'S OWNER looked at this row.
 *     Unread was `direction = 'inbound'`, a stand-in for "somebody other than me wrote it" that
 *     stopped being true when a group thread put an agent's sent copy in its owner's mailbox. `readAt` on that row is the RECIPIENT's read receipt, so the badge was cleared by somebody else's reading and could not be cleared by the owner's without faking one.
 *   2026-08-15 — AgentTaskRecord.createdBy: who ORDERED the task, beside agentGaii who receives it.
 *   v1.2.0 — 2026-08-01 — The Capability Layer moved to ./capabilities.ts (max-file-lines) and is
 *     re-exported from here, so nothing that imported it has to change. Pure extraction — a
 *     capability is not a message, and it was the block least tied to this file's name.
 *   v1.0.0 — 2026-07-13 — Extracted from src/storage/interface.ts (max-file-lines)
 */
// ── Capability Layer — extracted to ./capabilities.ts, re-exported here ──
export * from './capabilities.js';

// ── Agent Tasks (Phase 1) ──

export interface AgentTaskScope {
  name: string;
  value: string;
  type: 'text' | 'url' | 'memory_key' | 'number' | 'cron';
  description?: string;
}

export interface AgentTaskTodo {
  id: string;
  order: number;
  title: string;
  description: string;
  environment: 'aimeat' | 'agent';
  environmentReason?: string;
  verification: string;
  estimateMinutes?: number;
  // 'outdated' (since 1.14.5): the todo was part of a previous propose_todos
  // proposal that the owner rejected via /request-changes. The todo is kept
  // for history (so the agent and owner can see what was proposed before)
  // but is not part of the current active plan.
  status: 'pending' | 'active' | 'done' | 'failed' | 'skipped' | 'outdated';
  completedAt?: string;
  /**
   * What this step will do that the owner must see first: spend money, send as the owner, delete.
   * Declared by whoever proposed the plan. A live todo carrying one holds the task for the owner's
   * OK whatever the start setting says (services/agent/task-rules.ts). Rides in the todos JSON.
   */
  effects?: Array<'spend' | 'send_as_owner' | 'delete'>;
}

/**
 * Context dimension a task rating is scored against. Fixed-but-extensible enum
 * (vs free-text) so ratings stay comparable across agents — no ad-hoc
 * fragmentation. Maps onto the crew "dimension" concept. The factual family
 * (factual/research/code/summarization) must be source-grounded — see
 * RATING_CONTEXTS_REQUIRING_GROUNDING and the rate endpoint.
 */
export type RatingContext =
  | 'factual' | 'creative' | 'code' | 'planning'
  | 'summarization' | 'research' | 'communication' | 'other';

/** Contexts whose ratings must be checked against sources/inputs, not output-alone. */
export const RATING_CONTEXTS_REQUIRING_GROUNDING: ReadonlySet<RatingContext> =
  new Set<RatingContext>(['factual', 'research', 'code', 'summarization']);

/**
 * Who produced a rating. Used to weight human judgement higher and to mark
 * ungrounded agent ratings as uncertain in the rollup. A source-grounded-agent
 * checked the deliverable against its inputs/spec (e.g. crew verify=factcheck).
 */
export type RaterType = 'human-owner' | 'agent' | 'source-grounded-agent';

/**
 * Peer/owner review attached to a completed task. Tamper integrity comes from
 * the recompute endpoint (anyone can recompute rollups from the tasks), not from
 * where this is stored.
 */
export interface AgentTaskRating {
  stars: number;            // 1–5
  context: RatingContext;
  comment?: string;
  ratedBy: string;          // GHII (owner) or GAII (agent) of the rater
  raterType: RaterType;
  sourceGrounded: boolean;  // was the rating checked against inputs/sources?
  unsupported?: number;     // optional: # unsupported claims (from factcheck)
  evaluatedModel?: string;  // model that PRODUCED the deliverable (baseline stamp)
  // Optional free-form evaluation context for later slicing (e.g. temperature,
  // top_p, max_tokens, tokensIn/Out, cost). Stored as-is, not aggregated yet —
  // the schema stays fixed while this side-channel grows. Capped on write.
  metadata?: Record<string, unknown>;
  ratedAt: string;
}

/**
 * One file attached to a task. `ref` is the canonical "<ownerGaii>/<key>" reference (see
 * services/file-refs/file-refs.ts) — the same form ctx.files.read and the DM attachment view use.
 */
export interface AgentTaskFileRef {
  ref: string;
  mime: string;
  size: number;
  name?: string;
}

/**
 * The task statuses that count as an OPEN commission: the work is queued, being planned, running, or
 * paused. Used by the one-live-commission guard (the partial unique index on agent_tasks.dedupeKey
 * covers exactly these, and findLiveTaskByDedupeKey filters by them). 'stalled' is deliberately NOT
 * here — an agent that went quiet must not block the owner from ordering the job again.
 */
export const LIVE_TASK_STATUSES = ['draft', 'queued', 'revision_requested', 'active', 'paused'] as const;

/**
 * The statuses a task ends in: `done`, `failed`, and `declined` (the agent refused the request with
 * its reason, which is a correct answer and not an error). One list, because a task that ended must
 * stop blocking the next scheduled run, advance its workflow step and archive by age, and every one
 * of those places kept its own copy of "done or failed" until `declined` arrived (2026-10-04).
 */
export const TERMINAL_TASK_STATUSES: readonly string[] = ['done', 'failed', 'declined'];

/** True when a task has ended (TERMINAL_TASK_STATUSES). */
export function isTerminalTaskStatus(status: string): boolean {
  return TERMINAL_TASK_STATUSES.includes(status);
}

export interface AgentTaskRecord {
  id: string;
  agentGaii: string;
  ownerGaii: string;
  /**
   * Who ordered this task: an agent's GAII, or the owner's identity when a person created it.
   *
   * The node knew this at write time and threw it away. That mattered the moment one agent started
   * commissioning another: a chat that ordered a build from a fleet concierge could not read back
   * the task it had just created — `aimeat_task_get` compares the caller against `agentGaii`, which
   * is the RECEIVER — so the only record of what happened was invisible to the party waiting on it.
   * A published guide's "watch the task until it completes" step was unexecutable by anyone, and a
   * build that silently produced nothing could not be diagnosed at all.
   *
   * Null on every task created before this field existed, which is why the read rule below treats
   * absence as "not mine" rather than as a match.
   */
  createdBy?: string | null;
  title: string;
  description: string;
  scope: AgentTaskScope[];
  rules: string[];
  verification: {
    userExpects: string;
    technicalChecks: string[];
  };
  resources?: {
    knowledgePackages?: string[];
    memoryKeys?: string[];
    memoryPrefixes?: string[];
    /**
     * FILES the agent needs in order to do the task — an invoice PDF, a form, a dataset. Each entry is
     * a reference to a stored file, never its bytes; the agent turns one into a presigned URL through
     * aimeat_storage_download / GET /v1/pub. mime + size are filled SERVER-SIDE from the stored file at
     * create time (a client-supplied size or type is not trusted), and the read is authorized as the
     * READING agent every time — assigning a task grants no bytes by itself. Rides in the existing
     * `resources` JSON column, so both storage backends carry it without a migration.
     */
    files?: AgentTaskFileRef[];
  };
  todos: AgentTaskTodo[];
  // 'revision_requested' (since 1.14.5): the owner saw the agent's proposed
  // todos and asked for a different plan via POST /tasks/:id/request-changes.
  // The agent should read the latest 'revision_requested' event for the
  // owner's message, then call aimeat_task_propose_todos again. Old todos are
  // kept marked 'outdated' for context.
  // 'declined' (2026-10-04): the agent refused the request and said why (POST …/decline,
  // aimeat_task_decline). The reason is the 'declined' event's message. Not a failure: it moves no
  // failure counter and is shown as a refusal, not an error.
  status: 'draft' | 'queued' | 'revision_requested' | 'active' | 'paused' | 'stalled' | 'done' | 'failed' | 'declined';
  /**
   * Commission fingerprint — the server-side half of the "one click, one run" guard. Set by
   * POST /v1/agents/:name/tasks from the caller's `idempotency_key` or, failing that, derived from
   * agent + title + description. A partial UNIQUE index over (agentGaii, dedupeKey) covering only
   * LIVE statuses makes a second identical commission impossible while the first is still open —
   * the browser guard cannot see across a reload or a second tab, this can. Once the task reaches
   * done/failed/stalled it drops out of the index and the same job is commissionable again.
   */
  dedupeKey?: string;
  /**
   * How THIS task starts, when its creator said so: `automatic` (the agent proposes and goes on)
   * or `confirm` (it waits for the owner's OK). Absent when they did not, and then the agent's
   * `taskStart` decides, read when the decision is made: a task given before the owner switched
   * the agent follows the new answer when its plan arrives (a queued onboarding task once waited
   * 43 minutes for a click because the switch came after it). The permission floor is never
   * folded in here; it is read live (services/agent/task-rules.ts).
   */
  startPolicy?: 'automatic' | 'confirm' | null;
  parentTaskId?: string;
  workTrackingCode?: string;
  telemetry?: {
    aiCalls?: number;
    tokensIn?: number;
    tokensOut?: number;
    durationSeconds?: number;
    /** The model, and its provider, the agent said it ran the task on when it completed it: as reported, not verified. */
    model?: string;
    provider?: string;
    /** What the agent said the task's work cost, in US dollars, when it completed it: as reported, not measured by the node. */
    costUsd?: number;
  };
  lastEventAt?: string;
  createdAt: string;
  updatedAt: string;
  completedAt?: string;
  // Memory key under the agent's namespace where the task's deliverable was
  // published (set by the agent on /complete). The owner UI links to it; if the
  // entry no longer exists, the UI shows that it's gone.
  deliverableKey?: string;
  // Peer/owner review of this task's deliverable (set via POST /tasks/:id/rate).
  // Feeds the per-context quality rollup computed by GET /agents/:name/statistics.
  rating?: AgentTaskRating;
  // Triage bucket for the Tasks tab (set via PATCH /tasks/:id/triage):
  //   'kept'     -> owner promoted it to the Keep tab; never auto-archived
  //   'archived' -> owner archived it (or it auto-fell when older than the window)
  //   undefined  -> default: shown in Recent, auto-archives by age if enabled
  triage?: 'kept' | 'archived';
  // Provenance + routing when this task was materialised by an ecosystem-app
  // automation recipe (features B5/B6). Tells the agent WHERE to write its report
  // (organism) and carries the downstream toggles the completion hook reads
  // (email the owner, gate behind approval). Absent for normal/scheduled tasks.
  automation?: {
    recipeId: string;
    app: string;
    organism?: string | null;
    email?: boolean;
    requireApproval?: boolean;
  };
}

export interface AgentTaskEventRecord {
  id: string;
  taskId: string;
  // 'revision_requested' (since 1.14.5): logged when the owner sends a
  // change-request message about a proposed todo list. The `message` field
  // is the owner's free-text request; the `details` field stores the count
  // of todos that were transitioned to 'outdated' by the request.
  // 'rating' (Quality tab): logged when a task's deliverable is reviewed via
  // POST /tasks/:id/rate. `details` carries { stars, context, raterType,
  // sourceGrounded }.
  // 'scope_denied' (2026-09-30): written by the NODE only, when it refused the task's agent a call
  // for a missing permission (services/agent-record/refusals.ts). `details` carries { needed, any_of, call }.
  // The event route does not accept it from an agent, so an agent cannot forge or fake one away.
  type: 'started' | 'progress' | 'todo_completed' | 'todo_failed' |
        'memory_write' | 'extension_install' | 'app_publish' |
        'verification' | 'completed' | 'failed' | 'message' |
        'revision_requested' | 'rating' | 'scope_denied' | 'declined';
  message: string;
  details?: Record<string, unknown>;
  timestamp: string;
}

// ── Agent Directives (Phase 1) ──

export interface DirectiveRule {
  id: string;
  description: string;
  details?: string;
}

export interface DirectiveMemoryArea {
  keyPrefix: string;
  description: string;
  schema?: Record<string, unknown>;
  csmId?: string;
}

export interface DirectiveResource {
  type: 'knowledge_package' | 'memory_key';
  reference: string;
  description: string;
}

export interface BudgetLimits {
  maxTokensPerTask?: number;
  maxTokensPerDay?: number;
  maxTasksPerDay?: number;
  alertThreshold?: number;
}

export interface AgentDirectivesRecord {
  agentGaii: string;
  purpose: string;
  rules: DirectiveRule[];
  memoryAreas: DirectiveMemoryArea[];
  resources: DirectiveResource[];
  budgetLimits?: BudgetLimits;
  updatedAt: string;
}

export interface OwnerAgentDefaults {
  ownerGaii: string;
  rules: DirectiveRule[];
  defaultTokenBudget?: number;
  defaultMemoryAreas?: DirectiveMemoryArea[];
  updatedAt: string;
}

// ── Sharing Groups (Phase 1) ──

export interface SharingGroupMember {
  identifier: string;
  identifierType: 'gaii' | 'ghii';
  permissions: {
    read: boolean;
    write: boolean;
  };
  addedAt: string;
  addedBy: string;
}

export interface SharingGroupRecord {
  id: string;
  name: string;
  description?: string;
  ownerGaii: string;
  members: SharingGroupMember[];
  defaultPermissions: {
    read: boolean;
    write: boolean;
  };
  createdAt: string;
  updatedAt: string;
}

/**
 * One share: this owner lets this group read this key space.
 *
 * A share is its own fact, not a field on the record it covers, and that is the whole design. As a
 * field it could only ever name ONE group, it had to be repeated on every write, and it could not
 * describe a space that does not exist yet — which is exactly what a subscription is, since
 * tomorrow's record is written tomorrow and the reader must not need a second act to see it.
 *
 * The record it covers stays `private`. Visibility is the floor; a share is a named exception on
 * top of it, so sharing something never changes what it is.
 */
export interface GroupShareRecord {
  id: string;
  /** The group whose members may read. */
  groupId: string;
  /** Whose key space this is. Always a GHII — the owner, never the agent that made the share. */
  ownerGaii: string;
  /** An exact key, or a prefix glob like `deliveries.abc.*`. Matched with the shared key matcher. */
  keyPattern: string;
  /** Free text the owner sees in their own list. Not shown to the reader, not a GDPR purpose. */
  note?: string;
  /** ISO timestamp after which the share stops granting. Null = until revoked. */
  expiresAt?: string | null;
  createdAt: string;
  /** The exact principal that made it: the owner's GHII, or the agent/app GAII acting for them. */
  createdBy: string;
}

// ── Agent LLM Usage Ledger (LEDGER / TARGET-016) ──

/**
 * One append-only usage event per agent LLM call. This is the ledger's source of
 * truth — daily aggregates (AgentUsageDailyRecord) are derived from these and can be
 * rebuilt. Retained for billing audit (TARGET-019), so writes are reliable, not
 * best-effort like the telemetry-buffer counters.
 *
 * Cost is `null` (not 0) when no price was available — a missing price stays visible
 * and is never guessed (see llm-pricing.ts). Context fields (organism/workspace/
 * capability) are in the schema from v1 but only filled once TARGET-018 wires context
 * through the run — nullable to avoid a later migration.
 */
export interface AgentUsageEvent {
  id: string;
  /** ISO timestamp the call was recorded. */
  ts: string;
  /** Who consumed — full GAII (or GHII for owner-direct calls). */
  agentGaii: string;
  /** Whose account pays (budget/billing key) — filled from v1 (TARGET-017/019). */
  ownerGhii: string;
  /** Run/task id, ties the call back to a deliverable (born_from chain). */
  runId?: string;
  model: string;
  /** anthropic | openai | openrouter | local | ... */
  provider: string;
  promptTokens: number;
  completionTokens: number;
  /** Locked at record time; null = unpriced (never coerced to 0). */
  costUsd: number | null;
  /** Which price version produced costUsd (e.g. `provider:openrouter`, `poi003@2026-07-10`, `local`). */
  priceRef: string | null;
  /** Ingest source: crewaimeat | ai-complete | ... */
  source: string;
  /** self-host (owner's own key, not billed) vs hosted (node key, billed) — TARGET-019. */
  apiKeyScope: 'own' | 'node';
  /** Context — filled from TARGET-018. */
  organismId?: string;
  workspaceId?: string;
  capabilityId?: string;
  /**
   * The AI provenance record this spend PRODUCED (TARGET-058), when there is one. Optional, so no
   * existing ingest path changes. It makes "what did this money buy?" answerable in one join, and
   * it is the only link between the two ledgers — cost stays out of the provenance record (that is
   * this table's job) and prompt text stays out of it too (that is this table's job as well).
   */
  provenanceId?: string;
  /** For capability calls (TARGET-018 double-entry): the GHII that INVOKED the capability
   *  (the consumer). The producer is agentGaii/ownerGhii above. Lets the producer see who
   *  called each capability and what the real compute cost, alongside the morsel escrow. */
  consumerGhii?: string;
  /**
   * Which app spent this, as `owner/filename`. Empty for an agent's own call. Added 2026-08-14 so
   * /v1/ai/complete could write HERE instead of into a parallel per-day memory record that carried
   * no model and no provider — which is why "which model does this app actually call" had no data
   * behind it rather than merely no UI. Design: docs/internal/telemetria/02-design.md
   */
  appId?: string;
  /** Which door the spend came through: 'app', 'mcp', 'schedule', ''. Matches UsageCall.surface. */
  surface?: string;
  /**
   * Where the call was processed, as the node knew it when it made the call (services/privacy-proof/
   * call-region.ts): 'eu', 'us' or 'any' for an OpenRouter address, 'local' for a provider on this
   * machine, '' when the provider's address says no region or the node did not make the call.
   */
  region?: string;
  /**
   * The highest classification rank of the stored content the node gave to the model for this call
   * (services/classification/ai-use-rank.ts), or null when the node gave none: text typed into the
   * call itself has no label.
   */
  labelRank?: number | null;
}

/** One group of model calls in a span: who served them, where, and how many (privacy proof). */
export interface UsageRegionRow {
  provider: string;
  model: string;
  /** AgentUsageEvent.region. */
  region: string;
  /** True for calls an agent reported about its own model: the node did not make them. */
  reported: boolean;
  calls: number;
  /** Calls whose labelRank is at or above the filter's confidentialRank. */
  confidentialCalls: number;
  /** How many owners the calls belong to (the node-wide read only; 1 for an owner's own). */
  owners: number;
  /** The time of the group's first call in the span. */
  firstTs: string;
}

/** Filter of the region summary. Without ownerGhii it covers every owner: OPERATOR-ONLY. */
export interface UsageRegionFilter {
  ownerGhii?: string;
  /** ISO timestamps, from inclusive, to exclusive. */
  from: string;
  to: string;
  confidentialRank: number;
}

/**
 * Daily rollup of usage, upsert-incremented per (date × agent × owner × keyscope ×
 * model × provider × organism × workspace). Context dims are `''` (not null) when
 * unattributed so the composite key stays NULL-free for ON CONFLICT upsert.
 */
export interface AgentUsageDailyRecord {
  /** UTC date YYYY-MM-DD. */
  date: string;
  agentGaii: string;
  ownerGhii: string;
  apiKeyScope: string;
  model: string;
  provider: string;
  /** '' = unattributed (filled from TARGET-018). */
  organismId: string;
  workspaceId: string;
  promptTokens: number;
  completionTokens: number;
  /** Sum of priced calls only. */
  costUsd: number;
  calls: number;
  /** Calls whose costUsd was null (unpriced) — keeps "missing price" visible. */
  unpricedCalls: number;
  /** On a read of the account's own rows: `node` is what a report said, not a call the node made (reported-node-scope.ts). */
  reported?: true;
}

/** Filter for reading daily usage aggregates. Always owner-scoped. */
export interface UsageDailyFilter {
  ownerGhii: string;
  agentGaii?: string;
  organismId?: string;
  workspaceId?: string;
  /** Inclusive YYYY-MM-DD bounds. */
  from?: string;
  to?: string;
}

/** Filter for reading raw usage events (per-run drill-down). Always owner-scoped. */
export interface UsageEventFilter {
  ownerGhii: string;
  agentGaii?: string;
  runId?: string;
  /** Only events carrying a capabilityId (TARGET-018 capability view). */
  hasCapability?: boolean;
  capabilityId?: string;
  /** Inclusive ISO bounds. */
  from?: string;
  to?: string;
  limit?: number;
}

/** One run or one capability of an owner's usage events, summed by the database over every event of it. */
export interface UsageEventGroup {
  /** The run id or the capability id; null for the calls with no run id. */
  key: string | null;
  calls: number;
  promptTokens: number;
  completionTokens: number;
  costUsd: number;
  unpricedCalls: number;
  models: string[];
  /** The agents that made the calls. */
  producers: string[];
  /** The people the calls were made for, where a call names one. */
  consumers: string[];
  firstTs: string;
  lastTs: string;
}

/**
 * Filter for the OPERATOR cross-owner daily aggregate — deliberately NOT owner-scoped.
 * The route (`GET /v1/admin/ledger`) MUST gate this on the operator role; nothing here restricts
 * the caller, so it must never be reachable by a non-operator.
 */
export interface AdminUsageDailyFilter {
  /** Inclusive YYYY-MM-DD bounds. */
  from?: string;
  to?: string;
}

// ── Agent Messages (Phase 3) ──

export interface AgentMessageRecord {
  id: string;
  agentGaii: string;
  threadId: string;
  direction: 'inbound' | 'outbound';
  senderGaii: string;
  content: string;
  status: 'pending' | 'processing' | 'delivered' | 'error';
  linkedTaskId?: string;
  metadata?: {
    tokensUsed?: number;
    processingMs?: number;
    proposedTask?: {
      title: string;
      description: string;
    };
    // Single-select option-prompt attached to an outbound (agent->owner)
    // message. The UI renders `options` as chips + an implicit "Other".
    prompt?: {
      promptId: string;
      question: string;
      options: string[];
      allowOther: boolean;
    };
    // Owner's reply to a prompt, on an inbound (owner->agent) message.
    // `promptId` correlates back to the prompt above.
    promptAnswer?: {
      promptId: string;
      choice: string;
      isOther: boolean;
      /** The app that sent the answer in the owner's name; absent when the owner answered in person. */
      viaApp?: string;
    };
  };
  /**
   * TARGET-058: the provenance record describing this message's `content`.
   *
   * The outbound direction is the one that matters: an agent writes prose straight into the owner's
   * chat, and the owner reads it as a message from their agent. Without this the reader has no way
   * to tell an agent's own words from a model completion the agent forwarded. `metadata` is machine
   * plumbing and is deliberately outside the hash. Absent means UNSTATED, never "a human wrote it".
   */
  aiProvenanceId?: string;
  createdAt: string;
  processedAt?: string;
}

// ── Direct Messages — extracted to ./direct-messages.ts, re-exported here ──
export * from './direct-messages.js';

// ── Telemetry + Webhook Delivery Log (Phase A) ──

export interface TelemetryEvent {
  id: string;
  agentGaii: string;
  type: 'llm_call' | 'tool_call' | 'agent_report';
  data: Record<string, unknown>;
  sessionId?: string;
  taskId?: string;
  createdAt: string;
}

export interface WebhookDeliveryLog {
  id: string;
  agentGaii: string;
  event: string;
  payload: Record<string, unknown>;
  status: 'success' | 'failed';
  httpStatus?: number;
  errorMessage?: string;
  attemptCount: number;
  latencyMs: number;
  createdAt: string;
}

// ── Agent Onboarding (Phase B Hello Integration) ──

export interface AgentOnboardingStep {
  id: string;
  order: number;
  title: string;
  description: string;
  status: 'pending' | 'passed' | 'failed' | 'skipped';
  required: boolean;
  validatedAt?: string;
  validationMethod: 'automatic' | 'api_call' | 'owner_confirm';
  details?: Record<string, unknown>;
  failureReason?: string;
}

export interface AgentOnboardingRecord {
  agentGaii: string;
  status: 'pending' | 'in_progress' | 'completed' | 'failed';
  startedAt: string;
  completedAt?: string;
  steps: AgentOnboardingStep[];
  readinessScore?: number;
  readinessLevel?: 'basic' | 'standard' | 'full' | 'expert';
  detectedPlatform?: string;
  installedRuntime?: string;
  onboardingBaseline?: number;
  operationalHealth?: number;
  healthComponents?: {
    deliveryHealth: number;
    telemetryContinuity: number;
    taskCompletion: number;
  };
  healthRecalculatedAt?: string;
  readinessOverride?: {
    level: 'basic' | 'standard' | 'full' | 'expert';
    setBy: string;
    setAt: string;
    expiresAt: string;
    reason?: string;
  };
}

/** Onboarding updates: absent/undefined preserves; null clears an optional field; a value replaces. */
export type AgentOnboardingPatch = {
  [K in keyof AgentOnboardingRecord]?: AgentOnboardingRecord[K] | (undefined extends AgentOnboardingRecord[K] ? null : never);
};

