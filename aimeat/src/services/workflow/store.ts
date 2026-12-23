/**
 * @file store.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Workflow persistence + save-time validation + offer resolution + blueprint, all over
 *   the owner's existing memory (NO new SQLite/Mongo tables — Agent Workflows reuses the flexible
 *   memory system). Definitions live in the owner GHII namespace so the owner AND all their agents
 *   see them: `workflows.def.<id>`; runs (written by the engine, Phase 4) are rows of the run table
 *   since 2026-12-08, read and written through run-store.ts (before it, `workflows.run.<id>.<runId>`). A workflow is only saveable when its graph is a DAG and every
 *   step's agent/offer publishes its signals (an agent is "workflow-compatible" exactly then). The
 *   blueprint is DERIVED from those offers along step order, not hand-authored. See
 *   docs/plans/2026-06-13-agent-workflows-node-plan.md §3,§5,§8.
 * @structure
 *   - key helpers: defKey / runKeyPrefix / runKey
 *   - CRUD: getWorkflow / listWorkflows / saveWorkflow / deleteWorkflow / listRuns / getRun
 *   - validation (pure, exported for tests): collectSignalKeys / collectVarRefs / detectCycle /
 *     missingAfterRefs / reservedStepKeys + reservedStepKeyErrors
 *   - offer resolution: resolveStep (storage) → effective signals + deliverable location
 *   - the blueprint (buildBlueprint) is blueprint.ts
 * @usage import { saveWorkflow, getWorkflow } from '../workflow/store.js';
 * @version-history
 *   2026-12-23 — saveWorkflow is prepareWorkflowSave (every check, nothing written) and writePreparedSave, so a workspace
 *     publish asks every check before it publishes; a new scheduled trigger is read by cronProblem and counts among the
 *     owner's schedules (security review portion 40, C3).
 *   2026-12-23 — A validation reads each agent's offers once, and one check of a tree shares them (validatorOf; F-413964c26b).
 *   2026-12-23 — withheldFor gets the storage: a child run stored before it kept its lists asks its parent run (coherence C4).
 *   2026-12-23 — servedRun and withheldFor moved to run-served.ts (max-file-lines; security review portion 39).
 *   2026-12-12 — A function step: its keys, its default output gate, and its version bound at save (function-step-validation.ts; AI functions phase 2).
 *   2026-12-09 — Integrity (workflow pipelines plan, L6): saveWorkflow asks integrity-graph.ts after the cost guard and
 *     answers its findings as `integrity`; a CHILD_INPUT_MISSING or CHILD_OUTPUT_MISSING of the workflow's own refuses
 *     the save with that code (409) unless it says accept_contract_change. `opts.mayRead` is the saver's workspace read
 *     rule for that check (security review of L6, finding 3).
 *   2026-12-09 — Sub-workflow steps (workflow pipelines plan, L5): validateWorkflow holds a sub-workflow step's vars to
 *     the declared variables; saveWorkflow asks subflow-validation.ts before it writes (`refusal`: the child, its bound
 *     version, CONTRACT_BROKEN, the saver's right to run it, the tree's cycles and depth, COST_CAP_REQUIRED), writes the
 *     bound versions and answers `subflows` and `tree`; `opts.mayRun` is the workspace rule for a workspace child.
 *     collectSignalKeys and collectVarRefs moved to signal-keys.ts unchanged and are re-exported. deleteWorkflow with its
 *     runs cancels the runs in flight first, and with them their sub-workflow runs (security review of L5, finding 6).
 *   2026-12-08 — Cost guards (workflow pipelines plan, L4b): saveWorkflow asks cost-save.ts before it writes (a paid loop
 *     or fan-out needs maxCostUsd, past 20 runs of a paid step a confirmed structure: `costRefusal`), keeps the
 *     confirmation with its structure, on_cost_limit and on_no_progress, and answers the price (`cost`) and the
 *     repeated agent tasks (`tasks`).
 *   2026-12-08 — Joins and fan-out (workflow pipelines plan, L4): validateWorkflow refuses what fanout-validation.ts
 *     names, a fan-out step's key templates may use its branch variables, its list key is held to the workspace rule,
 *     and reservedStepKeys judges the list key as a key that is read and sent out.
 *   2026-12-08 — Loops (workflow pipelines plan, L3): validateWorkflow refuses what loop-validation.ts names and
 *     lets every key template use the round variables `{round_<id>}`; saveWorkflow keeps `loops`; a loop's while
 *     condition and feedback_key are held to the workspace rule like a step's keys. buildBlueprint moved to
 *     blueprint.ts unchanged (max-file-lines).
 *   2026-12-08 — A step's feedback_key is held to the declared variables, as its other key templates are (L2).
 *   2026-12-08 — getRun, listRuns and deleteWorkflow's runs go through run-store.ts: a run is a row of the
 *     run table, or a memory key the start step has not moved yet. runKey and runKeyPrefix are run-store's.
 *   2026-12-05 — validateWorkflow refuses a group the organism does not hold and a named owner who is no
 *     active member reading the workspace (team-groups.ts); saveWorkflow keeps that owner on the definition.
 *   2026-12-05 — Workspace workflows: validateWorkflow takes the workspace and applies the team rules
 *     (team-rules.ts: a doer on every step, keys inside the workspace, no llm leaf), resolves an agent step's
 *     offer under the member the step names, and lets such a step stand on its own success_signal. saveWorkflow
 *     takes the node-set `scope` and refuses a save without it over an installed copy (`teamOwned`).
 *   2026-12-05 — saveWorkflow writes the definition trackable, so storage keeps the version each save replaces
 *     (def-versions.ts), answers the version it wrote, and takes `expectedVersion`: given, a save over
 *     another version is refused with `conflict`.
 *   2026-12-05 — deleteWorkflow with its runs deletes the summary lines of its folded runs too (run-retention.ts).
 *   2026-12-05 — A step's `when` is resolved and checked with its other signals: undeclared
 *     variables, the llm consent and the trusted-key rule cover it, and the blueprint lists its keys as reads.
 *   2026-10-31 — saveWorkflow asks schedules.min_interval_seconds of a scheduled trigger given a new
 *     time (services/schedule-load-limits.ts; secaudit2026oct31w2 round 10, f-2026aug-dos-ratelimit-2).
 *   v1.0.0 — 2026-06-13 — Phase 3: memory-backed CRUD + DAG/offer validation + blueprint.
 *   v1.1.0 — 2026-06-15 — Persist the notify_on_finish opt-in on save.
 *   v1.2.0 — 2026-07-05 — Persist the resume opt-in on save (resume-on-retry downstream decoupling).
 *   v1.3.0 — 2026-07-05 — Persist the fresh opt-in + allow built-in {run}/{date} vars undeclared in
 *     key templates (re-run freshness / run-scoped keys).
 *   v1.4.0 — 2026-07-06 — Persist the skip_done opt-in (skip already-done steps on re-run).
 *   v1.5.0 — 2026-07-16 — human-input steps: validation (no retry, on_timeout='default' needs a valid
 *     default_option) + synthesized resolved entry (success_signal = nonempty(answer_to_key),
 *     deliverableKey = answer_to_key) so fresh/skip_done/signals-only/blueprint compose unchanged.
 *   v1.6.0 — 2026-08-30 — listRuns leaves the checks (signals-only) out by default; `checks:
 *     'include' | 'only'` for the callers that want them. A check is not a run.
 *   v1.7.0 — 2026-08-30 — An ai step's `input_keys` joins the undeclared-var check its three
 *     siblings were already in. It is templated at run time like the others, so an undeclared var
 *     left a literal "{name}" in the key and the step reported the miss into its own prompt instead
 *     of failing — correct at run time, and the wrong place to find out about a typo.
 *   v1.8.0 — 2026-09-09 — `parallel` beside `fresh` is refused at save: fresh deletes the produced
 *     keys when a run starts, and with two runs in flight that is the other run's work.
 *   v1.9.0 — 2026-09-24 — reservedStepKeys(): a step may not write, or send out of the node, a key the
 *     node reads and trusts (utils/reserved-keys.ts). Refused at save for what the templates spell,
 *     and by the engine at run start for the finished keys.
 *   v1.10.0 — 2026-09-24 — saveWorkflow takes the saving principal and refuses a step whose own door
 *     asks a word it lacks (step-authority.ts). An export-out or trigger-geai step names only an app
 *     of this owner on this node.
 *   v1.11.0 — 2026-09-24 — getRun and listRuns return a run as a door may serve it: an observation of a
 *     credential record is redacted as the memory doors redact it (run-redaction.ts).
 *   v1.12.0 — 2026-09-25 — A `*` pattern that could reach a prefix only the node writes (`notif.`) is
 *     a reserved step key too, asked of SERVER_WRITTEN_KEY_PREFIXES rather than of the prefixes it
 *     happens to share a head with.
 *   v1.13.0 — 2026-09-25 — saveWorkflow keeps maxCostUsd, the per-run cap in US dollars, and answers a
 *     save that sets costCapMorsels with a warning naming maxCostUsd; that field is not kept.
 *   v1.14.0 — 2026-09-25 — saveWorkflow records savedBy, the principal whose save is in force, taken
 *     from the session. A run the trigger starts answers to it (trigger-authority.ts).
 *   v1.15.0 — 2026-09-25 — A save is checked under WORKFLOW_AUTHORITY_VERSION, which asks work:request
 *     for an agent step, and keeps that version on the definition as `authority`.
 *   v1.15.1 — 2026-09-26 — The costCapMorsels warning names the field's removal: 4.0.0.
 *   v1.15.2 — 2026-09-28 — An ai step with op `transcribe` needs no prompt (System 2 plan, V5).
 *   v1.16.0 — 2026-09-29 — listRuns (opts.reader) and getRun (reader) take the caller's
 *     classification reader: an observed value copied from a record the caller may not see is
 *     withheld (value null, `withheld` says why), and a warning label rides on the leaf (TARGET-082 V4).
 *   v1.17.0 — 2026-10-09 — reservedStepKeys reads an extension step's `input_from` keys too. They are
 *     read from the owner's memory and handed to extension code, which can send them out, so
 *     `input_from: { k: 'openrouter.apikey' }` gave the sandbox the key's ciphertext (secrets audit
 *     2026-10-09, finding 1.1).
 *   v1.18.0 — 2026-10-12 — costCapMorsels is a version gate: from COST_CAP_MORSELS_REMOVED_IN (4.0.0) a
 *     save that sets it is refused (400 WORKFLOW_INVALID on REST, "Validation failed" over MCP); before
 *     it, the warning stays and the use is counted and named on the response (Core 2026-11 HTTP-07, HTTP-08).
 *   v1.19.0 — 2026-10-20 — listRuns and getRun take `asOwner`: a caller that does not read the owner's
 *     records as the owner (services/owner-scope-read.ts) is served the run without its observed
 *     values, and keeps every step's state. workflow:read alone had served the owner's private field
 *     values out of any run of theirs (secaudit 2026-10, the run-read gap beside
 *     wf-preflight-skips-step-authority).
 *   v1.20.0 — 2026-10-25 — An extension step names the owner's own extension through
 *     services/component-address.ts, own first, as the run reads it (owner namespaces wish,
 *     secaudit2026oct22).
 */
