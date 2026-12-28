/**
 * @file ai/completion.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Reusable server-side AI completion for a single owner, using the
 *   owner's encrypted OpenRouter (or compatible) key + budget settings stored in
 *   memory. Extracted from routes/ai.ts so both the HTTP route (/v1/ai/complete)
 *   and the scheduler's `ai`-kind jobs share ONE code path: key decrypt, model
 *   selection, daily-budget + per-app-quota enforcement, provider call, and
 *   per-day usage accounting (ai-usage.<gaii>.<day>). The scheduler's daily_limit
 *   constraint reads the same usage record via getTodayUsage().
 * @structure
 *   - completeForOwner(storage, config, gaii, opts) — runs one completion
 *   - getTodayUsage(storage, gaii) — read today's spend record (constraints/UI)
 *   - getUsageHistory(storage, gaii, days) — per-day series + 24h/7d/30d rollups (charts)
 *   - getDailyBudgetUsd(prefs) / todayKey() — small shared helpers
 *   - assertProviderAllowed / assertAppAllowed / assertWithinBudget / recordAiUsage
 *     — the shared gate every owner-billed provider call runs through (see ai-transcription.ts)
 *   - AiCompletionError — typed error carrying { code, status } for the route
 * @usage
 *   import { completeForOwner, AiCompletionError } from './completion.js';
 *   const r = await completeForOwner(storage, config, gaii, { prompt });
 * @version-history
 *   2026-12-28 — `models`: the models the content read for the call may go to, given by the caller that read it
 *     (ai-record/models-of-call.ts); every plan of the call is held to them (security review portion 89).
 *   2026-12-25 — The chat agent's name comes from agent-record/chat-agent-name.ts, which ends an import cycle.
 *   2026-12-23 — A plan carries `estimateOn`: the estimate of each provider that may answer, not only of
 *     the first one (security review portion 38, round 1).
 *   2026-12-22 — A plan carries `spendMark` (ai/spend-mark.ts; security review portion 31, round 12).
 *   2026-12-22 — `besideRunning`: the node's own work that cannot wait is held against what is really
 *     spent and the other calls of its kind, not against every call in flight, and waits for those others a
 *     short time (ai/budget-hold.ts inBesideTurn; security review portion 31, rounds 5 to 7). `feeUsd`: a fee the caller knows is part of what the call holds.
 *   2026-12-22 — Security review portion 31: the plan carries what the call holds against the daily
 *     budget, the app's cap and the agent's cap, priced for a call that names no answer length too
 *     (F-f82774d1d0, F-16d70d9927); the holds and the failed attempts are ai/call-run.ts, shared by
 *     every operation; the settlement moved to ai/settlement.ts; systemPrompt is checked like the
 *     prompt (F-89a2dea6d4); token counts a provider leaves out are counted from the text; a chat call
 *     that names no agent is the chat agent's; a restricted app that calls for itself is held to its
 *     own prefer.*, local.* and roles; decryptOwnerKey is gone, nothing called it.
 *   2026-12-22 — The plan reads today's usage record with parseUsageRecord, which leaves out what is
 *     no number and no app row (security review portion 31).
 *   2026-12-16 — prepareAiCall reads the agent's cap counting its calls in flight (agentCapStanding) and
 *     puts the standing on the plan; completeForOwner holds the call against the cap while it runs
 *     (node-key-hold.ts holdCallSpend), so calls side by side no longer all pass (security review
 *     portion 19, F-a30c7e0db6).
 *   2026-12-08 — An app in operator custody makes no AI call: 423 APP_IN_CUSTODY (services/app-record/custody-gate.ts).
 *   2026-11-21 — The result carries the provider package's `warnings` from the gateway (docs/pitfalls.md §98).
 *   2026-11-19 — CompleteForOwnerOptions.requires.local passes on to prepareAiCall (customer due diligence data, AIMEAT_KYC_AI=local).
 *   v3.19.0 -- 2026-11-07 -- An agent's own text model (the chat's model) comes first; under the operator's lock (ai.models_locked) the owner's model choices, roles and a named model are set aside (Jouni, 2026-11-07).
 *   v3.18.0 -- 2026-11-02 -- An ecosystem app's call: the record names the app as who asked (aiAskerOf), and its modelRole is not an app role it never declared (secaudit2026nov02d round 13).
 *   v3.17.0 -- 2026-11-01 -- `requires.tools` reaches the route plan, so a region whose endpoint has no tool calling is passed over (ai.region_mode).
 *   v3.16.0 -- 2026-10-31 -- settleAiCall passes media.genRules to the record; a call with none states none, so a node-observed record never reads as an arrival.
 *   v3.15.1 -- 2026-10-27 -- prepareAiCall tells the owner once when a bare allowlist entry lets another author's app in (ai/app-name-notice.ts; secaudit2026oct26).
 *   v3.15.0 -- 2026-10-27 -- completeForOwner records and debits the text attempts that answered nothing, and prices a node-key
 *     call by its pictures and files too (estimate.inputTokens); AiCallOutcome and AiCallSettlement moved to ai/internal/call-outcome.ts (secaudit2026oct26).
 *   v3.14.0 -- 2026-10-25 -- completeForOwner holds a node-key call's estimate until it is settled, and its answer is at most ai.node_key_max_output_tokens long (ai/node-key-hold.ts; secaudit2026oct22).
 *   v3.13.1 -- 2026-10-25 -- An app grant's call is checked against the owner's allowlist and per-app cap,
 *     and recorded, under the app the grant names (opts.verifiedApp), not the body's app_id (secaudit2026oct22).
 *   v3.13.0 -- 2026-10-08 -- settleAiCall takes `media` (kind, IANA type, method, surface), so a
 *     speech, image or transcription record says what it is; text is stated for a text output.
 *   v3.12.0 -- 2026-10-08 -- A provider failure goes through providerFailureOf (./errors.ts): a
 *     permanent 4xx is 422 PROVIDER_REJECTED with the provider's reason, not 502 (aiprov plan, A1).
 *   v3.11.0 -- 2026-10-07 -- A provider's key refusal is 424 INVALID_API_KEY, not 401 (./errors.ts
 *     PROVIDER_KEY_REFUSED_STATUS, re-exported here).
 *   v3.10.0 — 2026-10-05 — prepareAiCall takes `estimate`, and a text call passes its prompt's size and
 *     its maxTokens, so the price ceiling per call measures this call (secaudit 2026-10, AI-4).
 *   v3.9.1 — 2026-10-05 — The planner's node-key answer is nodeKeyStanding (ai-allowance.ts), with the
 *     operator's mode once an allowance is spent (secaudit 2026-10, AI-1).
 *   v3.9.0 — 2026-10-02 — prepareAiCall's refusal carries `fix` for the person, `agentFix` and
 *     `settingsUrl` (ai/ai-fix-words.ts); `lang` in the options names the request's language.
 *   v3.8.0 — 2026-09-28 — Capabilities for apps and agents (System 2 plan, V5): prepareAiCall knows
 *     the operations speak and embed (roles tts and embed), reads the app's prefer.* and local.* from
 *     its meta (policy-store appAiMetaOf), and completeForOwner takes `files` for the files capability.
 *     The cost estimate and the pre-call guards moved to ai/call-guards.ts as a pure move
 *     (max-file-lines), re-exported here under the same names.
 *   v3.7.0 — 2026-09-28 — Providers and routing (System 2 plan, V3). prepareAiCall reads the owner's
 *     provider records (the legacy setting migrated on the first read, services/ai/provider-store.ts),
 *     their routing and the policy, and plans an ordered candidate list with a reason for every
 *     provider left out (services/ai/internal/route-plan.ts); the plan's own fields are the first candidate's.
 *     The key is per candidate: an agent's own key for that provider, the owner's key for it, and the
 *     node's key only on the node's own OpenRouter provider. completeForOwner tries the candidates
 *     by the owner's rules (services/ai/internal/route-run.ts), records the attempts that failed before a
 *     fallback as usage rows of their own, and returns the `route`. The refusals for the situations
 *     that existed before keep their code and wording. nodeKeyPaysFor() moved into the node's
 *     provider record (image and transcription enabled only with a node default model, J4);
 *     the host allowlist is checked per candidate.
 *   v3.7.0 — 2026-10-02 — `noCreditModel` on the plan: a text call that named no model is retried once
 *     on the free router when the owner's or the agent's key answers 402 (route-run.ts). Ruled by
 *     Jouni on 2026-10-02: an own key uses the node's default model, and a free model only when
 *     the key has no money left. The default itself comes from ai-model-defaults.ts, which no longer
 *     reads the free router a key-only save wrote. AiCallPlan, planFor and targetOf moved to
 *     ai/internal/call-plan.ts, verbatim, and are re-exported here (max-file-lines).
 *   v3.6.0 — 2026-09-28 — The owner's model policy (System 2 plan, V2; services/ai/policy-gate.ts): the
 *     model is chosen under it BEFORE the key, a named model the rules leave out is refused 403
 *     AI_MODEL_NOT_ALLOWED, lists with nothing in common 403 AI_MODEL_POLICY_EMPTY, a model the
 *     owner's role names but the rules leave out is replaced by the first allowed one
 *     (`policyChoseModel`), and a spent allowance falls back to the free model only when the policy
 *     allows it. With no policy anywhere every choice is as before. AiCompletionError moved to
 *     services/ai-record/errors.ts (re-exported here) and carries `details`.
 *   v3.5.0 — 2026-09-28 — One gate for every operation (System 2 plan, V1). prepareAiCall takes an
 *     `op` (text, image, transcribe), resolves the model for it, and returns the target the gateway
 *     calls (services/ai/gateway.ts, on the AI SDK); completeForOwner calls the gateway instead of the
 *     transport's complete(), which is gone. For images and transcription the model is chosen first
 *     and refused by name when unset, as those paths always did, and the node's key pays only when
 *     the operator named a node default model for the operation (Jouni, 2026-09-28); otherwise the
 *     agent's or the owner's own key is needed, as before. AiCallOutcome carries the operation, the
 *     units (audio seconds) and where its cost came from (`costSource`).
 *   v3.4.0 — 2026-09-20 — A key per agent: `agent` on the options; that agent's own OpenRouter key
 *     pays before the owner's and the node's, and its daily cap is checked beside the app's
 *     (services/agent-ai-keys.ts). The usage-accounting group moved to ai-usage-record.ts, unchanged
 *     and re-exported from here (max-file-lines).
 *   v3.3.0 — 2026-09-19 — One name per app in the budget (services/ai-app-id.ts): the day's spend is
 *     recorded under the canonical name, and the allowlist and the per-app cap match any of an app's
 *     names, so `app`, `app.html` and `owner/app.html` are one app with one cap.
 *   v3.2.1 — 2026-09-16 — prepareAiCall passes the call's baseUrl to resolveAiKey, which refuses
 *     the node's shared key for any address but OpenRouter's own.
 *   v3.2.0 — 2026-09-13 — The result carries finishReason and truncated (finish_reason === 'length').
 *     The provider's reason was in hand and dropped, so a cut answer reached an app looking finished.
 *   v3.1.0 — 2026-08-31 — `signal` on the options, threaded to complete(), which composes it with
 *     its own timeout. It is what lets a background AI job be cancelled while it is running instead
 *     of waiting out the transport timeout. Nothing about the settlement changes: a cancel that
 *     lands after the provider answered leaves the usage row where it is, because a cancelled call
 *     is not a free call.
 *   v3.0.0 — 2026-08-16 — The decision and the bookkeeping are their own functions, prepareAiCall
 *     and settleAiCall, and completeForOwner runs both. Nothing changed about what either does; the
 *     chat proxy needs the same key choice, the same budget gate, the same free-model fallback and
 *     the same usage record, and the alternative was a second implementation of all four on the
 *     door that spends the most money.
 *   v1.x — 2026-08-16 — Which key pays is decided in services/ai-allowance.ts: the person's own,
 *     then the node's if they have allowance left. `apiKeyScope` stops being hardcoded to 'own' —
 *     it was hardcoded because before the node had a key of its own there was only one possible
 *     answer. A node-key caller whose allowance is spent gets a free model and is TOLD so
 *     (degradedToFreeModel), rather than a dead end; an explicit model override is left alone,
 *     because a caller that named a model is not asking the node to choose.
 *   v1.x — 2026-08-16 — Model selection asks the node as well as the owner, per role, through
 *     services/ai-model-defaults.ts. A node that pays for its own inference can now name a model
 *     for a person who has chosen none. Inert until an operator sets one: with the environment
 *     untouched every branch resolves exactly as it did before.
 *   v1.8.0 — 2026-08-01 — Speech-to-text groundwork: the preflight (provider allowlist, app
 *     allowlist, key decrypt, budget) and the usage write are now exported helpers, so
 *     ai-transcription.ts runs the IDENTICAL gate instead of a second copy that could drift — this
 *     is the path that decides where a decrypted key goes. UsageRecord gains optional
 *     `audio_seconds` (missing = 0 on every old record), so STT shares one budget and one chart
 *     with text. completeForOwner behaviour is unchanged.
 *   v1.0.0 — 2026-06-03 — Extracted from routes/ai.ts for reuse by the scheduler
 *   v1.1.0 — 2026-06-24 — Optional `images` (data:/https URLs) threaded to the
 *     provider for vision-capable completions (used by the Secretary doc/image
 *     intake). Text-only callers are unaffected.
 *   v1.2.0 — 2026-06-24 — When a request carries images, prefer the owner's
 *     configured `visionModel` (e.g. qwen-2.5-VL) over the (possibly text-only)
 *     default, so image intake works without an explicit model override.
 *   v1.3.0 — 2026-07-01 — Vendor-neutral default: replace the hardcoded anthropic/claude-sonnet-4
 *     fallback with OpenRouter's free-models router 'openrouter/free' (no specific vendor hardcoded).
 *   v1.4.0 — 2026-07-05 — Per-app quota default is now the owner's daily budget, not a separate
 *     hidden $0.10 cap. "AI apps daily budget" IS what an app may spend; a per-app override in
 *     app_quotas throttles a single app below it when wanted. Removed DEFAULT_APP_DAILY_USD.
 *   v1.5.0 — 2026-07-05 — Add getUsageHistory(): reads back the retained per-day usage records
 *     (never surfaced before) as a series + 24h/7d/30d rollups for the AI-spend charts.
 *   v1.7.0 — 2026-08-01 — Mint an AI provenance record for every completion (TARGET-058). This is
 *     THE mint point for observed generation: the node saw the model produce these exact bytes, so it
 *     stamps observed:true with the model, provider, principal, node id, timestamp and content hash.
 *     The result gains an OPTIONAL `provenance` — every existing caller keeps working unchanged.
 *   v1.6.0 — 2026-07-10 — Enforce config.aiProviderAllowlist: on a public node, a decrypted AI key
 *     may only be sent to an allowlisted provider host, so a poisoned owner/app baseUrl can't
 *     exfiltrate it. Empty allowlist = any host (unchanged default).
 *   v1.8.0 — 2026-09-09 — `reasoning` and `retries` reach the provider from the call or from the
 *     owner's settings; an empty answer surfaces as EMPTY_COMPLETION after the transport's retries.
 *     `uncapped` lets a long-generation caller (the workflow ai step) refuse the owner's max_tokens
 *     preference, which had applied to it although the step's contract says no cap. getUsageHistory
 *     moved to ai-usage-history.ts as a pure move (max-file-lines).
 *   v1.9.0 — 2026-09-28 — AI roles (services/ai/roles.ts): a call may run as a role (`role`, or a
 *     crew's modelRole while its built-in role has a provider), which orders the candidates and may
 *     tighten `local` and the price ceiling; an app's role runs only once the owner bound it. The
 *     fine-tuning is per candidate: the call's, the app's for its role, the provider's default, and the
 *     legacy page's setting only on the migrated provider and the node's own.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { CompletionReasoning } from './openrouter.js';
import {
  estimateCostUsd, assertProviderAllowed, assertAppAllowed, assertWithinBudget,
} from './call-guards.js';
import { appAiMetaOf } from './policy-store.js';
import { text as gatewayText, type TextFile, type TextResult } from './gateway.js';
import type { AiCapability, AiOp } from '../ai-record/types.js';
import type { ModelsOfCall } from '../ai-record/models-of-call.js';
import { loadPolicyDecision, freeModelAllowed } from './policy-gate.js';
import { modelsLocked } from './node-model-rules.js';
import { refOf, type CallerClass } from './policy.js';
import { AiCompletionError, PROVIDER_KEY_REFUSED_STATUS, providerFailureOf } from '../ai-record/errors.js';
import { appInCustody, APP_IN_CUSTODY, APP_IN_CUSTODY_MESSAGE } from '../app-record/custody-gate.js';
import { providersForOwner } from './provider-store.js';
import { readRouting, rulesFor } from './routing.js';
import { readRoles, rolesWithLegacy, resolveRole, noteRoleUsed, noteRoleRequest, bindingKey, type ResolvedRole } from './roles.js';
import { NODE_OPENROUTER_ID, type ProviderParams } from './providers.js';
import { planRoute, refusalFor, type AiCandidate } from './internal/route-plan.js';
import type { AiRoute } from './internal/route-run.js';
import { runHeldCall, type HeldCall } from './call-run.js';
import { callCost, filledTokens } from '../ai-catalog/price.js';
import type { AiProvenanceRecordRow } from '../../storage/interface.js';
import { resolveModelFor, type ModelRole } from './model-defaults.js';
import { nodeKeyStanding } from './allowance.js';
import { outputCapOf } from './node-key-hold.js';
import { watchAccount } from './account-watch.js';
import { budgetStandingOf, inBesideTurn, type BesideWork } from './budget-hold.js';
import { markSpend } from './spend-mark.js';
import { estimatedCallPrice, type CallEstimate } from './internal/call-estimate.js';
import { freeModelOf } from './openrouter-region.js';
import { emptyAttemptsCostUsd, withEmptyAttemptsCost } from './internal/failed-attempts.js';
import { textCallInputTokens } from './call-size.js';
import { noticeBareNameMatch } from './app-name-notice.js';
import { todayKey, getTodayUsage, recordAiUsage, parseUsageRecord, type UsageRecord } from './usage-record.js';
import { agentCapStanding } from './agent-keys.js';
import { CHAT_AGENT_NAME } from '../agent-record/chat-agent-name.js';
import { withPersonFix, type RequestLanguage } from './ai-fix-words.js';
import { DEFAULT_DAILY_BUDGET_USD, getDailyBudgetUsd } from './daily-budget.js';
export { todayKey, getTodayUsage, recordAiUsage, type UsageRecord, DEFAULT_DAILY_BUDGET_USD, getDailyBudgetUsd };

// DEFAULT_DAILY_BUDGET_USD and getDailyBudgetUsd live in ai-daily-budget.ts (a leaf, so the ledger's
// budget alert can read the number without importing this file) and are re-exported above. The cost
// estimate and the guards before a call live in ai/call-guards.ts, re-exported the same way.
export { estimateCostUsd, assertProviderAllowed, assertAppAllowed, assertWithinBudget };

// The typed error lives in services/ai-record/errors.ts (a leaf the policy code can throw too) and is
// re-exported here, so every existing importer keeps its path. So is the status a provider's key
// refusal answers with, which every AI path throws.
export { AiCompletionError, PROVIDER_KEY_REFUSED_STATUS };

export interface CompleteForOwnerOptions {
  prompt: string;
  systemPrompt?: string;
  model?: string;
  modelRole?: 'reasoning' | 'execution';
  /** The AI role the call runs as (PrepareAiCallOptions.role). */
  role?: string;
  temperature?: number;
  topP?: number;
  maxTokens?: number;
  /** Optional app/source attribution — enables allowlist + per-app quota. */
  appId?: string;
  /** The owner's agent that is asking, by bare name (see PrepareAiCallOptions.agent). */
  agent?: string;
  /** Whose call this is and the app the node identified, for the model policy (PrepareAiCallOptions). */
  caller: CallerClass;
  verifiedApp?: string;
  /** A provider the call names (an id of the caller's, or a type), and the call's word on fallback. */
  provider?: string;
  fallback?: boolean;
  /** The capability, when the prompt alone does not say it (a provider test of `files`). */
  capability?: AiCapability;
  /** The request's word on the person's language (PrepareAiCallOptions.lang). */
  lang?: RequestLanguage;
  /** Optional image attachments (data: or https URLs) for vision-capable models. */
  images?: string[];
  /** Only a provider on this machine (PrepareAiCallOptions.requires.local): customer due diligence data under AIMEAT_KYC_AI=local. */
  requires?: { local?: boolean };
  /** Files (a PDF among them) for a model that reads them itself: the capability becomes `files`. */
  files?: TextFile[];
  /**
   * Passed to the provider as given (OpenRouter's unified `reasoning` parameter). When unset, the
   * owner's settings decide, and when those say nothing, nothing is sent.
   */
  reasoning?: CompletionReasoning;
  /** How many times an empty answer is asked again before it is an error. Falls back to the owner's setting, then 2. */
  retries?: number;
  /**
   * The caller is a long generation and the owner's `max_tokens` preference must NOT apply. The
   * workflow ai step passes this: its contract is no cap, and the preference had been reaching it
   * through here regardless. An explicit `maxTokens` on the call still wins.
   */
  uncapped?: boolean;
  /**
   * An outside reason to stop waiting — a cancelled AI job. Composed with the call's own timeout in
   * the gateway (services/ai/gateway.ts), never replacing it.
   *
   * A cancel that lands AFTER the provider has answered does not undo the bookkeeping: the
   * settlement below has already run, and a cancelled call is not a free call. The usage row must
   * not silently disappear or the spend charts lie.
   */
  signal?: AbortSignal;
  /**
   * For the node's own work that cannot wait for the owner's ordinary calls: made under a lock, in a loop
   * over the owners, or while a person waits. It is held against what is really spent today and the other
   * calls of this kind, waits for those others a short time, and then goes ahead or is refused, as the value
   * says (ai/budget-hold.ts inBesideTurn). Set by code, never from a request.
   */
  besideRunning?: true | BesideWork;
  /** PrepareAiCallOptions.feeUsd. */
  feeUsd?: number;
  /** PrepareAiCallOptions.models. */
  models?: ModelsOfCall;
}