import type { AimeatConfig } from '../../config.js';
import type { MemoryRecord, Storage } from '../../storage/interface.js';
import { buildGAII, parseGEAI } from '../../utils/gaii.js';
import { isReservedServerKey, RESERVED_OWNER_KEY_PREFIXES, SERVER_WRITTEN_KEYS, SERVER_WRITTEN_KEY_PREFIXES } from '../../utils/reserved-keys.js';
import { template } from './engine-util.js';
import { findExtension } from '../component/address.js';
import { triggerErrors, eventVarNames } from './workflow-event.js';
import { missingStepScopes, stepScopeRefusal, saverFromCaller, WORKFLOW_AUTHORITY_VERSION, type WorkflowCaller } from './step-authority.js';
import { servedRun, withheldFor } from './run-served.js';
import { noteDeprecatedUse, removedFrom } from '../deprecation.js';
import type { ContentReader } from '../classification/reader.js';
import { scheduleCountRefusal, scheduleIntervalRefusal } from '../schedule/load-limits.js';
import { cronProblem } from '../schedule/cron-check.js';
import { deleteRunSummary } from './run-retention.js';
import { readRun, listStoredRuns, deleteRunsOf } from './run-store.js';
import { DEF_VERSIONS_KEEP } from './def-versions.js';
import { logger } from '../../utils/logger.js';
import { teamStepErrors, teamKeyErrors, personalStepErrors, type TeamWhere } from './team-rules.js';
import { teamGroupErrors, teamOwnerError } from './team-groups.js';
import { isKeyPattern } from './signal-eval.js';
import { loopErrors, loopVarNames } from './loop-validation.js';
import { fanoutErrors, withBranchVars } from './fanout-validation.js';
import { costGuardAtSave } from './cost-save.js';
import type { CostView, TasksView } from './cost-estimate.js';
import { nodeContext } from '../node/context.js';
import { checkSubflowsAtSave, hasSubflows, type SubflowRefusal, type SubflowSaveArgs, type SubflowSaveView, type SubflowTreeView } from './subflow-validation.js';
import { integrityAtSave, type MayRead } from './integrity-graph.js';
import type { IntegrityFinding } from './integrity.js';
import {
  WorkflowDefInputSchema, WORKFLOW_ID_RE,
  type WorkflowDef, type WorkflowDefInput, type WorkflowStep, type WorkflowRun, type WorkflowScope, type Signal,
} from '../../models/workflow-schemas.js';

// ── memory keys ────────────────────────────────────────────────────────────────
export const defKey = (id: string): string => `workflows.def.${id}`;
// A run's memory key, which a run not yet moved to the run table still has (run-store.ts).
export { runKeyPrefix, runKey } from './run-store.js';
export const DEF_LIST_PREFIX = 'workflows.def.';

/** Vars the engine always provides to key templates (no declaration needed). See resolveVars. */
export const BUILTIN_VARS = ['run', 'date'] as const;

// ── pure validation helpers (exported for unit tests) ──────────────────────────

// collectSignalKeys and collectVarRefs live in signal-keys.ts (moved unchanged, landing L5) and are re-exported here.
import { collectSignalKeys, collectVarRefs } from './signal-keys.js';
import { functionStepErrors, pinFunctionStepsAtSave } from './function-step-validation.js';
export { collectSignalKeys, collectVarRefs };