export interface CompleteForOwnerResult {
  content: string;
  model: string;
  /**
   * Why the provider stopped ('stop', 'length', 'content_filter', …), or null when it did not say.
   * `truncated` is finish_reason === 'length': the answer was cut at a token limit, which an app
   * cannot otherwise tell from a finished answer.
   */
  finishReason: string | null;
  truncated: boolean;
  usage: {
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
    costUsd: number;
    costExact: boolean;
  };
  budget: {
    dailyBudgetUsd: number;
    spentTodayUsd: number;
    remainingUsd: number;
  };
  /**
   * The provenance record minted for THIS completion (TARGET-058). Optional so no existing caller
   * breaks, and absent when AIMEAT_AI_PROVENANCE is off or minting failed — a failure to record
   * must never fail a completion the owner has already paid for.
   *
   * `id` resolves at GET /v1/provenance/:id and `record.attestation.contentHash` is the SHA-256 of
   * `content`, which is what the public hash lookup is keyed on.
   */
  provenance?: AiProvenanceRecordRow;
  /**
   * What the provider package changed or left out of the call, one sentence each (gateway.ts
   * warningLines): a setting the model does not take, an output cap it filled in. Absent when it
   * said nothing. The answer came back either way, so a caller that reads only `content` cannot tell.
   */
  warnings?: string[];
  /**
   * Which pocket paid, and — on the node's key — what is left. A caller showing a person their spend
   * has to be able to tell "you spent your own money" from "you used the node's allowance", and the
   * two are different sentences.
   */
  keySource: 'agent' | 'own' | 'node';
  allowanceRemainingUsd?: number;
  /**
   * True when the allowance was spent and the answer came from a free model instead of a refusal.
   * Surfaced rather than hidden: a weaker answer the person was told about is an honest trade, and
   * an unannounced one is not.
   */
  degradedToFreeModel?: boolean;
  /**
   * True when the owner's model policy chose the model: the one that would have answered is not
   * allowed, or nobody chose one. Surfaced like degradedToFreeModel, so an app can say so.
   */
  policyChoseModel?: boolean;
  /** Who chose the provider, who answered, and every attempt (services/ai/internal/route-run.ts). */
  route: AiRoute;
}

/**
 * Run one AI completion on behalf of an owner. Loads the owner's key + budget
 * settings, enforces the daily budget (and per-app quota/allowlist if appId is
 * given), calls the provider, and records usage. Throws AiCompletionError on any
 * gated/failure condition.
 */
// The plan and its two readers: a pure extraction to ai/internal/call-plan.ts (max-file-lines, 2026-10-02),
// re-exported here so every importer of this file is untouched.
export { planFor, targetOf, type AiCallPlan } from './internal/call-plan.js';
import { planFor, type AiCallPlan } from './internal/call-plan.js';

/** The operations whose model is a role of its own, and never the text model. */
const OP_ROLE: Partial<Record<AiOp, ModelRole>> = { image: 'image', transcribe: 'stt', speak: 'tts', embed: 'embed' };

/** The capability an operation asks for when the call does not say. */
const OP_CAPABILITY: Partial<Record<AiOp, AiCapability>> = { image: 'image', transcribe: 'transcription', speak: 'speech', embed: 'embed' };

export interface PrepareAiCallOptions {
  /** What the call does. Default `text`. */
  op?: AiOp;
  /** An explicit model. A caller that named one is not asking the node to choose. */
  model?: string;
  modelRole?: 'reasoning' | 'execution';
  appId?: string;
  /** Image inputs need a vision-capable model, whatever the owner's text default is. */
  hasImages?: boolean;
  /** The bare name of the owner's agent that is asking: its own key pays first, and its daily cap
   *  applies. The door derives it from the principal (aiPayerOf), never from the body, and passes
   *  the agent's OWNER as `gaii`: the payer is the human. */
  agent?: string;
  /** What the call asks for, when the operation alone does not say (a spoken reply is `speech`). */
  capability?: AiCapability;
  /**
   * Whose call this is, for the owner's policy switches, the per-app and per-agent model lists, the
   * agent's daily cap and the app-role binding. Required: a call that left it out was planned as
   * the owner in person, and five entry points did (secaudit 2026-10, AI-3). A call the node makes
   * for the owner with nobody asking (a classifier, a pulse) says 'owner' on purpose.
   */
  caller: CallerClass;
  /** The app the node identified from an app grant (`owner/file.html`), never a body field. */
  verifiedApp?: string;
  /** A provider the call names: one of the caller's provider ids, or a type. No fallback then. */
  provider?: string;
  /** The call's own word on moving to the next provider; the owner's rules decide when it says nothing. */
  fallback?: boolean;
  /** Only a provider on this machine. */
  /** `tools`: the call sends tools (ai/internal/route-plan.ts RoutePlanInput.requires). */
  requires?: { local?: boolean; tools?: boolean };
  /**
   * The AI role the call runs as (services/ai/roles.ts): one of the owner's role ids, or for an app a
   * role it declares, which runs only once the owner bound it. A named model or provider wins over it.
   */
  role?: string;
  /** The request's word on the person's language, for the sentence a refusal carries. */
  lang?: RequestLanguage;
  /** The call's size, for the owner's price ceiling per call: without it the ceiling assumes 1,024
   *  tokens each way, so a long prompt passed a ceiling it was far over (secaudit 2026-10, AI-4).
   *  `inputTokens`, everything the call sends (ai/call-size.ts), prices a call on the node's key; a
   *  recording's seconds and a text's characters price the audio operations (ai/internal/call-estimate.ts). */
  estimate?: CallEstimate;
  /** How completeForOwner plans a call of CompleteForOwnerOptions.besideRunning: `true` beside the others of its kind, `ahead` over them. */
  besideRunning?: true | 'ahead';
  /** What the call costs beyond its tokens, when the caller knows it (a web search fee): held with their price. */
  feeUsd?: number;
  /** The models the stored content of this call may go to, from the read of it (call-models.ts modelsOfAiCall).
   *  Set by code, never from a request. Absent, the content of the call has no rule about the model. */
  models?: ModelsOfCall;
}