/** `after` ids that don't name an existing step. */
export function missingAfterRefs(steps: Pick<WorkflowStep, 'id' | 'after'>[]): string[] {
  const ids = new Set(steps.map(s => s.id));
  const missing = new Set<string>();
  for (const s of steps) for (const dep of s.after ?? []) if (!ids.has(dep)) missing.add(dep);
  return [...missing];
}

/** Detect a cycle in the `after` dependency graph. Returns the offending path, or null if a DAG. */
export function detectCycle(steps: Pick<WorkflowStep, 'id' | 'after'>[]): string[] | null {
  const deps = new Map(steps.map(s => [s.id, s.after ?? []]));
  const state = new Map<string, 'visiting' | 'done'>();
  const stack: string[] = [];
  let cycle: string[] | null = null;

  const dfs = (id: string): void => {
    if (cycle) return;
    state.set(id, 'visiting');
    stack.push(id);
    for (const dep of deps.get(id) ?? []) {
      if (!deps.has(dep)) continue; // missing refs reported separately
      const st = state.get(dep);
      if (st === 'visiting') { cycle = [...stack.slice(stack.indexOf(dep)), dep]; return; }
      if (st !== 'done') dfs(dep);
      if (cycle) return;
    }
    stack.pop();
    state.set(id, 'done');
  };

  for (const s of steps) if (state.get(s.id) !== 'done') { dfs(s.id); if (cycle) break; }
  return cycle;
}

// ── offer resolution ───────────────────────────────────────────────────────────

export interface OfferLite {
  id: string;
  title?: unknown;
  success_signal?: Signal;
  required_to_function?: Signal;
  deliverable?: { location?: { key?: string; space?: string; url?: string } };
}

/** Read one agent's published offers (stored under the agent's GAII as `agents.<name>.offers`). */
export async function readAgentOffers(storage: Storage, config: AimeatConfig, ownerName: string, agentName: string): Promise<OfferLite[]> {
  const gaii = buildGAII(agentName, ownerName, config.nodeId);
  const rec = await storage.getMemory(gaii, `agents.${agentName}.offers`);
  const offers = (rec?.value as { offers?: OfferLite[] } | undefined)?.offers;
  return Array.isArray(offers) ? offers : [];
}

/** The offers one validation, or one check of a workflow's tree, has read: each agent's are read once. */
type OfferReads = Map<string, Promise<OfferLite[]>>;

/** validateWorkflow for one check: the definitions it validates share the offers it read (integrity-graph.ts). */
export function validatorOf(storage: Storage, config: AimeatConfig) {
  const offers: OfferReads = new Map();
  return (n: string, d: WorkflowDefInput, w?: TeamWhere): Promise<ValidationResult> => validateWorkflow(storage, config, n, d, w, offers);
}

export interface ResolvedStep {
  stepId: string;
  agents: string[];
  offerId: string;
  /** Effective signals: the step's own, else inherited from the offer. */
  success_signal?: Signal;
  required_to_function?: Signal | 'none';
  /** The step's own `when` (a step that is part of the run only when it holds). */
  when?: Signal;
  deliverableKey?: string;
}

/**
 * Resolve a step's effective signals from its agent(s)' offer. Returns the resolved view, or an
 * error string when an agent/offer is missing or not workflow-compatible (no published signals).
 */
async function resolveStep(
  storage: Storage, config: AimeatConfig, ownerName: string, step: WorkflowStep, reads: OfferReads,
): Promise<{ resolved: ResolvedStep } | { error: string }> {
  const agents = (Array.isArray(step.agent) ? step.agent : [step.agent]).filter((a): a is string => !!a);
  const offerId = step.offer ?? '';
  let chosen: OfferLite | undefined;
  for (const agentName of agents) {
    const who = `${agentName}#${ownerName}`;
    if (!reads.has(who)) reads.set(who, readAgentOffers(storage, config, ownerName, agentName));
    const offers = await reads.get(who)!;
    const offer = offers.find(o => o.id === offerId);
    if (!offer) return { error: `step "${step.id}": agent "${agentName}" does not publish offer "${step.offer}"` };
    const hasSignals = !!offer.success_signal && !!offer.required_to_function;
    const hasLocation = !!offer.deliverable?.location?.key || !!offer.deliverable?.location?.url;
    if (!hasSignals || !hasLocation) {
      return { error: `step "${step.id}": offer "${step.offer}" (agent "${agentName}") is not workflow-compatible — it must publish success_signal + required_to_function + deliverable.location` };
    }
    if (!chosen) chosen = offer; // signals are the offer's contract; use the first agent's copy
  }
  const offer = chosen!;
  return {
    resolved: {
      stepId: step.id,
      agents,
      offerId,
      success_signal: step.success_signal ?? offer.success_signal,
      required_to_function: step.required_to_function ?? offer.required_to_function,
      when: step.when,
      deliverableKey: offer.deliverable?.location?.key,
    },
  };
}

// ── keys the node trusts ───────────────────────────────────────────────────────

/** Could this key, or this `*` pattern, name a key the node reads and trusts? */
function mayNameReservedKey(pattern: string): boolean {
  const star = pattern.indexOf('*');
  if (star < 0) return isReservedServerKey(pattern);
  const head = pattern.slice(0, star);
  return isReservedServerKey(head)
    || RESERVED_OWNER_KEY_PREFIXES.some(p => p.startsWith(head))
    || SERVER_WRITTEN_KEYS.some(k => k.startsWith(head))
    || SERVER_WRITTEN_KEY_PREFIXES.some(p => p.startsWith(head));
}

/** The record keys a step's own action names (what it reads, writes or shows). */
function actionKeys(a: NonNullable<WorkflowStep['action']>): Array<string | undefined> {
  if (a.kind === 'ai') return [a.prompt_key, a.result_to_key, a.audio_key, ...(a.input_keys ?? [])];
  if (a.kind === 'human-input') return [a.answer_to_key, a.reviews_key, a.about_key];
  if (a.kind === 'function') return [a.input_key, a.result_to_key];
  return [];
}

/** The key or key_glob of every `llm` leaf in a signal tree: the records the node's model is shown. */
function llmLeafKeys(signal: Signal | 'none' | undefined): string[] {
  if (!signal || signal === 'none') return [];
  const out: string[] = [];
  const walk = (s: Signal): void => {
    if ('all' in s) { s.all.forEach(walk); return; }
    if ('any' in s) { s.any.forEach(walk); return; }
    if ('when' in s) { walk(s.when); walk(s.then); return; }
    if ('kind' in s && s.kind === 'llm') {
      if (s.key) out.push(s.key);
      if (s.key_glob) out.push(s.key_glob);
    }
  };
  walk(signal);
  return out;
}

/**
 * The keys a workflow's steps would WRITE, or read to SEND OUT of the node, that the node itself reads
 * and trusts (utils/reserved-keys.ts), each with the step it belongs to.
 *
 * A step writes its answer to a key of the author's choosing and reads records to show a model, to
 * publish, or to push to an app. When the key is `openrouter.*`, `ai-usage.*` or `commerce.*` that is
 * the address a decrypted AI key is sent to, the spend cap or a payout record, which the memory door
 * refuses to anyone but the owner's own hand and which a decision run does not send out either. Each
 * key is built the way the step builds it: variables templated in, and the sandbox prefix where that
 * step applies one. At save the variables are unknown, so a key a variable completes is judged at
 * start, when they are fixed for the whole run.
 */