/**
 * Decide who pays, what answers, and whether this call may happen at all.
 *
 * Throws before anything is spent: a provider the node does not allow, an app the owner has not
 * allowed, a missing key, a daily budget already used up. Refusing before the write is the order,
 * not just the presence of the checks. A refusal carries the person's sentence, the AI's fix and
 * the settings link (ai/ai-fix-words.ts), so every caller of this gate gives the person the same.
 */
export async function prepareAiCall(
  storage: Storage, config: AimeatConfig, gaii: string, opts: PrepareAiCallOptions,
): Promise<AiCallPlan> {
  // The type requires it; this holds a JavaScript caller and a cast to the same rule.
  if (!opts || typeof opts.caller !== 'string') {
    throw new AiCompletionError('INTERNAL', 500, 'An AI call must say who is asking (caller); none was given.');
  }
  // Only a text call that named no model has another answer when the operator's key has no room: the free
  // model. Under the operator's lock a model the call names is set aside, so there it named none.
  const mayReplan = (opts.op ?? 'text') === 'text' && (!opts.model || modelsLocked(config));
  try {
    const plan = await planAiCall(storage, config, gaii, opts);
    return mayReplan ? { ...plan, replan: () => planAiCall(storage, config, gaii, opts, { readOnly: true }) } : plan;
  } catch (e) {
    if (!(e instanceof AiCompletionError)) throw e;
    const cap = opts.capability ?? OP_CAPABILITY[opts.op ?? 'text'] ?? (opts.hasImages ? 'vision' : 'text');
    throw await withPersonFix(e, storage, config, gaii, cap, opts.lang);
  }
}