export function reservedStepKeys(
  steps: WorkflowStep[], resolved: ResolvedStep[], vars: Record<string, string>, keyPrefix = '',
): Array<{ step: string; key: string }> {
  const hits: Array<{ step: string; key: string }> = [];
  const check = (step: string, tmpl: string | undefined, prefixed: boolean): void => {
    if (!tmpl) return;
    const key = (prefixed ? keyPrefix : '') + template(tmpl, vars);
    if (mayNameReservedKey(key) && !hits.some(h => h.step === step && h.key === key)) hits.push({ step, key });
  };
  for (const step of steps) {
    const a = step.action;
    // A fan-out's list is read and its items go to the step's agents or model, so it is sent out.
    check(step.id, step.for_each?.from_key, true);
    if (a?.kind === 'ai') {
      check(step.id, a.prompt_key, false);
      for (const k of a.input_keys ?? []) check(step.id, k, true);
      check(step.id, a.result_to_key, true);
    } else if (a?.kind === 'extension') {
      check(step.id, a.result_to_key, true);
      for (const k of Object.values(a.input_from ?? {})) check(step.id, k, true);
    } else if (a?.kind === 'function') { check(step.id, a.input_key, true); check(step.id, a.result_to_key, true);
    } else if (a?.kind === 'datapackage') {
      check(step.id, a.from_key, true);
    } else if (a?.kind === 'export-out') {
      check(step.id, a.from, false);
    } else if (a?.kind === 'human-input') {
      check(step.id, a.answer_to_key, true);
      check(step.id, a.reviews_key, true);
    }
  }
  for (const r of resolved) {
    for (const k of [...llmLeafKeys(r.success_signal), ...llmLeafKeys(r.required_to_function), ...llmLeafKeys(r.when)]) check(r.stepId, k, true);
  }
  return hits;
}

/** The refusal for those keys, one line per key, worded once for save and start. */
export function reservedStepKeyErrors(hits: Array<{ step: string; key: string }>): string[] {
  return hits.map(h => `step "${h.step}": "${h.key}" is a key this node reads to decide what it does, so a workflow step does not write it or send it out`);
}

// ── save-time validation (offer-aware) ─────────────────────────────────────────

export interface ValidationResult { ok: boolean; errors: string[]; resolved?: ResolvedStep[]; }