async function planAiCall(
  storage: Storage,
  config: AimeatConfig,
  gaii: string,
  opts: PrepareAiCallOptions,
  standing: { readOnly?: boolean } = {},
): Promise<AiCallPlan> {
  // A call of the node's own chat is the chat agent's, also when the caller did not repeat its name:
  // the agent's key, model and daily cap apply to it.
  if (opts.caller === 'chat' && !opts.agent) opts = { ...opts, agent: CHAT_AGENT_NAME };
  // Before anything about money is read: a call that ends while this one is planned moves it (call-run.ts).
  const spendMark = markSpend(gaii);
  const [apiKeyRecord, prefsRecord, usageRecord] = await Promise.all([
    storage.getMemory(gaii, 'openrouter.apikey'),
    storage.getMemory(gaii, 'openrouter.settings'),
    storage.getMemory(gaii, `ai-usage.${gaii}.${todayKey()}`),
  ]);
  const prefs = (prefsRecord?.value as Record<string, unknown>) ?? {};
  const op: AiOp = opts.op ?? 'text';
  // The operator's lock (node-model-rules.ts): the owner's own model choices are set aside, and each
  // role gets the node's default. The rest of prefs (budget, allowlist of apps) still applies.
  const locked = modelsLocked(config);
  const roleModel = (role: ModelRole) => resolveModelFor(config, locked ? {} : prefs, role);
  // An app grant's call is the app the grant names, never a name in the body: the owner's allowlist,
  // per-app cap and usage row key on it (the voiceAppId rule; secaudit2026oct22).
  const appId = opts.verifiedApp ?? opts.appId;
  assertAppAllowed(prefs, appId, gaii);
  // Another author's app let in by its file name alone: the owner is told once (ai/app-name-notice.ts).
  void noticeBareNameMatch(storage, gaii, prefs, appId);

  const capability: AiCapability = opts.capability
    ?? OP_CAPABILITY[op] ?? (opts.hasImages ? 'vision' : 'text');
  // Under the operator's lock a model the call names is set aside: the node chooses.
  const requested = !locked && typeof opts.model === 'string' && opts.model ? opts.model : undefined;
  const policyCtx = {
    capability, caller: opts.caller ?? (opts.agent ? 'agent' : 'owner') as CallerClass,
    ...(opts.agent ? { agent: opts.agent } : {}),
    ...(opts.verifiedApp ? { verifiedApp: opts.verifiedApp } : {}),
    ...(appId ? { appId } : {}),
  };
  // The owner's providers (the legacy setting migrated on the first read), their routing and their
  // model policy. The legacy records were read above, so the migration reads nothing twice.
  const [providers, routing, policy, appMeta, rolesRecord] = await Promise.all([
    providersForOwner(storage, config, gaii, { settings: prefsRecord, key: apiKeyRecord }),
    readRouting(storage, gaii, opts.agent),
    loadPolicyDecision(storage, config, gaii, policyCtx),
    appAiMetaOf(storage, gaii, appId, { verified: !!opts.verifiedApp }),
    (opts.role || opts.modelRole) && !locked ? readRoles(storage, gaii) : Promise.resolve(null),
  ]);
  // The app's meta orders the owner's candidates (prefer.*) and may ask for this machine only
  // (local.*); neither adds a provider or loosens a rule (plan 11, section 9).
  const appPrefer = appMeta?.prefer?.[capability];
  let requires = appMeta?.local?.includes(capability) ? { ...opts.requires, local: true } : opts.requires;
  let rules = rulesFor({ capability, ...(opts.agent ? { agent: opts.agent } : {}), ...(appId ? { app: appId } : {}) }, routing);

  // ── The role (services/ai/roles.ts), unless the call named its model or provider ──
  // A crew's modelRole is the built-in role of that name while it has a provider for the capability;
  // an app's role is one it declares and the owner bound. The role's own `local` and price ceiling
  // only tighten the owner's rules.
  let role: ResolvedRole | undefined;
  if (rolesRecord && !requested && !opts.provider) {
    const allRoles = rolesWithLegacy(rolesRecord, prefs, providers);
    // An ecosystem app (`eco:<app>`) has no published meta, so it declares no role: its modelRole picks the model below, as it did while it paid as itself.
    const name = opts.role ?? (opts.modelRole && !opts.verifiedApp?.startsWith('eco:') && allRoles[opts.modelRole]?.capabilities[capability]?.length ? opts.modelRole : undefined);
    if (name) {
      const declaredByApp = !!appMeta?.roles?.some((r) => r.name === name);
      const appCall = !!opts.verifiedApp || (!!opts.appId && declaredByApp);
      const address = appMeta?.address ?? (opts.verifiedApp ?? opts.appId)!;
      try {
        role = resolveRole({
          name, capability, roles: allRoles, record: rolesRecord,
          ...(appCall ? { app: { address, declared: appMeta?.roles ?? [] } } : {}),
        });
      } catch (e) {
        // The owner sees the request on the AI models page, with what the app needs.
        const needs = appMeta?.roles?.find((r) => r.name === name);
        if (e instanceof AiCompletionError && e.code === 'AI_ROLE_NOT_BOUND' && needs) noteRoleRequest(storage, gaii, bindingKey(address, name), needs);
        throw e;
      }
      if (role.role.local || role.declared?.local) requires = { ...requires, local: true };
      if (typeof role.role.maxCostPerCallUsd === 'number') {
        rules = { ...rules, maxCostPerCallUsd: rules.maxCostPerCallUsd === null ? role.role.maxCostPerCallUsd : Math.min(rules.maxCostPerCallUsd, role.role.maxCostPerCallUsd) };
      }
    }
  }

  // The model each role gave before providers existed: the owner's setting, then the node's default
  // (services/ai/model-defaults.ts), and for text, with nothing chosen anywhere, OpenRouter's
  // free-models router. It is what the migrated provider and the node's own provider use when a call
  // names no model, so an owner who set nothing new sees nothing change.
  // An agent's own text model (routing.ts, the agent's record; the chat's model is the chat agent's)
  // comes first, unless the operator locked the models.
  const textModel = (!locked && routing.agentModel)
    || (opts.modelRole === 'reasoning' && roleModel('reasoning'))
    || (opts.modelRole === 'execution' && roleModel('execution'))
    || roleModel('chat') || roleModel('execution') || roleModel('reasoning')
    || 'openrouter/free';
  const legacyModel = (cap: AiCapability): string | undefined => {
    if (cap === 'image') return roleModel('image');
    if (cap === 'transcription') return roleModel('stt');
    if (cap === 'speech') return roleModel('tts');
    if (cap === 'embed') return roleModel('embed');
    if (cap === 'vision') return roleModel('vision') || textModel;
    return textModel;
  };

  // ── Candidates: the model, the policy and the key, per provider, before anything is spent ──
  // services/ai/internal/route-plan.ts. Every refusal about the model and the key comes before the budget,
  // as it always did (Refuse before you write).
  const mayUse = opts.models && ((ref: string) => opts.models!.allows(ref));
  const route = await planRoute({
    storage, config, gaii, op, capability, providers, routing, rules, policy, policyCtx,
    ...(requested ? { requested } : {}),
    ...(opts.provider ? { namedProvider: opts.provider } : {}),
    ...(opts.fallback !== undefined ? { fallback: opts.fallback } : {}),
    ...(requires ? { requires } : {}),
    ...(opts.agent ? { agent: opts.agent } : {}),
    ...(appPrefer?.length ? { appPrefer } : {}),
    ...(role ? { roleOrder: role.role.capabilities[capability] ?? [] } : {}),
    ...(role?.declared?.context ? { minContext: role.declared.context } : {}),
    ...(opts.estimate ? { estimate: opts.estimate } : {}),
    ...(mayUse ? { mayUse } : {}),
    legacyModel,
    ...(locked ? { modelsLocked: true } : {}),
    nodeAllowance: (key) => nodeKeyStanding(storage, config, gaii, key, standing),
  });
  const opRole = OP_ROLE[op];
  if (!route.candidates.length) throw refusalFor(route, op, capability, opRole ? roleModel(opRole) : textModel);

  const usage = parseUsageRecord(usageRecord?.value);
  // An app in operator custody makes no AI call until an operator gives it on (services/app/transfer/).
  if (appId && await appInCustody(storage, config.nodeId, appId)) throw new AiCompletionError(APP_IN_CUSTODY, 423, APP_IN_CUSTODY_MESSAGE);
  const dailyBudgetUsd = assertWithinBudget(usage, prefs, appId, gaii);
  // What the call holds against the owner's limits while it runs (holdCallSpend, ai/node-key-hold.ts):
  // one attempt on the first provider, at the price the node knows for its model. A call that names no
  // answer length is priced at the length its settings give, else at a long normal answer; priced at
  // none it held almost nothing (security review portion 31, F-16d70d9927).
  const first = route.candidates[0];
  const estimateOn = (c: AiCandidate): number => {
    if (c.degradedToFree) return 0;
    if (c.nodeKey && !c.nodeKey.unlimited) return c.nodeKey.estimateUsd;
    const setLength = c.provider.capabilities[capability]?.params?.max_tokens
      ?? (typeof prefs.max_tokens === 'number' && prefs.max_tokens > 0 ? prefs.max_tokens : undefined);
    return estimatedCallPrice(c.provider.type, c.model, capability, { ...(setLength ? { maxTokens: setLength } : {}), ...opts.estimate }).usd + (opts.feeUsd ?? 0);
  };
  const holdUsd = estimateOn(first);
  // The agent's daily cap, counting its calls in flight; that price, or the average of the agent's
  // calls today when it is more, is what it holds (security review portion 19, F-a30c7e0db6).
  const agentCap = await agentCapStanding(storage, gaii, opts.agent, holdUsd);
  if (agentCap.refusal) throw new AiCompletionError('AGENT_QUOTA_EXHAUSTED', 402, agentCap.refusal);

  if (role) noteRoleUsed(storage, gaii, [role.role.id, ...(role.binding ? [role.binding] : [])]);
  // A spent own key gets the free router once (route-run.ts noCreditRetry): a text call that named
  // no model, when the owner's policy allows the free model on OpenRouter.
  // The free router is not offered in the EU, so an EU-only node has none (freeModelOf).
  const free = freeModelOf(config);
  const noCreditModel = op === 'text' && !requested && free && freeModelAllowed(policy, free, 'openrouter')
    && (!mayUse || mayUse(refOf('openrouter', free))) ? free : undefined;
  return planFor({
    prefs, provider: first.provider.id, baseUrl: first.target.baseUrl, key: first.target.key, keyScope: first.keyScope,
    ...(opts.agent ? { agent: opts.agent } : {}),
    ...(agentCap.standing ? { agentCap: agentCap.standing } : {}),
    budget: budgetStandingOf(gaii, usage, prefs, dailyBudgetUsd, appId, holdUsd, opts.besideRunning), estimateOn, spendMark,
    ...(locked || policy.decision.allowed !== 'any' ? { modelRules: { allowed: policy.decision.allowed, locked } } : {}),
    ...(noCreditModel ? { noCreditModel } : {}),
    usage, dailyBudgetUsd, model: first.model, degradedToFree: false,
    op, providerType: first.provider.type, policyChoseModel: false, allowedModels: policy.decision.allowed,
    target: first.target, capability, candidates: route.candidates, rejected: route.rejected,
    chosenBy: route.chosenBy, allowFallback: route.allowFallback, rules, ...(opts.verifiedApp ? { appId: opts.verifiedApp } : {}),
    ...(role ? { role: { id: role.role.id, ...(role.binding ? { binding: role.binding } : {}), ...(role.declared?.params ? { params: role.declared.params } : {}) } } : {}),
  }, first);
}