export async function validateWorkflow(
  storage: Storage, config: AimeatConfig, ownerName: string, input: WorkflowDefInput,
  /** Given for a workspace workflow: its workspace. The team rules then apply (team-rules.ts). */
  where?: TeamWhere, offerReads: OfferReads = new Map(),
): Promise<ValidationResult> {
  const errors: string[] = [];
  // Every key a step's checks and writes name, for the workspace rule at the end.
  const named: Array<{ step: string; key: string }> = [];
  const name = (step: string, keys: Array<string | undefined>): void => { for (const key of keys) if (key) named.push({ step, key }); };

  // 1. unique step ids
  const seen = new Set<string>();
  for (const s of input.steps) {
    if (seen.has(s.id)) errors.push(`duplicate step id "${s.id}"`);
    seen.add(s.id);
  }

  // 2. dangling `after` refs + 3. cycle
  for (const dep of missingAfterRefs(input.steps)) errors.push(`"after" references unknown step "${dep}"`);
  const cycle = detectCycle(input.steps);
  if (cycle) errors.push(`dependency cycle: ${cycle.join(' → ')}`);

  // 3b. parallel + fresh. `fresh` deletes every key the workflow produces at run start; with a second
  // run allowed while the first is in flight, that deletion lands on the first run's output. Refused
  // here, at save, where the author is looking, rather than discovered as a run that lost its work.
  if (input.parallel && input.fresh) {
    errors.push('parallel and fresh cannot both be set: fresh deletes the produced keys when a run starts, and with two runs in flight that is the other run\'s work');
  }
  // 3c. What a trigger must say for its event to be able to arrive (workflow-event.ts).
  errors.push(...triggerErrors(input.trigger, input.parallel));

  // 3d. Who does a step: a workspace workflow names a doer on each, a personal one on none.
  errors.push(...(where ? teamStepErrors(input, where) : personalStepErrors(input)));
  // 3e. A group it names exists in the organism, and its named owner is a member who reads the workspace.
  if (where) errors.push(...await teamGroupErrors(storage, input, where));
  const ownerError = where && input.owner ? await teamOwnerError({ storage, config }, input.owner, where) : null;
  if (ownerError) errors.push(ownerError);

  // 4. offer resolution (workflow-compatibility) + 5. declared-var coverage
  // Built-in run-scoping vars are always available to key templates without declaration (the engine
  // fills them at run time): `{run}` = the run id, `{date}` = the run date. A run an event starts
  // also has that event's `event_*` variables (workflow-event.ts eventVarNames).
  const declaredRunVars = new Set([...input.vars.map(v => v.name), ...BUILTIN_VARS, ...eventVarNames(input.trigger), ...loopVarNames(input.loops)]);
  // 4a. The loops: blocks, limits, nesting and what may depend on a block (loop-validation.ts).
  errors.push(...loopErrors(input, declaredRunVars, collectSignalKeys));
  for (const l of input.loops ?? []) name(`loop ${l.id}`, [...(l.while ? collectSignalKeys(l.while) : []), l.feedback_key]);
  const resolved: ResolvedStep[] = [];
  for (const step of input.steps) {
    // A fan-out step's keys may also use its branches' variables, {<as>} and {<as>_index} (fanout-validation.ts).
    const declaredVars = withBranchVars(declaredRunVars, step);
    if (step.for_each?.from_key) name(step.id, [step.for_each.from_key]);
    for (const v of collectVarRefs(step.feedback_key ? [step.feedback_key] : [])) if (!declaredVars.has(v)) errors.push(`step "${step.id}": feedback_key references undeclared var "{${v}}"`);
    // export-out / trigger-geai / human-input steps don't dispatch an agent offer. Ecosystem steps
    // push to / invoke a GEAI; human-input steps park until the owner answers. They carry no offer to
    // resolve; synthesize a resolved entry from the step's own signals.
    if (step.action && step.action.kind !== 'agent') {
      const a = step.action;
      let deliverableKey: string | undefined;
      if (a.kind === 'extension') {
        // OWN EXTENSION ONLY. A workflow step runs unattended, with no paywall, no contract and no
        // meter — there is no door where a price could be asked — so pointing one at somebody else's
        // extension is an unlimited standing call on their capability, their API keys and their
        // quota. POST /v1/schedules has refused exactly this since it was written
        // (services/schedule/write.ts); the same rule, at the same moment, for the same reason.
        //
        // Refused at SAVE so the author is told while they are writing it rather than at 06:00 in a
        // run log. It is checked again at run time (services/extension/system-run.ts): `installedBy`
        // is decided at install, and a delete-and-reinstall by a different owner outlives this gate.
        // The owner's own first (services/component/address.ts), as the run reads it.
        const ext = await findExtension(storage, a.extension, ownerName, 'manage');
        if (!ext || ext.installedBy !== ownerName) {
          // Same wording either way: which extensions exist is not a stranger's business.
          errors.push(`step "${step.id}": extension "${a.extension}" not found`);
        } else if (!ext.actions.some(act => act.id === a.action)) {
          errors.push(`step "${step.id}": extension "${a.extension}" has no action "${a.action}"`);
        }
        // A step with neither a signal nor a result key would go green on the sandbox merely
        // RETURNING, which is the covering fallback this whole target exists to remove: a producer
        // whose source was empty returns cleanly and the run reports success having produced nothing.
        if (!step.success_signal && !a.result_to_key) {
          errors.push(`step "${step.id}": an extension step needs result_to_key or an explicit success_signal — with neither, the step passes whenever the script returns, whatever it produced`);
        }
        // The result key is the step's deliverable, exactly as answer_to_key is for a human-input
        // step: `fresh` clears it, `skip_done` greens on an existing one, and the synthesized signal
        // below reads it.
        deliverableKey = a.result_to_key;
        for (const v of collectVarRefs([
          ...Object.values(a.input ?? {}).filter((x): x is string => typeof x === 'string'),
          ...(a.result_to_key ? [a.result_to_key] : []),
        ])) {
          if (!declaredVars.has(v)) errors.push(`step "${step.id}": input or result_to_key references undeclared var "{${v}}"`);
        }
      }
      if (a.kind === 'export-out' || a.kind === 'trigger-geai') {
        // OWN CONNECTED APP ONLY. The capability door and a scheduled eco-capability job build the
        // app's address from the caller's own name; a step names the address in full, so it is held
        // to the same: an app of this owner, on this node. Without it a step could push this owner's
        // data to, or invoke a capability of, an app another account connected. Checked here, so at
        // save and again when a run starts.
        const target = parseGEAI(a.geai);
        if (!target || target.owner !== ownerName || target.node !== config.nodeId) {
          errors.push(`step "${step.id}": "${a.geai}" is not an app of this account; an ecosystem step reaches only the owner's own connected apps`);
        }
      }
      if (a.kind === 'datapackage') {
        // `changes` is refused at SAVE as well as at publish. The publish contract requires it, and
        // a workflow that only discovers that at 06:00 has already lost the run it was written for.
        if (!a.name?.trim()) errors.push(`step "${step.id}": a datapackage step needs a package name`);
        if (!a.from_key?.trim()) errors.push(`step "${step.id}": a datapackage step needs from_key — the owner-namespace key an earlier step wrote`);
        if (!a.changes?.trim()) {
          errors.push(`step "${step.id}": a datapackage step needs changes — every version says what moved against the previous one, and a version nobody explained is one a consumer cannot decide about`);
        }
        for (const v of collectVarRefs([a.from_key ?? '', a.changes ?? '', a.name ?? ''])) {
          if (!declaredVars.has(v)) errors.push(`step "${step.id}": references undeclared var "{${v}}"`);
        }
        // Its deliverable is the package, not a memory key, so there is nothing for the default
        // key-signal to read. The step's own outcome is the gate: a publish that refused threw.
      }
      if (a.kind === 'ai') {
        // Same contract as an extension step: name where the answer lands, or bring your own signal.
        // With neither, the only thing left to green on is "the model replied", which is the covering
        // fallback every other kind here exists to remove.
        // A transcribe step (System 2 plan, V5) takes its audio from audio_key and has no prompt.
        if (a.op !== 'transcribe' && !a.prompt && !a.prompt_key) {
          errors.push(`step "${step.id}": an ai step needs prompt or prompt_key`);
        }
        if (!step.success_signal && !a.result_to_key) {
          errors.push(`step "${step.id}": an ai step needs result_to_key or an explicit success_signal — with neither, the step passes whenever the model answers, whatever it said`);
        }
        deliverableKey = a.result_to_key;
        // input_keys is checked with the rest: it is templated at run time exactly as the others
        // are, so an undeclared var there leaves a literal "{name}" in the key, the record is not
        // found, and the step reports the miss into the prompt rather than failing. That is the
        // right run-time behaviour and the wrong place to learn about a typo.
        for (const v of collectVarRefs([a.prompt ?? '', a.prompt_key ?? '', a.result_to_key ?? '', ...(a.input_keys ?? [])])) {
          if (!declaredVars.has(v)) errors.push(`step "${step.id}": references undeclared var "{${v}}"`);
        }
      }
      if (a.kind === 'human-input') {
        // The answer key is the step's deliverable: fresh clears it, skip_done greens on an existing
        // answer without re-asking, signals-only checks it — all via the synthesized success_signal.
        deliverableKey = a.answer_to_key;
        if (step.retry) errors.push(`step "${step.id}": a human-input step cannot declare retry — the timeout policy (on_timeout) owns the fallback`);
        if (a.on_timeout === 'default') {
          if (!a.default_option) errors.push(`step "${step.id}": on_timeout='default' requires default_option`);
          else if (!a.question.options.some(o => o.id === a.default_option)) errors.push(`step "${step.id}": default_option "${a.default_option}" is not one of question.options`);
        }
        if (a.answer_to_key) {
          for (const v of collectVarRefs([a.answer_to_key])) {
            if (!declaredVars.has(v)) errors.push(`step "${step.id}": answer_to_key references undeclared var "{${v}}"`);
          }
        }
      }
      if (a.kind === 'function') { errors.push(...functionStepErrors(step, a, declaredVars)); deliverableKey = a.result_to_key; } // function-step-validation.ts
      // A sub-workflow step hands its child variables templated with this run's (subflow-validation.ts checks the rest).
      if (a.kind === 'workflow') {
        for (const v of collectVarRefs(Object.values(a.vars ?? {}))) if (!declaredVars.has(v)) errors.push(`step "${step.id}": vars references undeclared var "{${v}}"`);
      }
      // Both kinds that name a key where their output lands get the same default gate: the key is
      // non-empty. An explicit success_signal on the step still wins — a producer that wants to
      // assert the SHAPE of what it wrote (json_field, json_schema, count_nonempty) says so.
      const keyDefaultSignal: Signal | undefined =
        a.kind === 'human-input' && a.answer_to_key ? { kind: 'deterministic', key: a.answer_to_key, op: 'nonempty' }
          : a.kind === 'extension' && a.result_to_key ? { kind: 'deterministic', key: a.result_to_key, op: 'nonempty' }
            : (a.kind === 'ai' || a.kind === 'function') && a.result_to_key ? { kind: 'deterministic', key: a.result_to_key, op: 'nonempty' }
              : undefined;
      resolved.push({
        stepId: step.id, agents: [], offerId: '',
        success_signal: step.success_signal ?? keyDefaultSignal,
        required_to_function: step.required_to_function ?? 'none',
        when: step.when,
        deliverableKey,
      });
      const keys = [...collectSignalKeys(step.success_signal), ...collectSignalKeys(step.required_to_function === 'none' ? undefined : step.required_to_function), ...collectSignalKeys(step.when)];
      for (const v of collectVarRefs(keys)) {
        if (!declaredVars.has(v)) errors.push(`step "${step.id}": signal references undeclared var "{${v}}"`);
      }
      name(step.id, [...keys, ...actionKeys(a)]);
      continue;
    }
    // A workspace workflow's agent step may stand without an offer: the offer's checks read the
    // agent's own keyspace, and a workspace workflow's checks read the workspace, so the step
    // carries its own. team-rules.ts has already said what such a step lacks.
    if (where && !step.offer) {
      const agent = typeof step.agent === 'string' ? step.agent : undefined;
      if (!agent || !step.success_signal) continue;
      const own = collectSignalKeys(step.success_signal);
      resolved.push({
        stepId: step.id, agents: [agent], offerId: '',
        success_signal: step.success_signal,
        required_to_function: step.required_to_function ?? 'none',
        when: step.when,
        deliverableKey: own.find(k => !isKeyPattern(k)),
      });
      const keys = [...own, ...collectSignalKeys(step.required_to_function === 'none' ? undefined : step.required_to_function), ...collectSignalKeys(step.when)];
      for (const v of collectVarRefs(keys)) {
        if (!declaredVars.has(v)) errors.push(`step "${step.id}": signal references undeclared var "{${v}}"`);
      }
      name(step.id, keys);
      continue;
    }
    if (!step.agent || !step.offer) {
      errors.push(`step "${step.id}": an agent step requires both "agent" and "offer"`);
      continue;
    }
    // The agent is the doer's: in a workspace workflow the member the step names, else the owner.
    const r = await resolveStep(storage, config, where && step.by?.owner ? step.by.owner : ownerName, step, offerReads);
    if ('error' in r) { errors.push(r.error); continue; }
    resolved.push(r.resolved);
    const keys = [...collectSignalKeys(r.resolved.success_signal), ...collectSignalKeys(r.resolved.required_to_function), ...collectSignalKeys(r.resolved.when)];
    for (const v of collectVarRefs(keys)) {
      if (!declaredVars.has(v)) errors.push(`step "${step.id}": signal references undeclared var "{${v}}"`);
    }
    name(step.id, keys);
  }

  // 5a. Joins over predecessors and fan-outs over a list (fanout-validation.ts).
  errors.push(...fanoutErrors(input, declaredRunVars, resolved, collectSignalKeys));

  // 5b. A workspace workflow stays inside its workspace, and no model judges its checks: the judge
  // spends one account's AI, and a workspace check has no account of its own.
  if (where) {
    errors.push(...teamKeyErrors(named, where));
    if (input.steps.some(s => collectSignalKeysHasLlm(s.success_signal) || collectSignalKeysHasLlm(s.required_to_function) || collectSignalKeysHasLlm(s.when))) {
      errors.push('a workspace workflow\'s checks are deterministic: an llm leaf spends one account\'s AI, and a check belongs to no member. Use an ai step, which names the member whose AI runs it');
    }
  }

  // 6. no step writes, or sends out, a key the node trusts. Judged here on what the templates spell
  // before any variable is known; the engine judges the finished keys again at run start.
  errors.push(...reservedStepKeyErrors(reservedStepKeys(input.steps, resolved, {})));

  return { ok: errors.length === 0, errors, resolved: errors.length === 0 ? resolved : undefined };
}

// ── CRUD ────────────────────────────────────────────────────────────────────────

export async function getWorkflow(storage: Storage, ownerGhii: string, id: string): Promise<WorkflowDef | null> {
  const rec = await storage.getMemory(ownerGhii, defKey(id));
  return rec ? (rec.value as WorkflowDef) : null;
}

export async function listWorkflows(storage: Storage, ownerGhii: string): Promise<WorkflowDef[]> {
  const recs = await storage.listMemory(ownerGhii, { prefix: DEF_LIST_PREFIX });
  return recs.map(r => r.value as WorkflowDef);
}

export interface SaveResult {
  ok: boolean; def?: WorkflowDef; errors?: string[];
  /** Set when the saver lacks a word a step needs (step-authority.ts): the door answers 403. */
  denied?: { needed: string[]; message: string };
  /** Saved, and something in the body did nothing. Every door passes these on to the caller. */
  warnings?: string[];
  /** The version this save wrote (the definition record's version). */
  version?: number;
  /** Not saved: the caller named the version it had read, and the definition is at another one now. */
  conflict?: { currentVersion: number };
  /** Not saved: the id is the installed copy of a workspace workflow, which its workspace changes. */
  teamOwned?: WorkflowScope;
  /** Not saved: a paid loop or fan-out without maxCostUsd, or without the confirmed price (cost-save.ts). */
  costRefusal?: { code: 'COST_CAP_REQUIRED' | 'COST_CONFIRMATION_REQUIRED'; cost: CostView };
  /** Saved: the price of a paid loop or fan-out, and the agent tasks repeated agent steps may give (cost-estimate.ts). */
  cost?: CostView; tasks?: TasksView;
  /** Not saved: a sub-workflow step was refused (subflow-validation.ts), with the status and code the doors answer. */
  refusal?: SubflowRefusal;
  /** Saved: each sub-workflow step's bound version, contract and price, and what the whole tree may do. */
  subflows?: SubflowSaveView[]; tree?: SubflowTreeView;
  /** Saved: the integrity findings (integrity.ts), warnings and errors that do not refuse a save. */
  integrity?: IntegrityFinding[];
}

/**
 * What a save says about costCapMorsels. The field was never read, and it could not have capped a
 * spend if it had been: a morsel paces what agents store and is not money. A caller that set it is
 * told, where they will read it, rather than left believing a cap is in force.
 */
export const COST_CAP_MORSELS_WARNING = 'costCapMorsels does nothing and was not saved, and it is removed in 4.0.0: a morsel paces what '
  + 'agents may store and is not money, so it cannot cap what a run spends. To cap what one run may spend on AI, set maxCostUsd (US dollars per run).';

/** The release from which a save that sets costCapMorsels is refused rather than warned (Core 2026-11 HTTP-08). */
export const COST_CAP_MORSELS_REMOVED_IN = '4.0.0';

/** `mayRead`: the saver's workspace read rule for the integrity check; absent, no workspace's child is read (a personal workflow has none). */
export interface SaveOptions { scope?: WorkflowScope; mayRun?: SubflowSaveArgs['mayRun']; mayRead?: MayRead }

/** A save that passed every check and is not written yet (prepareWorkflowSave). */
export interface PreparedSave {
  ok: true; input: WorkflowDefInput; existing: MemoryRecord | null; warnings: string[];
  guard: Extract<Awaited<ReturnType<typeof costGuardAtSave>>, { ok: true }>;
  sub: Extract<Awaited<ReturnType<typeof checkSubflowsAtSave>>, { ok: true }> | null; integrity: IntegrityFinding[];
}

/**
 * Validate + persist a workflow definition under the owner GHII namespace. `createdBy` records the
 * author (owner GHII or agent GAII) for audit; createdAt is preserved across updates. `caller` is
 * the principal saving it, which answers for what its steps do; every door passes one.
 */
export async function saveWorkflow(
  storage: Storage, config: AimeatConfig, ownerGhii: string, ownerName: string,
  id: string, body: unknown, createdBy: string, caller?: WorkflowCaller,
  /** `expectedVersion`: the version the caller read. Given, a save over another version is refused (0 = it must not exist yet). */
  opts: SaveOptions & { expectedVersion?: number } = {},
): Promise<SaveResult> {
  const prepared = await prepareWorkflowSave(storage, config, ownerGhii, ownerName, id, body, caller, opts);
  return prepared.ok ? writePreparedSave(storage, ownerGhii, id, prepared, createdBy, caller, opts) : prepared;
}