// The failed attempts' rows and the settlement of an answered call: a pure extraction to
// ai/settlement.ts (max-file-lines, 2026-12-22), re-exported so no importer changed.
export { recordFailedAttempts, settleAiCall, type AiCallOutcome, type AiCallSettlement } from './settlement.js';

export async function completeForOwner(
  storage: Storage,
  config: AimeatConfig,
  gaii: string,
  opts: CompleteForOwnerOptions,
): Promise<CompleteForOwnerResult> {
  const { besideRunning: beside, signal } = opts;
  if (!beside) return completeOnce(storage, config, gaii, opts);
  const work = { account: watchAccount(storage, gaii), ended: async () => false, ...(beside === true ? {} : beside), ...(signal ? { signal } : {}) };
  return inBesideTurn(work, how => completeOnce(storage, config, gaii, opts, how));
}

/** One planned and sent call. `how`: how it is held beside the calls in flight (PrepareAiCallOptions.besideRunning). */
async function completeOnce(
  storage: Storage, config: AimeatConfig, gaii: string, opts: CompleteForOwnerOptions, how?: true | 'ahead',
): Promise<CompleteForOwnerResult> {
  if (!opts.prompt || typeof opts.prompt !== 'string') {
    throw new AiCompletionError('INVALID_BODY', 400, 'prompt is required.');
  }
  if (opts.prompt.length > 200_000) {
    throw new AiCompletionError('PROMPT_TOO_LONG', 400, 'prompt exceeds 200k characters.');
  }
  // The system prompt is sent and paid for like the prompt, so it meets the same two checks: an object
  // counted as no characters at all, and its length had no limit (F-89a2dea6d4).
  if (opts.systemPrompt !== undefined && opts.systemPrompt !== null && typeof opts.systemPrompt !== 'string') {
    throw new AiCompletionError('INVALID_BODY', 400, 'systemPrompt must be text.');
  }
  if (opts.systemPrompt && opts.systemPrompt.length > 200_000) {
    throw new AiCompletionError('PROMPT_TOO_LONG', 400, 'systemPrompt exceeds 200k characters.');
  }

  const hasImages = Array.isArray(opts.images) && opts.images.length > 0;
  const hasFiles = Array.isArray(opts.files) && opts.files.length > 0;
  const capability = opts.capability ?? (hasFiles ? 'files' : undefined);
  // About four characters to a token. On the node's key the pictures and files count too
  // (ai/call-size.ts; secaudit2026oct26).
  const promptTokens = Math.ceil((opts.prompt.length + (opts.systemPrompt?.length ?? 0)) / 4);
  const inputTokens = textCallInputTokens(opts);
  const plan = await prepareAiCall(storage, config, gaii, {
    model: opts.model, modelRole: opts.modelRole, appId: opts.appId, hasImages, agent: opts.agent,
    ...(opts.role ? { role: opts.role } : {}),
    caller: opts.caller,
    ...(opts.verifiedApp ? { verifiedApp: opts.verifiedApp } : {}),
    ...(opts.provider ? { provider: opts.provider } : {}),
    ...(opts.fallback !== undefined ? { fallback: opts.fallback } : {}),
    ...(capability ? { capability } : {}), ...(opts.lang ? { lang: opts.lang } : {}),
    ...(opts.requires?.local ? { requires: { local: true } } : {}),
    ...(how ? { besideRunning: how } : {}), ...(opts.feeUsd ? { feeUsd: opts.feeUsd } : {}),
    ...(opts.models ? { models: opts.models } : {}),
    // The answer's ceiling when the call set one.
    estimate: {
      promptTokens, inputTokens,
      ...(typeof opts.maxTokens === 'number' && opts.maxTokens > 0 ? { maxTokens: opts.maxTokens | 0 } : {}),
    },
  });
  const { prefs } = plan;

  // The owner's settings are the fallback for every knob the call did not set. `reasoning` arrived
  // 2026-09-09 with the empty-answer fix; its shape is validated where the settings are written
  // (routes/openrouter.ts), so here a non-object is simply not sent. `autoRetry` and `maxRetries`
  // had been on the Tekoäly page since 2026-03 and were read by nothing on the server: the
  // browser's own transport retry was the only thing that ever honoured them. They now govern how
  // many times an answer with no content is asked again, which is the retry an owner setting that
  // name would expect to buy.
  const prefReasoning = prefs.reasoning && typeof prefs.reasoning === 'object' && !Array.isArray(prefs.reasoning)
    ? (prefs.reasoning as CompletionReasoning) : undefined;
  // Fine-tuning, per candidate (AI roles, Jouni 2026-09-28): the call's own, then the app's for its
  // role, then the provider's default for the capability. The legacy page's setting applies only on
  // the providers it always applied to: the migrated one (which also carries it as its default) and
  // the node's own. Nothing set anywhere leaves the model's own default.
  const roleParams = plan.role?.params;
  const toReasoning = (r: ProviderParams['reasoning']): CompletionReasoning | undefined =>
    r === 'off' ? { enabled: false } : r ? { effort: r } : undefined;
  const tuningFor = (c: AiCandidate) => {
    const pp = c.provider.capabilities[plan.capability]?.params;
    const legacy = !!c.provider.legacy || c.provider.id === NODE_OPENROUTER_ID;
    const pref = (k: string) => (legacy && typeof prefs[k] === 'number' ? prefs[k] as number : undefined);
    const length = typeof opts.maxTokens === 'number' && opts.maxTokens > 0 ? (opts.maxTokens | 0)
      : opts.uncapped ? undefined : (roleParams?.max_tokens ?? pp?.max_tokens ?? pref('max_tokens'));
    return {
      temperature: opts.temperature ?? roleParams?.temperature ?? pp?.temperature ?? pref('temperature'),
      topP: opts.topP ?? roleParams?.top_p ?? pp?.top_p ?? pref('top_p'),
      // On the node's key, at most the operator's limit (ai/node-key-hold.ts); `truncated` says when it cut.
      maxTokens: outputCapOf(config, c, length),
      reasoning: opts.reasoning ?? toReasoning(roleParams?.reasoning) ?? toReasoning(pp?.reasoning) ?? (legacy ? prefReasoning : undefined),
    };
  };
  const retries = typeof opts.retries === 'number' ? opts.retries
    : prefs.autoRetry === false ? 0
      : (typeof prefs.maxRetries === 'number' ? (prefs.maxRetries as number) : undefined);
  // The input to count when the provider gives no usage: on a person's own key the text alone.
  const uncountedInput = (scope: AiCandidate['keyScope']) => (scope === 'node' ? inputTokens : promptTokens);
  let call: HeldCall<TextResult>;
  // The call's money is held until it is settled or failed, one attempt at a time (ai/call-run.ts).
  try {
    call = await runHeldCall({
      storage, config, gaii, plan, appId: opts.appId, source: 'ai-complete', ...(opts.signal ? { signal: opts.signal } : {}),
      // Attempts that answered nothing were provider calls too, and are recorded and debited
      // (ai/internal/failed-attempts.ts; secaudit2026oct26).
      paidBeforeAnswer: (r, c) => (r.emptyAttempts?.length
        ? [{ candidate: c, error: 'empty', costUsd: emptyAttemptsCostUsd(c, r.emptyAttempts, uncountedInput(c.keyScope)) }] : []),
    }, (c, money) => {
      const t = tuningFor(c);
      return gatewayText({
        target: c.target,
        model: c.model,
        prompt: opts.prompt,
        ...(opts.systemPrompt ? { system: opts.systemPrompt } : {}),
        ...(opts.images ? { images: opts.images } : {}),
        ...(hasFiles ? { files: opts.files, ...(c.provider.capabilities.files?.parser ? { pdfEngine: c.provider.capabilities.files.parser } : {}) } : {}),
        temperature: t.temperature,
        topP: t.topP,
        maxTokens: t.maxTokens,
        ...(t.reasoning ? { reasoning: t.reasoning } : {}),
        ...(retries !== undefined ? { retries } : {}),
        mayAskAgain: (empty) => money.mayAskAgain(emptyAttemptsCostUsd(c, empty, uncountedInput(c.keyScope))),
        ...(opts.signal ? { signal: opts.signal } : {}),
      }).catch((e: unknown) => { throw withEmptyAttemptsCost(e, c, uncountedInput(c.keyScope)); });
    });
  } catch (e) {
    // The provider answered, every attempt, with nothing. Its own name so a caller can tell "the
    // model said nothing" from "the provider was down" and act on the finish_reason in the message.
    if ((e as { empty?: boolean }).empty) throw new AiCompletionError('EMPTY_COMPLETION', 502, (e as Error).message);
    // The one status table every AI path uses (./errors.ts): a permanent 4xx is 422 PROVIDER_REJECTED,
    // a key refusal 424, a rate limit 429 with the provider's Retry-After, a server failure 502.
    throw providerFailureOf(e);
  }

  const { result, answered, route } = call;
  // Counts the provider left out are counted from the text (catalog/price.ts filledTokens).
  const { promptTokens: promptTok, completionTokens: completionTok, totalTokens: totalTok } = filledTokens(result.usage, {
    inputTokens: uncountedInput(answered.keyScope), answerChars: result.content.length,
  });
  // The provider's own charge, then the model catalogue, then the table, then the estimate
  // (services/ai-catalog/price.ts). A direct provider reports no charge, so the catalogue is its price.
  const price = callCost({
    type: answered.providerType, model: result.model, requestedModel: answered.model,
    promptTokens: promptTok, completionTokens: completionTok, reported: result.usage.costUsd,
  });
  const costExact = price.costSource === 'provider';
  const costUsd = price.costUsd;

  const settled = await call.settle({
    model: result.model,
    promptTokens: promptTok, completionTokens: completionTok, totalTokens: totalTok,
    costUsd, content: result.content,
    costSource: price.costSource, priceRef: price.priceRef,
  });

  return {
    content: result.content,
    model: result.model,
    finishReason: result.finishReason ?? null,
    truncated: result.finishReason === 'length',
    usage: { promptTokens: promptTok, completionTokens: completionTok, totalTokens: totalTok, costUsd, costExact },
    budget: {
      dailyBudgetUsd: plan.dailyBudgetUsd,
      spentTodayUsd: settled.usage.total_cost_usd,
      remainingUsd: Math.max(0, plan.dailyBudgetUsd - settled.usage.total_cost_usd),
    },
    provenance: settled.provenance,
    ...(result.warnings?.length ? { warnings: result.warnings } : {}),
    keySource: answered.keyScope,
    ...(settled.allowanceRemainingUsd !== undefined
      ? { allowanceRemainingUsd: settled.allowanceRemainingUsd }
      : {}),
    ...(answered.degradedToFree ? { degradedToFreeModel: true } : {}),
    ...(answered.policyChoseModel ? { policyChoseModel: true } : {}),
    route,
  };
}