/**
 * Every check of a save, and nothing written. The publish of a workspace workflow asks it before the
 * version becomes the workspace's published one (team-store.ts), and then writes with writePreparedSave.
 */
export async function prepareWorkflowSave(
  storage: Storage, config: AimeatConfig, ownerGhii: string, ownerName: string,
  id: string, body: unknown, caller?: WorkflowCaller, opts: SaveOptions = {},
): Promise<PreparedSave | (SaveResult & { ok: false })> {
  if (!WORKFLOW_ID_RE.test(id)) return { ok: false, errors: [`invalid workflow id "${id}" — use a lowercase slug`] };

  const parsed = WorkflowDefInputSchema.safeParse(body);
  if (!parsed.success) {
    return { ok: false, errors: parsed.error.issues.map(i => `${i.path.join('.')}: ${i.message}`) };
  }
  const input = parsed.data;

  // costCapMorsels: refused from its removal, before anything is read or written; before it, saved
  // without the field, with a warning, and named on the response (HTTP-07, HTTP-08).
  const setsCostCapMorsels = typeof input.costCapMorsels === 'number';
  if (setsCostCapMorsels && removedFrom(COST_CAP_MORSELS_REMOVED_IN)) {
    return { ok: false, errors: [`costCapMorsels: removed in ${COST_CAP_MORSELS_REMOVED_IN}. A morsel is not money and cannot cap what a run spends; set maxCostUsd (US dollars per run).`] };
  }
  if (setsCostCapMorsels) {
    noteDeprecatedUse({
      kind: 'workflow_cost_cap_morsels', removedIn: COST_CAP_MORSELS_REMOVED_IN, successor: 'maxCostUsd',
      notice: 'A workflow save set costCapMorsels, which does nothing and was not saved.',
    });
  }

  // Each step costs the word its own door costs, and the saver answers for it before anything is
  // read or written (step-authority.ts). The owner in person passes. A save is held to the current
  // rules, an update of an older workflow included, and the definition keeps them as `authority`.
  if (caller) {
    const missing = missingStepScopes({ ...input, authority: WORKFLOW_AUTHORITY_VERSION }, caller, 'save');
    if (missing.length > 0) {
      const refusal = stepScopeRefusal(missing);
      return { ok: false, errors: [refusal.message], denied: { needed: refusal.needed, message: refusal.message } };
    }
  }

  // llm leaves require explicit owner approval (consent gate).
  const usesLlm = input.steps.some(s =>
    collectSignalKeysHasLlm(s.success_signal) || collectSignalKeysHasLlm(s.required_to_function) || collectSignalKeysHasLlm(s.when));
  if (usesLlm && !input.llm?.approved) {
    return { ok: false, errors: ['a step uses an `llm` signal leaf — set llm.approved=true to consent to node-LLM use'] };
  }

  const v = await validateWorkflow(storage, config, ownerName, input, opts.scope);
  if (!v.ok) return { ok: false, errors: v.errors };
  // A paid loop or fan-out needs maxCostUsd, and past 20 runs of a paid step a confirmed structure (cost-save.ts);
  // the structure the stored definition confirmed holds for a save that sends none.
  const existing = await storage.getMemory(ownerGhii, defKey(id));
  const prior = existing?.value as WorkflowDef | undefined;
  // Sub-workflow steps: the child, its bound version (written into `input`), its contract, the saver's right to run it, the tree (subflow-validation.ts).
  const validate = validatorOf(storage, config);
  const sub = hasSubflows(input) ? await checkSubflowsAtSave({ storage, config, validate }, {
    at: { holderGhii: ownerGhii, ...(opts.scope ? { where: { organism: opts.scope.organism, ws: opts.scope.ws } } : {}) },
    id: opts.scope?.id ?? id, input, resolved: v.resolved ?? [], prior, caller, mayRun: opts.mayRun, ...(opts.mayRead ? { mayRead: opts.mayRead } : {}), acceptBreaks: input.accept_contract_change === true,
  }) : null;
  if (sub && !sub.ok) return { ok: false, errors: [sub.message], refusal: sub };
  const fnPin = await pinFunctionStepsAtSave(storage, caller?.principal ?? ownerGhii, input.steps, prior?.steps); if (!fnPin.ok) return { ok: false, errors: [fnPin.message] };
  const guard = await costGuardAtSave({ storage, config }, ownerGhii, id, input, v.resolved, prior?.cost_confirmation);
  if (!guard.ok) return { ok: false, errors: [guard.message], costRefusal: { code: guard.code, cost: guard.cost } };
  // The loose ends (integrity-graph.ts): answered as `integrity`; a sub-workflow's missing input or output refuses unless accepted.
  const integ = await integrityAtSave({ storage, config, validate },
    { holderGhii: ownerGhii, ...(opts.scope ? { where: { organism: opts.scope.organism, ws: opts.scope.ws } } : {}) }, opts.scope?.id ?? id, input, v.resolved ?? [], input.accept_contract_change === true,
    opts.mayRead ?? (async () => false));
  if (integ.refusal) return { ok: false, errors: [integ.refusal.message], refusal: integ.refusal };

  // The installed copy of a workspace workflow changes only when its workspace record is published
  // (team-store.ts, which passes the scope). A personal save over it would change what runs for
  // the whole workspace without the workspace's rules.
  if (prior?.scope && !opts.scope) {
    return { ok: false, teamOwned: prior.scope, errors: [`"${id}" is the installed copy of the workspace workflow "${prior.scope.id}". Change it in its workspace: save a draft there and publish it.`] };
  }
  // A scheduled trigger is a schedule: a new time asks what a schedule's time is asked, whether it can be read
  // and has a run (cron-check.ts) and the shortest gap between runs (load-limits.ts), and a new timer counts
  // among the owner's schedules. The time the workflow already has is not asked.
  const priorTrigger = prior?.trigger;
  if (input.trigger.kind === 'schedule' && !(priorTrigger?.kind === 'schedule'
      && priorTrigger.cron === input.trigger.cron && priorTrigger.timezone === input.trigger.timezone)) {
    const bad = cronProblem(input.trigger.cron, input.trigger.timezone);
    if (bad) return { ok: false, errors: [`trigger.cron: ${bad}`] };
    const tooOften = scheduleIntervalRefusal(input.trigger.cron, input.trigger.timezone, config);
    if (tooOften) return { ok: false, errors: [`trigger.cron: ${tooOften.message}`] };
    const tooMany = priorTrigger?.kind === 'schedule' ? null : await scheduleCountRefusal(storage, ownerGhii, config);
    if (tooMany) return { ok: false, errors: [tooMany.message], refusal: { ok: false, ...tooMany } };
  }
  return { ok: true, input, existing, guard, sub, integrity: integ.findings, warnings: setsCostCapMorsels ? [COST_CAP_MORSELS_WARNING] : [] };
}

/** Write a prepared save: the definition record, on the version the caller names when it names one. */
export async function writePreparedSave(
  storage: Storage, ownerGhii: string, id: string, prepared: PreparedSave, createdBy: string, caller: WorkflowCaller | undefined,
  opts: { expectedVersion?: number; scope?: WorkflowScope } = {},
): Promise<SaveResult> {
  const { input, existing, guard, sub, integrity, warnings } = prepared;
  const prior = existing?.value as WorkflowDef | undefined;
  const now = new Date().toISOString();
  const def: WorkflowDef = {
    id,
    title: input.title,
    description: input.description,
    trigger: input.trigger,
    vars: input.vars,
    steps: input.steps,
    on_step_fail: input.on_step_fail,
    notify_on_finish: input.notify_on_finish ?? false,
    resume: input.resume ?? false,
    fresh: input.fresh ?? false,
    skip_done: input.skip_done ?? false,
    parallel: input.parallel ?? false,
    llm: input.llm,
    maxCostUsd: input.maxCostUsd ?? null,
    ...(guard.confirmed ? { cost_confirmation: guard.confirmed } : {}),
    ...(input.on_cost_limit ? { on_cost_limit: input.on_cost_limit } : {}),
    ...(input.on_no_progress ? { on_no_progress: input.on_no_progress } : {}),
    ...(input.loops?.length ? { loops: input.loops } : {}),
    // The save had left it out since L2, so a run read none and its log went with it (fixed with L3).
    ...(typeof input.log_retention_days === 'number' ? { log_retention_days: input.log_retention_days } : {}),
    // The rules this save was checked under; a run and the trigger ask the same (step-authority.ts).
    authority: WORKFLOW_AUTHORITY_VERSION,
    // The principal this save puts in force, which a run the trigger starts answers to
    // (trigger-authority.ts). From the session, never from the body.
    ...(caller ? { savedBy: saverFromCaller(caller, ownerGhii) } : {}),
    // A workspace workflow's owner stays on the definition too, so a restored version names it again.
    ...(opts.scope ? { scope: opts.scope, ...(opts.scope.owner ? { owner: opts.scope.owner } : {}) } : {}),
    createdBy: prior?.createdBy ?? createdBy,
    createdAt: prior?.createdAt ?? now,
    updatedAt: now,
  };

  // The record is trackable: storage archives the version this save replaces, which is what makes
  // an earlier version readable and restorable (def-versions.ts).
  const record = {
    key: defKey(id),
    ownerGaii: ownerGhii,
    value: def,
    visibility: 'private' as const,
    tags: ['workflow'],
    ttlHours: null,
    version: existing ? existing.version + 1 : 1,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
    trackable: true,
  };
  const expected = opts.expectedVersion;
  if (expected === undefined) {
    await storage.setMemory(record);
  } else {
    // The caller says which version it read. Written only on that version, so two editors do not
    // overwrite each other; the refusal says where the definition is now.
    const current = existing?.version ?? 0;
    const landed = expected !== current ? null
      : expected === 0 ? await storage.createMemoryIfAbsent(record) : await storage.setMemoryIfVersion(record, expected);
    if (!landed) {
      const now2 = await storage.getMemory(ownerGhii, defKey(id));
      return { ok: false, errors: [`the workflow is at version ${now2?.version ?? 0}, not ${expected}: read it again and apply the change to that version`], conflict: { currentVersion: now2?.version ?? 0 } };
    }
  }
  if (existing) {
    await storage.pruneMemoryHistory(ownerGhii, defKey(id), DEF_VERSIONS_KEEP)
      .catch((err: unknown) => logger.warn(`saveWorkflow: pruning earlier versions of "${id}" failed: ${err instanceof Error ? err.message : String(err)}`));
  }

  return {
    ok: true, def, version: record.version, ...(warnings.length ? { warnings } : {}),
    ...(guard.cost ? { cost: guard.cost } : {}), ...(guard.tasks ? { tasks: guard.tasks } : {}),
    ...(sub ? { subflows: sub.subflows, tree: sub.tree } : {}), ...(integrity.length ? { integrity } : {}),
  };
}

/** True if any leaf in the signal tree is an `llm` leaf. */
function collectSignalKeysHasLlm(signal: Signal | 'none' | undefined): boolean {
  if (!signal || signal === 'none') return false;
  const walk = (s: Signal): boolean => {
    if ('all' in s) return s.all.some(walk);
    if ('any' in s) return s.any.some(walk);
    if ('when' in s) return walk(s.when) || walk(s.then);
    return 'kind' in s && s.kind === 'llm';
  };
  return walk(signal);
}

export async function deleteWorkflow(storage: Storage, ownerGhii: string, id: string, opts?: { withRuns?: boolean }): Promise<boolean> {
  const existing = await storage.getMemory(ownerGhii, defKey(id));
  if (!existing) return false;
  await storage.deleteMemory(ownerGhii, defKey(id));
  if (opts?.withRuns) {
    // A run in flight is cancelled first, which cancels the sub-workflow runs it started (engine-child.ts): deleted
    // as it was, they would run on outside their root's cost cap (security review of L5, finding 6).
    await nodeContext().workflow?.cancelOpenRuns(ownerGhii, id);
    // The runs, wherever each is: the run table, or a memory key not moved yet (run-store.ts).
    await deleteRunsOf(storage, ownerGhii, id);
    // The summary lines of the runs folded earlier are the same history and go with it.
    await deleteRunSummary(storage, ownerGhii, id);
  }
  return true;
}

/** A signals-only run is a CHECK: it reads memory and dispatches nothing. It is kept, but it is not a run. */
export const isCheckRun = (run: Pick<WorkflowRun, 'mode'>): boolean => run.mode === 'signals-only';

/**
 * The runs of one workflow, newest first. By default the checks (signals-only) are left out: a
 * check reads what is in memory now and dispatches nothing, so it says nothing about whether the
 * workflow produces, and until 2026-08-30 sixty-one of them sat in one production workflow's
 * history and its health beside twenty real runs. `checks: 'include'` returns both, 'only' the checks.
 */
export async function listRuns(
  storage: Storage, ownerGhii: string, id: string,
  opts: { checks?: 'exclude' | 'include' | 'only'; reader?: ContentReader; asOwner?: boolean } = {},
): Promise<WorkflowRun[]> {
  const checks = opts.checks ?? 'exclude';
  // As a door may serve it: an observation of a credential record is redacted (run-redaction.ts).
  const runs = (await listStoredRuns(storage, ownerGhii, id, { checks })).map(r => servedRun(r, opts.asOwner))
    .filter(r => checks === 'include' || (checks === 'only') === isCheckRun(r))
    .sort((a, b) => (b.startedAt ?? '').localeCompare(a.startedAt ?? ''));
  return opts.reader ? withheldFor(storage, opts.reader, ownerGhii, runs) : runs;
}

/**
 * One run. `reader` is given by a caller that serves the run's observed values (the run routes);
 * the engine's own reads of its run state leave it out. `asOwner` is false for a caller that does
 * not read the owner's records as the owner, and then the observed values are withheld.
 */
export async function getRun(
  storage: Storage, ownerGhii: string, id: string, runId: string,
  reader?: ContentReader, opts: { asOwner?: boolean } = {},
): Promise<WorkflowRun | null> {
  const stored = await readRun(storage, ownerGhii, id, runId);
  const run = stored ? servedRun(stored, opts.asOwner) : null;
  return run && reader ? (await withheldFor(storage, reader, ownerGhii, [run]))[0]! : run;
}

// How a stored run is served (servedRun, withheldFor) lives in run-served.ts since 2026-12-23 (max-file-lines).
export { WITHHELD_CLASSIFIED } from './run-served.js';

// The blueprint (buildBlueprint) lives in blueprint.ts since 2026-12-08 (max-file-lines).
