/**
 * @file workflow-schemas.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The shared contract for Agent Workflows — the signal grammar and the workflow
 *   descriptor types. A "signal" is a tree evaluated against owner memory (deterministic-first,
 *   with a sparingly-used node-OpenRouter `llm` leaf); both an agent's offer (success_signal /
 *   required_to_function) and a workflow step build to this same grammar. The deterministic engine
 *   is node-owned; the non-deterministic inspector is crew-owned. See
 *   docs/plans/2026-06-13-agent-workflows-node-plan.md and the crew spec (dev-organism
 *   Development workspace, note doc-mqbukpqskhzq).
 * @structure
 *   - LocalizedStringSchema — string | { [locale]: text }
 *   - SignalSchema / Signal — the recursive signal grammar (deterministic | llm | all | any | when)
 *   - WorkflowVar / WorkflowStep / WorkflowDef / WorkflowRun — descriptor + run-record TS types
 *     (Zod validation for the descriptor is added in Phase 3 with the CRUD routes)
 * @usage import { SignalSchema, type Signal } from '../models/workflow-schemas.js';
 * @version-history
 *   2026-12-30 -- WorkflowRunStep.tasksToEnd (the tasks of a step closed while its agent's computer was away).
 *   2026-12-29 -- WorkflowRunStep.waitingComputer and computerBackAt (a step that waits for its agent's computer).
 *   2026-12-25 — The costCapMorsels comments say what a save does now: it refuses the field.
 *   2026-12-24 -- WorkflowRunStep.heldInputs: the inputs left out because they are held for their content risk marks.
 *   2026-12-23 -- WorkflowRunStep.waitingDoer takes the reasons not-reader and holder-left, and human.notAsked names the
 *     members a question could not be put to (security review portion 40, F-c0afb3d73c and F-37fd79ebfb).
 *   2026-12-23 -- WorkflowRunStep.human.reviews: which content a review question is about (security review
 *     portion 39, F-a9a850d003).
 *   2026-12-19 -- WorkflowRun.opsReported (a failed run's operations event goes out once); the run's event
 *     line, journal mark, step failure and log mark moved to workflow-run-marks.ts and are re-exported here.
 *   v1.0.0 — 2026-06-13 — Initial: signal grammar (shared with offers) + descriptor/run types.
 *   v1.1.0 — 2026-06-13 — Phase 3: Zod for the descriptor (WorkflowDefInputSchema) — CRUD validation.
 *   v1.2.0 — 2026-06-15 — Add WorkflowDef.notify_on_finish (owner opt-in finish notification) +
 *     WorkflowRun.notifiedFinish (fire-once guard).
 *   v1.3.0 — 2026-07-05 — Resume-on-retry: WorkflowRunStep.progress (live fill count for slow-vs-stuck
 *     + dashboard) and WorkflowDef.resume (owner opt-in to gate downstream steps on their own
 *     required_to_function instead of parent success).
 *   v1.4.0 — 2026-07-05 — Re-run freshness: WorkflowDef.fresh (clear a step's outputs before it runs)
 *     + built-in {run}/{date} key-template vars (run-scoped keys, the non-destructive default).
 *   v1.5.0 — 2026-07-06 — WorkflowDef.skip_done: a re-run skips already-satisfied steps (green without
 *     dispatching the crew) and continues from the not-yet-done ones.
 *   v1.6.0 — 2026-07-06 — StepState 'agent-offline': a dispatched step whose agent is unreachable and
 *     produced nothing fails fast (offline grace) with a distinct state, not a slow timed-out.
 *   v1.7.0 — 2026-07-16 — Human-in-the-loop: step action kind 'human-input' (structured question to
 *     the owner, AskUserQuestion-shaped), StepState 'waiting-human', WorkflowRunStep.human (pinned
 *     question + answer), WorkflowHumanAnswerSchema (the answer POST body). The answer is written to
 *     `answer_to_key` so downstream steps gate on it with plain deterministic signals (json_field).
 *   v1.8.0 — 2026-08-15 — TARGET-063 A3: step action kind 'extension' — run one of the owner's own
 *     extension actions on the server, no agent session and no model call. A workflow could reach an
 *     agent, a human and another node's app, and could not reach the deterministic capability sitting
 *     on the same node, even though an HTTP caller could. Completion goes through onPushTerminal, so
 *     the success_signal decides green or red exactly as it does for an ecosystem step.
 *   v1.9.0 — 2026-09-09 — WorkflowDef.parallel: the author says two live runs of this workflow may
 *     overlap, because its keys carry a run-distinguishing var. The engine had refused a second start
 *     for every workflow and answered with the first run's id, bare, so a partner's intake logged a
 *     case as started that never was. Default false keeps the one-run guard; `fresh` beside it is
 *     refused at save. The ai action gains `reasoning`, passed to the provider as given.
 *   v1.10.0 — 2026-09-25 — WorkflowDef.maxCostUsd, a per-run cap on what the run's ai steps spend, in
 *     US dollars; a run that reaches it ends `stopped` with `reason` and `costCap`, and each step keeps
 *     its own `costUsd`. costCapMorsels is accepted and ignored: a morsel paces what agents store and
 *     is not money, and nothing ever read the field.
 *   v1.11.0 — 2026-09-25 — WorkflowDef.savedBy names the principal whose save is in force; a run the
 *     trigger starts answers to it. A run whose saver is gone, or lacks a word the steps need, is
 *     not started: it is recorded with status `refused` and `refusal`, once per episode.
 *   v1.12.0 — 2026-09-25 — WorkflowDef.authority, the rules a save was checked under.
 *   v1.12.1 — 2026-09-26 — costCapMorsels names its removal: 4.0.0.
 *   v1.13.0 — 2026-09-26 — WorkflowRun.signalCostUsd: what the node's model cost judging the run's
 *     `llm` signals, counted toward maxCostUsd (secaudit 2026-09, A6-11). The signal grammar moved
 *     unchanged to workflow-signals.ts and is re-exported here (max-file-lines).
 *   v1.14.0 — 2026-09-26 — Under maxCostUsd an ai step holds what it is expected to cost while it
 *     runs: WorkflowRunStep.estimateUsd and reservedUsd, and costCap.neededUsd on a run stopped by
 *     an estimate (secaudit 2026-09, A6-11).
 *   v1.15.0 — 2026-09-26 — The hold belongs to the model call: WorkflowRunStep.openCalls, one per
 *     attempt with what it holds, in place of the step's reservedUsd (secaudit 2026-09, A6-11).
 *   v1.16.0 — 2026-09-26 — WorkflowRunStep.attemptMaxUsd, the most one attempt cost, which later
 *     estimates read (secaudit 2026-09, A6-11).
 *   v1.16.1 — 2026-09-26 — WorkflowDef.maxCostUsd says a call holds its share until it answers, the
 *     estimate is one attempt, and a step expected to cost more than the cap starts alone
 *     (secaudit 2026-09, A6-11).
 *   v1.16.2 — 2026-09-26 — openCalls marks every call of an ai, extension or datapackage step, and
 *     the watchdog leaves a step whose current call is open to its answer (secaudit 2026-09, R4).
 *   v1.17.0 — 2026-09-28 — System 2 plan, V5: the `ai` step action's type and schema moved unchanged
 *     to workflow-ai-step.ts (max-file-lines), where they gain `op`, `provider`, `audio_key`,
 *     `language` and `size`.
 *   v1.19.0 — 2026-10-08 — The extension step's `input_from`: input fields filled from owner memory
 *     at dispatch, so an extension step can act on an earlier step's deliverable or a person's
 *     answer (aimeat-soc: the response action after the human decision).
 *   v1.18.0 — 2026-10-05 — WorkflowRun.aiCaller: who the run's AI calls run as, decided at its start
 *     (services/workflow/internal/ai-caller.ts; secaudit 2026-10, AI-3).
 *   v1.20.0 — 2026-10-20 — WorkflowRun.principal, the principal the run answers to, asked again before
 *     every dispatch, and refusal.stoppedBefore for a run refused in flight
 *     (services/workflow/internal/dispatch-authority.ts; secaudit 2026-10, v64).
 *   v1.20.1 — 2026-10-27 — Every string field has a length limit from models/input-limits.ts (wish wish-sy-tteiden-validointi-pituusrajat-ja-roskan-torjunta-palveli).
 *   v1.21.0 — 2026-12-05 — WorkflowStep.when (the step is part of the run only when it holds), the
 *     step state `not-taken`, WorkflowRunStep.whenObserved and ResolvedStepSignals.when.
 *   v1.22.0 — 2026-12-05 — Workspace workflows: a step's doer (`by`), a question's `escalate`, `work`
 *     and `about_key`, the node-set `scope` on an installed definition, the step state `waiting-doer`,
 *     and on a run its starter and its event lines.
 *   v1.23.0 — 2026-12-05 — StepDoer and its schema move to workflow-doer.ts (max-file-lines) and a doer may
 *     name a group; a question records its group, a step may wait for reason `group-empty`, and a
 *     workspace workflow names its `owner` (the definition's field and WorkflowScope.owner).
 *   v1.24.0 — 2026-12-05 — WorkflowStepConsentSchema, the body of a member's decision on a step given to them.
 *   v1.25.0 — 2026-12-08 — Workflow pipelines plan, landing L2: WorkflowRunStep.failure (why a step failed),
 *     .model and .provenanceId (what the run log records of the step's answer), WorkflowStep.feedback_key,
 *     WorkflowDef.log_retention_days and WorkflowRun.logged (the run log's mark). WorkflowStepActionSchema
 *     moved to workflow-step-action-schema.ts unchanged (max-file-lines).
 *   v1.26.0 — 2026-12-08 — Workflow pipelines plan, landing L3: WorkflowDef.loops (for and while loops over a
 *     block of steps, models/workflow-loop.ts), WorkflowRun.loops (each loop's round and status),
 *     WorkflowRunStep.previousWrites (what the step wrote in the round before), the human question's `loop`
 *     (a loop's limit question, put on its last step) and the run log mark's `loops`.
 *   v1.27.0 — 2026-12-08 — Workflow pipelines plan, landing L4: WorkflowStep.join (how many predecessors must
 *     produce) and .for_each (a branch per item of a list), models/workflow-fanout.ts; WorkflowRunStep.branches,
 *     .skipReason and openCalls[].branch; the run log mark's per-step `branches`.
 *   v1.28.0 — 2026-12-08 — Workflow pipelines plan, landing L4b (cost guards, models/workflow-cost.ts):
 *     WorkflowDef.cost_confirmation, WorkflowRun.costGuard and .reportedCostUsd, WorkflowRunStep.reportedCostUsd,
 *     the human question's `cost` (the run waits at its cap) and `noProgress`, and the log mark's `cost`;
 *     WorkflowDef.on_cost_limit and .on_no_progress (stop and exit-loop by default; `ask` to wait for a person).
 *   v1.29.0 — 2026-12-09 — Workflow pipelines plan, landing L5 (models/workflow-subflow.ts): the step action
 *     `workflow` (run another workflow at a bound version), WorkflowRunStep.child, WorkflowRun.parent and .treeCost,
 *     and the save's `accept_contract_change`.
 *   v1.30.0 — 2026-12-12 — AI functions phase 2 (models/workflow-function-step.ts): the step action `function`
 *     and WorkflowRun.fnChain.
 *   v1.31.0 — 2026-12-23 — WorkflowRunStep.judged: the verdicts the node's judge gave the step (security review portion 39).
 */
import { z } from 'zod';
import { WorkflowCostConfirmationSchema, ON_COST_LIMIT, ON_NO_PROGRESS, type WorkflowCostConfirmation, type WorkflowRunCostGuard, type WorkflowCostHold } from './workflow-cost.js';
import { SignalSchema, type Signal } from './workflow-signals.js';
import { WorkflowLoopSchema, type WorkflowLoop, type WorkflowRunLoop } from './workflow-loop.js';
import { type WorkflowAiStepAction } from './workflow-ai-step.js';
import { StepDoerSchema, type StepDoer } from './workflow-doer.js';
import { WorkflowStepActionSchema } from './workflow-step-action-schema.js';
import { WorkflowJoinSchema, WorkflowForEachSchema, type WorkflowJoin, type WorkflowForEach, type WorkflowRunBranch } from './workflow-fanout.js';
import type { WorkflowChildAction, WorkflowChildRef, WorkflowRunParent, WorkflowRunTreeCost, WorkflowTreeLedger } from './workflow-subflow.js';
import type { WorkflowFunctionStepAction, WorkflowRunFunctionChain } from './workflow-function-step.js';
import type { WorkflowRunEvent, WorkflowRunJournalMark, WorkflowStepFailure, WorkflowRunLogMark } from './workflow-run-marks.js';

// ── Localized string ─────────────────────────────────────────────────────────
// A plain string, or a { locale: text } map (e.g. { en_US: "…", fi_FI: "…" }).
export const LocalizedStringSchema = z.union([
  z.string().max(2000),
  z.record(z.string().max(20), z.string().max(2000)),
]);
export type LocalizedString = z.infer<typeof LocalizedStringSchema>;

// ── Signal grammar (crew spec §3): in workflow-signals.ts, re-exported here unchanged ─
export { SignalSchema };
export type { DeterministicSignal, LlmSignal, Signal } from './workflow-signals.js';
export type { WorkflowLoop, WorkflowRunLoop } from './workflow-loop.js';
export type { WorkflowJoin, WorkflowForEach, WorkflowRunBranch } from './workflow-fanout.js';
export type { WorkflowChildAction, WorkflowChildRef, WorkflowRunParent, WorkflowRunTreeCost, WorkflowTreeLedger } from './workflow-subflow.js';

// ── Descriptor + run-record types (Zod for WorkflowDef added in Phase 3) ───────
// Stored in owner memory: workflows.def.<id> (descriptor), workflows.run.<id>.<runId> (run).

export interface WorkflowVar {
  name: string;
  type: string;                       // 'date' | 'enum[a,b]' | 'string' | … (validated in Phase 3)
  description: LocalizedString;
  default?: string;                   // engine fills '<run-date>' with the firing date
  example?: string;
}

/**
 * A structured question posed to the owner when a human-input step is reached. Shape is aligned
 * with InteractiveQuestionSchema (message-schemas.ts) / Claude's AskUserQuestion so inbox UIs can
 * render it with the answer UX they already have. `prompt` is {var}-templated at ask time.
 */
export interface WorkflowHumanQuestion {
  header?: string;
  prompt: string;
  options: Array<{ id: string; label: string }>;
  multiSelect?: boolean;
  allowOther?: boolean;
}

export type WorkflowStepAction =
  | { kind: 'agent' }
  /** Run a prompt on the OWNER'S OWN MODEL, in the node, and write the answer to a key; by `op`,
   *  make a picture or a transcript instead. Declared in workflow-ai-step.ts. */
  | WorkflowAiStepAction
  /** Run another workflow, at the version the step is bound to, as this step (workflow-subflow.ts). */
  | WorkflowChildAction
  | WorkflowFunctionStepAction // one AI function by name, its output to a key (workflow-function-step.ts)
  | { kind: 'export-out'; geai: string; capability?: string; from: string }
  | { kind: 'trigger-geai'; geai: string; capability: string; input?: Record<string, unknown> }
  // human-input: park the run (StepState 'waiting-human') until the owner answers via
  // POST /v1/workflows/:id/runs/:runId/steps/:stepId/answer. The answer JSON ({picks, pick, other,
  // answeredAt, by}) is written to `answer_to_key` (templated, keyPrefix-honoring) so downstream
  // steps branch on it with deterministic json_field gates. on_timeout: what the watchdog does when
  // timeout_min (default 1440 = 24h for human steps) elapses unanswered — 'fail' (default, timed-out),
  // 'skip', or 'default' (synthesize the answer `default_option`, by:'timeout-default').
  // reviews_key (TARGET-058): the memory key whose CONTENT this question puts in front of the
  // person. It is the ONE thing in the whole workflow engine that can upgrade a provenance record's
  // humanInvolvement to 'editorial-control', because it is the only place where a named person reads
  // the substance and can reject it. A step that merely asks "publish now?" must not set it —
  // clicking publish is not review, and a false editorial-control claim is worse than none.
  // escalate (a workspace workflow only): when the person the step names has not answered in
  // `after_min` minutes the question goes to `to` as well, once; the step's timeout still ends it.
  // work: what kind of work the question is for the person (choose one, approve, answer in words,
  // do something and say it is done, provide a value); the page and the notification word it by this.
  // about_key: the record the question is about, which the person sees beside the question.
  | {
      kind: 'human-input'; question: WorkflowHumanQuestion; answer_to_key?: string; reviews_key?: string;
      on_timeout?: 'fail' | 'skip' | 'default'; default_option?: string;
      escalate?: { after_min: number; to: StepDoer };
      work?: HumanWorkKind;
      about_key?: string;
    }
  // extension: run one of the OWNER'S OWN extension actions on the server, in the QuickJS sandbox,
  // with no agent session and no model call. It is the deterministic half of a pipeline — fetch,
  // normalise, hash, write a file — next to the agent steps that do the interpreting.
  //
  // Same input as the schedule kind, because it is the same run: services/extension/system-run.ts
  // executes both. `input` is {var}-templated at dispatch, so a step can be parameterised by the
  // run's vars the way a key template is. The step completes through onPushTerminal, which means
  // its success_signal decides green or red exactly as it does for an ecosystem step — a script
  // that returns without producing what the signal names is a RED step, not a quiet pass.
  //
  // OWN EXTENSION ONLY, checked at save AND at run. An unattended call has no paywall, no contract
  // and no meter, so pointing a workflow at somebody else's extension would be an unlimited standing
  // call on their capability, their API keys and their quota — the same reason POST /v1/schedules
  // has refused it since it was written.
  //
  // `result_to_key` IS HOW THE STEP IS GATED, and it is not optional decoration. An extension's own
  // memory lives in the `ext:{name}` namespace, and a workflow's signals read OWNER SCOPE (the owner
  // GHII plus their agents and ecosystem apps — see services/owner-scope/memory.ts). Those two never
  // intersect, so a signal pointed at what the extension wrote for itself can only ever read
  // nothing. The engine therefore writes the action's RETURN VALUE to this key, in the owner's
  // namespace, templated and keyPrefix-honouring — exactly what `answer_to_key` does for a
  // human-input step — and the signal gates on that. A step must declare either this or its own
  // success_signal; with neither, the only thing left to green on is "the script returned", which is
  // the covering fallback this design exists to remove.
  | {
      kind: 'extension'; extension: string; action: string; instance_id?: string;
      input?: Record<string, unknown>; result_to_key?: string;
      /**
       * Input fields filled from the OWNER's memory at dispatch: `{ param: key }` puts the value of
       * that owner-namespace key (templated, sandbox-prefix-honoring) into `input[param]`, over
       * whatever `input` had. This is how a step hands an earlier step's deliverable, or a person's
       * answer, to an extension: the sandbox cannot read the owner's private memory, and `input` is
       * templated with vars only. A missing key arrives as null. The extension is always the
       * owner's own (extension-system-run.ts), so nothing crosses to anybody else.
       */
      input_from?: Record<string, string>;
      /**
       * Call the action repeatedly and merge the pages into one result.
       *
       * WHY A STEP NEEDS THIS. Real registries page. `laake-fi` caps at 500 rows and the set is 718,
       * so a single call answers `truncated: true` and a package built from it silently holds
       * five-sevenths of the data — the exact shape of quiet loss this whole target exists to
       * remove. Without paging the only honest options were to publish a fraction or not to bind
       * the producer at all.
       *
       * The merged value keeps the LAST page's envelope, with `items_at` replaced by every row
       * collected and two fields added: `pagesFetched`, and `complete` — false when the loop stopped
       * at `max_pages` rather than at the end of the data. That flag is the point: "did we get all
       * of it" becomes something a success_signal can assert instead of something nobody checks.
       */
      paging?: {
        /** Input field carrying the offset. It is set on each call, overriding whatever `input` had. */
        offset_param: string;
        /** How many rows a page holds. Also the increment. */
        page_size: number;
        /** Dotted path to a page's rows. */
        items_at: string;
        /** Dotted path to the total the producer reports. Absent means "stop on a short page". */
        total_at?: string;
        /** Hard stop. A producer that never reports completion must not loop forever. */
        max_pages: number;
      };
      /**
       * Call the action once per value and merge the answers — the other shape a real producer has.
       *
       * `kumppani` answers about ONE company per call, so a package covering ten companies is ten
       * calls. Paging varies an offset over one query; this varies a parameter over a list. Both
       * merge `items_at`, and both add `complete` so "did every call land" is assertable rather than
       * assumed.
       *
       * A call that fails fails the STEP, exactly as a page does. Ten companies of which one could
       * not be read is not a package about ten companies, and quietly publishing nine is the shape
       * of loss this design refuses.
       */
      for_each?: {
        /** The values to iterate. Each is templated, so `{var}` works. */
        values: string[];
        /** Input field each value is set on. */
        param: string;
        /** Dotted path to the rows in ONE answer. */
        items_at: string;
      };
    }
  // Publish one version of a data package from what an earlier step produced.
  //
  // WHY THIS IS A STEP KIND AND NOT AN EXTENSION. The binding a repeating package needs is "call the
  // producer, then publish what it returned", and the two halves cannot be joined any other way. An
  // extension step already writes its return value to `result_to_key` in the OWNER'S namespace, as a
  // PRIVATE record — which is right, since an intermediate result is not something to publish. But
  // that is also exactly what the sandbox cannot read: `ctx.memory.get` reads `ext:{name}`, and
  // `ctx.memory.getPublic` returns only public records. So a publisher EXTENSION could never see the
  // rows, and the alternatives are worse: widening the sandbox to read an owner's private keys, or
  // making intermediate results public. The engine already runs as the owner and already reads that
  // key, so the join belongs here.
  //
  // `rows_at` is a dotted path INTO the step's result, because a producer answers with an envelope
  // (`{ ok, total, results }`) far more often than with a bare array. Naming the path is how a
  // workflow says which part of the answer is the table.
  | {
      kind: 'datapackage';
      /** Package name — becomes part of the permanent address, so it is not a sentence. */
      name: string;
      /** Owner-namespace key an earlier step wrote (templated, keyPrefix honoured). */
      from_key: string;
      /** Dotted path to the rows inside that value. Omit when the value IS the array. */
      rows_at?: string;
      /**
       * Column name → dotted path INSIDE each row. Omit to publish the rows as they are.
       *
       * WHY A STEP NEEDS THIS AT ALL. A Table Schema describes scalars, and a real producer answers
       * with nested objects: `buyer: { name, businessId }`, `detail: { cpvLabel, lotCount }`, an
       * array of codes. Publishing those rows unchanged means either a schema that cannot describe
       * them or a quality gate that refuses every row — the first production run of this binding
       * refused 200 row problems for exactly that reason, which is the gate working and the step
       * being unable to do the one thing the data needed.
       *
       * It is a MAPPING rather than a script on purpose. Flattening is the transformation these
       * producers actually need, it is declarative, and it is recorded in the descriptor as one; a
       * scripting language in a workflow descriptor would be a sandbox with no boundary and no
       * provenance.
       *
       * A path that is missing yields null rather than dropping the column, so a row that lost a
       * field is visible as a gap instead of silently changing the table's shape. An ARRAY at the
       * end of a path is joined with a semicolon: a notice can carry several codes, and one column
       * that says so beats a column that keeps the first.
       */
      columns?: Record<string, string>;
      /**
       * Several lists in one answer, published as ONE table with a discriminator.
       *
       * `aiuutiset` answers with `topics`, `actors` and `sources` — three lists with the same
       * numbers and a differently-named label in each. Three near-identical packages would be worse
       * than one table with a `kind` column, and `rows_at` names exactly one path, so without this
       * a producer like that could only ever publish a third of what it knows.
       *
       * Each source gets its own `columns` (that is what reconciles `topic` / `actor` / `source`
       * into one `name`) and its own `set` of constant columns (that is the discriminator). When
       * `union` is present, the step's top-level `rows_at` and `columns` are not used.
       */
      union?: Array<{
        rows_at: string;
        columns?: Record<string, string>;
        /** Constant columns added to every row from this source — the discriminator lives here. */
        set?: Record<string, string>;
      }>;
      /**
       * The Table Schema this package's rows must satisfy. Omitting it INFERS from the rows, and for
       * a repeating producer that is the wrong default even though it is the convenient one:
       * inference widens to fit whatever arrived, so a run where the upstream sent a word instead of
       * a number produces a version whose column is quietly a string, and every consumer's join
       * against it stops matching without an error anywhere. Declare it, and the same run is refused
       * with the row and the field named, and the package stands on its previous version.
       *
       * Shape-checked by the publish service, which owns that contract. Typing it loosely here is
       * deliberate: two definitions of a Table Schema in two files is how they drift apart.
       */
      schema?: { fields: Array<{ name: string; type: string }> };
      /** REQUIRED by the publish contract: what moved against the previous version and why. */
      changes: string;
      title?: string;
      description?: string;
      resource?: string;
      provenance?: Record<string, unknown>;
      retention_policy?: { keep: number; unit: string };
    };

export type { StepDoer } from './workflow-doer.js';

/** What a question asks of the person, in the words the page uses for it. */
export type HumanWorkKind = 'choose' | 'approve' | 'answer' | 'do' | 'provide';

/**
 * Where a workspace workflow belongs. The node sets it when a workspace record of the workflow is
 * published (services/workflow/team-store.ts); no save takes it from a request. `id` is the
 * workflow's id in the workspace, `version` the published version of that record, `publishedBy`
 * the member whose engine keyspace holds the installed definition and its runs, `owner` the member
 * named the workflow's owner (an account name: told when a step waits, and may publish the next version).
 */
export interface WorkflowScope { organism: string; ws: string; id: string; version: number; publishedBy: string; owner?: string }

export type { WorkflowRunEvent, WorkflowRunJournalMark, WorkflowStepFailure, WorkflowRunLogMark } from './workflow-run-marks.js';

export interface WorkflowStep {
  id: string;                         // stable; marks "what happened where" per run
  agent?: string | string[];         // a list = parallel fan within one step (agent steps only)
  offer?: string;                     // inherit success_signal + required_to_function from this offer (agent steps only)
  after?: string[];                   // DAG deps; same `after` + no mutual dep = parallel
  description: LocalizedString;
  required_to_function?: Signal | 'none'; // INPUT gate (consumer-owned); 'none' = no memory input
  success_signal?: Signal;            // OUTPUT check (producer-owned); inherited from offer if omitted
  /**
   * The step is part of this run only when this holds. It is evaluated when the step's turn comes,
   * before the input gate. When it does not hold the step ends `not-taken`, which is no failure:
   * a branch a person's answer did not choose. A missing INPUT is `required_to_function`'s business
   * and stays a failure.
   */
  when?: Signal;
  /** The doer, in a workspace workflow only; a personal workflow's steps are the owner's own. */
  by?: StepDoer;
  retry?: { max: number; backoff_min: number };
  /** A key template naming a record of feedback for the step's next attempt; its agent task names it as data, never as instructions. */
  feedback_key?: string;
  /** Max minutes to WAIT for this step's success signal before declaring it timed-out. A step may
   *  legitimately run for many minutes; this only bounds how long we wait for its output. Default 60. */
  timeout_min?: number;
  /** Absent ⇒ default agent-dispatch. export-out/trigger-geai push to / invoke a GEAI over the tunnel. */
  action?: WorkflowStepAction;
  /** How many `after` predecessors must produce before the step starts (models/workflow-fanout.ts); absent: all. */
  join?: WorkflowJoin;
  /** Run this agent or ai step once per item of a list (models/workflow-fanout.ts). */
  for_each?: WorkflowForEach;
}

export type WorkflowTrigger =
  | { kind: 'schedule'; cron: string; timezone?: string }
  | { kind: 'manual' }
  // `workspace.rows` fires once per append call to a row space the workflow's owner may read;
  // `match` names it with globs: `organism` and `workspace` (both required), `space` (optional).
  // `coalesce`: the events that arrive while a run is in flight start ONE more run when it ends,
  // instead of starting nothing (services/workflow/internal/engine-coalesce.ts).
  | { kind: 'event'; on: 'memory.write' | 'offer.ordered' | 'workspace.rows'; match: Record<string, string>; coalesce?: boolean }
  // Fires when a bound ecosystem app (GEAI) emits an inbound event. `app` is the bound app name
  // (e.g. 'zendesk'), `on` the inbound event name (e.g. 'ticket.resolved'). `version` pins the
  // event's MAJOR version — the trigger is fail-safe (does NOT fire) on a major mismatch.
  | { kind: 'ecosystem.event'; app: string; on: string; version: number; match?: Record<string, string>; coalesce?: boolean };

/**
 * The principal whose save of a workflow is in force. `id` is how it is found again: the owner's GHII,
 * an agent's GAII (a scoped access token's too), an ecosystem app's GEAI, or a hosted app's grant id.
 */
export interface WorkflowSaver {
  kind: 'owner' | 'agent' | 'ecosystem' | 'app';
  id: string; scopes?: string[]; // kind owner: an AI function in its owner's name, with only these words; absent, the owner in person
}

export interface WorkflowDef {
  id: string;
  title: LocalizedString;
  description: LocalizedString;
  trigger: WorkflowTrigger;
  vars: WorkflowVar[];
  steps: WorkflowStep[];
  on_step_fail: 'inspect';
  /** Owner opt-in: when a (full-live) run reaches a terminal state — done / partial / cancelled —
   *  drop a finish notification (in-app inbox + email when configured) summarizing outcome + a
   *  per-step log. Default false (no finish notification). */
  notify_on_finish?: boolean;
  /**
   * Owner opt-in (default false): re-evaluate the DAG against reality instead of restart-and-skip.
   * When true, a downstream step gates on its OWN `required_to_function` (evaluated against current
   * memory) rather than requiring every `after` dependency to have succeeded — so `after` becomes
   * ordering and the input gate becomes the real gate. A dependent whose input is genuinely present
   * runs even if a parent step timed out / went red; a dependent whose input is missing goes
   * input-red (never blanket-skipped). Safe only when crew stages are idempotent (a re-run fills
   * absent keys, never rewrites). The watchdog's re-check-before-failing + sliding no-progress
   * timeout are ALWAYS on and need no flag — `resume` gates only the downstream decoupling.
   */
  resume?: boolean;
  /**
   * Owner opt-in (default false): at RUN START (before any step dispatches), DELETE every key the
   * workflow produces — the union of each step's success_signal output keys (minus keys it also reads
   * as input) + deliverable keys — so an idempotent skip-existing crew regenerates them from empty
   * instead of finding a prior run's output already present (which would false-green the step and
   * waste a no-op crew pass). Cleared ONCE up front (not per-step) so parallel steps sharing an output
   * namespace can't wipe each other's fresh output; pure external inputs (produced by no step) are
   * kept. Each delete answers to a permission (services/workflow/internal/fresh-clear.ts): a key a step writes goes with
   * the right to write it, any other key asks memory:delete, and what is deleted goes to the bin.
   * Use when a workflow deliberately writes to the SAME (non-run-scoped) keys every run and wants
   * each run to overwrite. DESTRUCTIVE by design — discards the previous run's deliverables. The
   * non-destructive alternative is per-run keys via the built-in `{run}`/`{date}` vars (see engine
   * resolveVars), which keeps history. Orthogonal to `resume`.
   */
  fresh?: boolean;
  /**
   * Owner opt-in (default false): before dispatching a ready step, check its success_signal against
   * current memory; if the deliverable is ALREADY present, mark the step green WITHOUT dispatching the
   * crew. So a re-run continues from the not-yet-done steps instead of re-invoking crews for work that
   * is already complete — and re-running a single step = delete its output key(s) + run (every other
   * step skips, only the cleared one + its dependents re-run). Safe only when a present deliverable
   * genuinely means "done" (idempotent producers); a workflow whose crew is meant to OVERWRITE stable
   * keys each run should NOT set this (it would skip the refresh) — use `fresh` instead. Mutually
   * moot with `fresh` (fresh clears outputs at run start, so nothing is ever already-done). Orthogonal
   * to `resume`.
   */
  skip_done?: boolean;
  /**
   * Owner opt-in (default false): two or more live runs of this workflow may be in flight at once.
   * The default refuses a second start while one is running and answers `skipped: true` with the
   * running run's id, because the steps write to templated keys and two runs of a definition whose
   * keys carry nothing run-specific would write over each other. Set this when the keys DO
   * distinguish runs — a case reference passed in `vars`, or the built-in `{run}` — and a queue of
   * intakes should not wait on one another. Refused beside `fresh`: fresh wipes the produced keys
   * at run start, which would take the other run's work with it.
   */
  parallel?: boolean;
  llm?: { approved: boolean };        // owner consent to use the node OpenRouter for `llm` leaves
  /**
   * The most one run may spend on the owner's AI, in US dollars: through its ai steps, and through the
   * node's model judging its `llm` signals. The engine adds up what each call cost, as the node
   * recorded it. Before an ai step's model call starts, the engine sets aside what one attempt of the
   * step is expected to cost (its `estimateUsd`, else an equal share of the cap nobody holds, split
   * across the ai steps not yet started), and the call starts only when what the run has spent, what
   * its open calls hold and that estimate stay within this. So ai steps that fit together still start
   * together. A call holds its share until it answers, even when its step was moved on meanwhile (a
   * timeout, a retry, a cancel), and a retry's call beside one still open holds its own. A step that does not fit waits while a call is open; with none open, the run
   * ends `stopped`, with the cap, the spend and the step's estimate in `costCap` and in words in
   * `reason`. A step expected to cost more than this whole amount starts alone, when no call is open
   * and the run has spent less than this, and what it really cost counts as usual. A call already
   * started finishes. A step that costs more than its estimate takes the run past this by the
   * difference. Once the spend has reached this the judge is not asked, and its leaf passes as it does
   * when the judge is unavailable. Absent or null: no cap. The owner's daily AI budget bounds every AI
   * call as well, whatever this says.
   */
  maxCostUsd?: number | null;
  /**
   * Removed in 4.0.0: a save that sets it is refused, naming maxCostUsd (services/workflow/store.ts).
   * Nothing reads it: a morsel paces what agents store, is not money and cannot cap a spend.
   * Definitions saved before 2026-09-25 may still carry it.
   */
  costCapMorsels?: number | null;
  /** The confirmation of the worst case, needed when a paid step may run more than 20 times (models/workflow-cost.ts). */
  cost_confirmation?: WorkflowCostConfirmation;
  /** At the cost cap a run with a paid loop or fan-out ends `stopped` (default) or, with `ask`, pauses and asks its holder. */
  on_cost_limit?: 'stop' | 'ask';
  /** After a paid loop's round with no progress the loop ends and the run goes on (default) or, with `ask`, it pauses and asks. */
  on_no_progress?: 'exit-loop' | 'ask';
  /** Days a run's log outlives a run that retention folded or dropped, counted from the run's end (1..3650). Absent: the log goes with the run. */
  log_retention_days?: number;
  /**
   * Who saved this definition last, set by the save itself and never read from the body. A run the
   * workflow's own trigger starts has nobody at the screen, so it answers to this principal: it must
   * still exist and still hold the words the steps need (services/workflow-authority/trigger-authority.ts).
   * The owner in person is `owner` and is not checked. Absent on a definition saved before
   * 2026-09-25; the trigger then asks `createdBy`, its first author.
   */
  savedBy?: WorkflowSaver;
  /**
   * The rules the save was checked under (step-authority.ts WORKFLOW_AUTHORITY_VERSION). 2 asks
   * work:request for an agent step; absent is 1, a save before 2026-09-25, whose agent steps stay free.
   */
  authority?: number;
  /** Set by the node on a workspace workflow's installed definition; absent on a personal one. */
  scope?: WorkflowScope; owner?: string;
  /** Loops over blocks of steps (models/workflow-loop.ts); absent: no step runs twice. */
  loops?: WorkflowLoop[];
  createdBy: string;                 // GAII/GHII of the author (audit)
  createdAt: string;
  updatedAt: string;
}

export type StepState =
  | 'pending' | 'input-red' | 'dispatched' | 'green' | 'output-red' | 'timed-out' | 'skipped'
  // agent-offline: the step's agent was unreachable (no working webhook, no live connector socket
  // and a stale lastSeen) and produced nothing within the offline grace — a connectivity failure,
  // distinct from a productive-but-slow timed-out. Terminal + counts as a failure (partial run).
  | 'agent-offline'
  // waiting-human: a human-input step has asked its question and the run is parked until the owner
  // answers (or the timeout policy fires). Non-terminal — the run stays 'waiting-step'.
  | 'waiting-human'
  // not-taken: the step's `when` did not hold, or every step it comes after was not taken. Terminal
  // and no failure: a run whose other steps are green ends done. `skipped` stays what it was, a step
  // that did not run because a step before it failed.
  | 'not-taken'
  // waiting-doer: a step of a workspace workflow whose doer may not do it now (the member has not
  // allowed it, declined, withdrew, or left the organism). Non-terminal: the run stays
  // 'waiting-step', the other steps go on, and the step starts when a doer may do it.
  | 'waiting-doer';

export interface WorkflowRunStep {
  state: StepState;
  attempt: number;
  taskIds?: string[];
  inputObserved?: unknown;
  outputObserved?: unknown;
  /** What the step's `when` saw when it did not hold (state `not-taken`). */
  whenObserved?: unknown;
  reads: string[];
  writes: string[];
  startedAt?: string;
  endedAt?: string;
  /** Retry backoff: the engine won't (re-)dispatch this pending step before this ISO time. */
  notBefore?: string;
  /**
   * Live fill progress for a dispatched step, sampled by the watchdog each sweep from the success
   * signal's observed count (count_nonempty leaves summed). Drives slow-vs-stuck: while `count` keeps
   * increasing the step is in-progress (its no-progress deadline slides to `lastProgressAt +
   * timeout_min`); it only times out after `timeout_min` with `increasing:false`. Absent for signals
   * with no countable leaf (exists/json_*) — those recover on the plain re-check but never extend.
   * Also surfaced to the dashboard as "leaves N/M, still increasing".
   */
  progress?: { count: number; min: number; increasing: boolean; lastProgressAt: string };
  /**
   * Human-input bookkeeping. `question` is the {var}-TEMPLATED snapshot pinned at ask time (same
   * pinning philosophy as `resolved` — editing the def mid-run can't change what was asked). The
   * answer keeps both `picks` (array) and flat `pick` (first pick) so a downstream json_field gate
   * needs no array indexing: `{op:'json_field', path:'pick', equals:'approve'}`.
   */
  human?: {
    question: WorkflowHumanQuestion;
    askedAt: string;
    answeredAt?: string;
    answer?: { picks: string[]; pick: string; other?: string; by: string };
    /** A workspace workflow's question: the account names that may answer it now. */
    to?: string[];
    /** The role or the group (its id) the question was put to, when the step names one. */
    role?: 'admin' | 'member'; group?: string;
    /** Members the step names who are not asked, because they do not read the workspace. */
    notAsked?: string[];
    /** When the question also went to the step's `escalate.to`, and who it was first put to. */
    escalatedAt?: string;
    escalatedFrom?: string[];
    /** Asked again after the earlier answer could not be written: why, as `CODE: message`. */
    previousFailure?: string;
    /** The record the question is about (`reviews_key`), its content as a hash when asked, and that it was not marked reviewed (review-ask.ts). */
    reviews?: { key: string; hash: string | null; notMarked?: 'changed' };
    /** Set on a loop's limit question, put on the loop's last step: the loop's id (engine-loops.ts). */
    loop?: string;
    /** A loop's question when a round produced what the round before did (loop-progress.ts). */
    noProgress?: boolean;
    /** The question when the run reached its cost cap: raise it or stop (cost-guards.ts). */
    cost?: WorkflowCostHold;
  };
  /** What the step's agents reported their work cost, in US dollars, as reported; never counted toward maxCostUsd. */
  reportedCostUsd?: number;
  /** The model the node's own call of this step resolved to, kept across a loop's rounds; a later run's estimate reads only a run on the same model. */
  callModel?: string;
  /** The keys the step wrote in the round before, when a loop ran its block again (engine-loops.ts). */
  previousWrites?: string[];
  /** The input keys whose records the model did not get, because they are held for their content risk marks (ai-inputs/inputs.ts). */
  heldInputs?: string[];
  /**
   * Added to the attempt to name a call (run-cost.ts callIdOf), set when the step was reset (a loop's next
   * round, a rerun) while a call of before was still open, so the ids never repeat.
   */
  callBase?: number;
  /** A workspace workflow's step: the member it was given to (and that member's agent, for an agent step). */
  doer?: { owner: string; agent?: string };
  /** Why the step waits for a doer, since when, and which member's answer it waits for. */
  waitingDoer?: { reason: 'not-allowed' | 'declined' | 'withdrawn' | 'expired' | 'changed' | 'not-member' | 'not-reader' | 'nobody' | 'group-empty' | 'holder-left' | 'daily-limit'; owner?: string; group?: string; since: string };
  /** A dispatched agent step whose agent's computer is away: since when it waits (computer-wait.ts). A workspace workflow's run is served without the time. */
  waitingComputer?: { since?: string };
  /** When the agent was reachable again after such a wait: the step's time limit counts from here. */
  computerBackAt?: string;
  /** From when the hours of the wait count: the start of the attempt that first waited, kept across retries until the agent is reachable. */
  computerWaitFrom?: string;
  /** The tasks of a step that was closed while it waited for its agent's computer: the run's next save ends them and takes this away (computer-wait.ts endClosedTasks). */
  tasksToEnd?: string[];
  /** The step's starts are counted on its member's daily limit and it is not dispatched yet (team-daily-limit.ts). */
  startCounted?: boolean;
  /**
   * What this step's own model calls cost, in US dollars, as the node recorded them: an ai step's
   * completions, a retry's added on, and a call that answered after the step was moved on. The run's
   * cost cap (WorkflowDef.maxCostUsd) adds these up.
   */
  costUsd?: number;
  /**
   * The most one attempt of this ai step cost, in US dollars: one model call with its re-asks for
   * JSON. Later runs read their estimate from it, so a step that retried is expected to cost one
   * attempt, not all of them.
   */
  attemptMaxUsd?: number;
  /**
   * Under a cost cap: what one attempt of this ai step is expected to cost, in US dollars, set when the
   * run starts. It is the most one attempt cost in the workflow's last ten finished runs that ran the
   * step with the same action. Absent when there is no such run.
   */
  estimateUsd?: number;
  /**
   * The calls of this ai, extension or datapackage step that have started and not yet answered, one
   * per attempt. `reservedUsd` is what the engine set aside for the call from the cost cap before it
   * started (for an ai step under a cap, the step's `estimateUsd`, else its share of the cap nobody
   * held; 0 for any other call). A call keeps its mark and its hold until it answers, whatever became
   * of the step meanwhile (a timeout, a retry, a cancel), because it runs on and is paid for; `costUsd`
   * then says what it cost. While the call of the current attempt is open, the watchdog does not end
   * the step by its output. A restart clears the marks of a run still in flight.
   */
  openCalls?: Array<{ attempt: number; reservedUsd: number; branch?: number }>;
  /** A fan-out step's branches, one per item of its list, read when it was dispatched (engine-fanout.ts). */
  branches?: WorkflowRunBranch[];
  /** Why a `skipped` step was skipped when it is no failure: `empty-list` or `join-cancelled` (workflow-fanout.ts SETTLED_SKIPS). */
  skipReason?: string;
  /** Why the step failed, or why its last attempt failed when it runs again (services/workflow/internal/step-outcome.ts). */
  failure?: WorkflowStepFailure;
  /** A sub-workflow step: the child run of its current attempt (services/workflow/internal/engine-child.ts). */
  child?: WorkflowChildRef;
  /**
   * In a run whose cap is never passed (a paid loop or fan-out, or a tree of sub-workflows): the most the step's next
   * attempt can cost while no price of it is known, and the output tokens its calls are sent with (call-bound.ts).
   */
  upperBoundUsd?: number;
  boundTokens?: number;
  /**
   * What the node's judge said of this step's `llm` checks, yes or no, by a digest of the question, the record and
   * how the record stood. The same question of an unchanged record is not asked, nor paid for, again (engine-observe.ts).
   */
  judged?: Record<string, boolean>;
  /** The model that answered: from the node's own call (an ai step), or as the agent reported it (an agent step). */
  model?: { model?: string; provider?: string; source: 'call' | 'reported' };
  /** The AI provenance record of the step's output, when its call minted one. */
  provenanceId?: string;
}

/**
 * The effective signals for a step, resolved from its offer AT START TIME and pinned into the run.
 * The engine evaluates against THIS, never re-resolving against current offers mid-run — so editing
 * or deleting an offer while a run is in flight can't silently turn a step's check into a false pass.
 */
export interface ResolvedStepSignals {
  stepId: string;
  agents: string[];
  offerId: string;
  success_signal?: Signal;
  required_to_function?: Signal | 'none';
  /** The step's own `when`, pinned with the other signals. */
  when?: Signal;
  deliverableKey?: string;
}

export interface WorkflowRun {
  runId: string;
  workflowId: string;
  defSnapshot: WorkflowDef;           // pin the def at run time (interpretable after the def changes)
  /** The version of the definition the run was started with, when the definition had one. */
  defVersion?: number;
  resolved: ResolvedStepSignals[];    // pin the offer-resolved signals at run time (no mid-run re-resolution)
  vars: Record<string, string>;
  mode: 'full-live' | 'full-sandbox' | 'signals-only';
  keyPrefix?: string;                 // 'wf-test.<runId>.' in sandbox mode; '' otherwise
  /**
   * `stopped`: the node ended the run at its cost cap (see `costCap` and `reason`). `refused`: the
   * trigger's start found the saver gone or short of a word, so nothing ran (see `refusal`).
   */
  status: 'running' | 'waiting-step' | 'red' | 'partial' | 'done' | 'cancelled' | 'stopped' | 'refused';
  /** Why the node ended the run itself, or did not start it, in words. */
  reason?: string;
  /**
   * Set on a `stopped` run: the cap, what the run had spent on AI, and the ai step that did not start.
   * `neededUsd` is that step's estimate, present when the run had not spent the cap and the estimate
   * did not fit in what was left.
   */
  costCap?: { capUsd: number; spentUsd: number; stoppedBefore: string; neededUsd?: number };
  /**
   * What the node's model cost judging this run's `llm` signals, in US dollars, as the node recorded
   * it. It counts toward maxCostUsd beside the steps' own `costUsd` (services/workflow/run-cost.ts).
   */
  signalCostUsd?: number;
  /** The cost guards of a run with a paid loop or fan-out: the 80 % notice and the raises of the cap (cost-guards.ts). */
  costGuard?: WorkflowRunCostGuard;
  /** What the run's agents reported their work cost, in US dollars; the node did not measure it and does not count it toward maxCostUsd. */
  reportedCostUsd?: number;
  /**
   * Set on a `refused` run. One record stands for every refused start until the workflow runs again:
   * `attempts` counts them. `missing` names the words the saver lacks (empty when it is `gone`), and
   * `ranAsOwner` is the run the owner started from it with their own authority.
   */
  refusal?: {
    saver: WorkflowSaver; saverName: string; missing: string[]; gone: boolean;
    attempts: number; lastAttemptAt: string;
    ranAsOwner?: { runId: string; at: string };
    /** Set when the run had started and was refused in flight: the step that was not dispatched. */
    stoppedBefore?: string;
  };
  /**
   * The principal the run answers to, asked again before every step is dispatched: the principal that
   * started it, or for a trigger's run the workflow's saver. Absent on a run started before
   * 2026-10-20, whose saver stands in (services/workflow/internal/dispatch-authority.ts).
   */
  principal?: WorkflowSaver;
  steps: Record<string, WorkflowRunStep>;
  /**
   * Who the run's AI calls run as (services/workflow/internal/ai-caller.ts), decided when it starts: the
   * principal that started it, or for a trigger's run the workflow's saver. Absent on a run started
   * before 2026-10-05, whose saver stands in.
   */
  aiCaller?: { caller: 'owner' | 'chat' | 'agent' | 'app'; agent?: string; verifiedApp?: string };
  /** Inspector tasks dispatched on RED steps (best-effort enrichment; the owner push is guaranteed). */
  inspections?: Array<{ stepId: string; taskId: string; reason: string; at: string }>;
  /** Set once the finish notification (notify_on_finish) has been sent, so it fires exactly once even
   *  if the run is re-persisted (retries, restart re-sync). */
  notifiedFinish?: boolean;
  /** Set once the run's failure went out as an operations event (services/node-admin/ops-events.ts),
   *  so it is sent once however often the ended run is saved again. */
  opsReported?: boolean;
  /**
   * Each time the run was continued from a failed step (services/workflow/internal/engine-rerun.ts): the
   * step, when, who asked, and the steps that went back to pending with it.
   */
  reruns?: Array<{ stepId: string; at: string; by: string; reset: string[] }>;
  /** A workspace workflow's run: the member who started it by hand; absent when a trigger did. */
  startedBy?: string;
  /** A workspace workflow's run: what happened, oldest first, at most 200 lines (services/workflow/internal/team-run.ts). */
  events?: WorkflowRunEvent[];
  /** A workspace workflow's run: what the event lines have already said of the run and of each step, so the next save adds only what changed. */
  journaled?: WorkflowRunJournalMark;
  /** What the run's log has said so far (services/workflow/internal/run-log.ts), so the next save adds only what changed. */
  logged?: WorkflowRunLogMark;
  /** Each loop of the definition: its round and status (services/workflow/internal/engine-loops.ts). */
  loops?: Record<string, WorkflowRunLoop>;
  /** A child run: the run and step that started it, and its tree's root (services/workflow/internal/engine-child.ts). */
  parent?: WorkflowRunParent;
  /** A run in a tree of sub-workflows: what the rest of the tree spent and holds, and the root's cap (run-cost.ts). */
  treeCost?: WorkflowRunTreeCost;
  fnChain?: WorkflowRunFunctionChain; // a run an AI function's workflow body started: its chain (services/ai-functions/chain.ts)
  /** The root run of a tree: the tree's spend record, written only by tree-ledger.ts with compare-and-set. */
  treeLedger?: WorkflowTreeLedger;
  startedAt: string;
  endedAt?: string;
}

// ── Zod for the descriptor (Phase 3 — CRUD validation) ─────────────────────────
// The PUT body shape: server-managed fields (id from the URL, createdBy + timestamps) are added by
// the store, not accepted from the client.

const RetrySchema = z.object({
  max: z.number().int().min(0).max(10),
  backoff_min: z.number().min(0).max(1440),
});

const WorkflowVarSchema = z.object({
  name: z.string().min(1).max(80).regex(/^[a-zA-Z0-9_]+$/, 'var name must be [a-zA-Z0-9_]'),
  type: z.string().min(1).max(40),
  description: LocalizedStringSchema,
  default: z.string().max(500).optional(),
  example: z.string().max(500).optional(),
});

// A step's action: workflow-step-action-schema.ts (moved unchanged, max-file-lines).
const WorkflowStepSchema = z.object({
  id: z.string().min(1).max(100),
  // agent/offer are required for the default agent step but absent for export-out/trigger-geai.
  agent: z.union([z.string().min(1).max(100), z.array(z.string().min(1).max(100)).min(1).max(20)]).optional(),
  offer: z.string().min(1).max(100).optional(),
  after: z.array(z.string().min(1).max(100)).max(50).optional(),
  description: LocalizedStringSchema,
  required_to_function: z.union([SignalSchema, z.literal('none')]).optional(),
  success_signal: SignalSchema.optional(),
  when: SignalSchema.optional(),
  by: StepDoerSchema.optional(),
  retry: RetrySchema.optional(),
  timeout_min: z.number().int().min(1).max(10080).optional(), // minutes to wait for the signal; default 60 (engine), max 7 days
  feedback_key: z.string().min(1).max(400).optional(),
  action: WorkflowStepActionSchema.optional(),
  /** See WorkflowStep.join and .for_each; the save validates both (fanout-validation.ts). */
  join: WorkflowJoinSchema.optional(),
  for_each: WorkflowForEachSchema.optional(),
});

const WorkflowTriggerSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('schedule'), cron: z.string().min(1).max(120), timezone: z.string().max(60).optional() }),
  z.object({ kind: z.literal('manual') }),
  z.object({ kind: z.literal('event'), on: z.enum(['memory.write', 'offer.ordered', 'workspace.rows']), match: z.record(z.string().max(120), z.string().max(400)), coalesce: z.boolean().optional() }),
  z.object({
    kind: z.literal('ecosystem.event'),
    app: z.string().min(1).max(100),                          // the bound app name, e.g. 'zendesk'
    on: z.string().min(1).max(120),                           // inbound event name, e.g. 'ticket.resolved'
    version: z.number().int().min(1),                         // pinned MAJOR of the event type; fail-safe (no fire) on major mismatch
    match: z.record(z.string().max(120), z.string().max(400)).optional(),
    coalesce: z.boolean().optional(),
  }),
]);

/** The accepted PUT body — server fills id (from the URL), createdBy, createdAt, updatedAt. */
export const WorkflowDefInputSchema = z.object({
  title: LocalizedStringSchema,
  description: LocalizedStringSchema,
  trigger: WorkflowTriggerSchema,
  vars: z.array(WorkflowVarSchema).max(30),
  steps: z.array(WorkflowStepSchema).min(1).max(50),
  on_step_fail: z.literal('inspect'),
  notify_on_finish: z.boolean().optional(),
  resume: z.boolean().optional(),
  fresh: z.boolean().optional(),
  skip_done: z.boolean().optional(),
  parallel: z.boolean().optional(),
  llm: z.object({ approved: z.boolean() }).optional(),
  /** US dollars per run; see WorkflowDef.maxCostUsd. */
  maxCostUsd: z.number().positive().max(10000).nullable().optional(),
  /** See WorkflowDef.cost_confirmation; the save compares it with the worst case it computes (cost-guards.ts). */
  cost_confirmation: WorkflowCostConfirmationSchema.optional(),
  /** See WorkflowDef.on_cost_limit and .on_no_progress (cost-guards.ts, engine-loops.ts). */
  on_cost_limit: z.enum(ON_COST_LIMIT).optional(),
  on_no_progress: z.enum(ON_NO_PROGRESS).optional(),
  /** See WorkflowDef.log_retention_days. */
  log_retention_days: z.number().int().min(1).max(3650).optional(),
  /** See WorkflowDef.loops; the save validates each loop (loop-validation.ts). */
  loops: z.array(WorkflowLoopSchema).max(20).optional(),
  /** A workspace workflow's owner (an account name); the publisher when left out. See WorkflowScope.owner. */
  owner: z.string().min(1).max(100).regex(/^[a-z0-9][a-z0-9_.-]*$/i, 'owner is an account name').optional(),
  /** Parsed so that the save can refuse it by name. See WorkflowDef.costCapMorsels. */
  costCapMorsels: z.number().int().nonnegative().nullable().optional(),
  /**
   * Save the definition although a sub-workflow step moved to a version whose contract breaks a step of it
   * (subflow-validation.ts, CONTRACT_BROKEN). An act of the save, never kept on the definition.
   */
  accept_contract_change: z.boolean().optional(),
});

export type WorkflowDefInput = z.infer<typeof WorkflowDefInputSchema>;

/** POST body for answering a waiting-human step. Picks are validated against the PINNED question
 *  (ids must exist; single pick unless multiSelect; `other` only when allowOther). */
export const WorkflowHumanAnswerSchema = z.object({
  picks: z.array(z.string().min(1).max(64)).max(20),
  other: z.string().max(2000).optional(),
});
export type WorkflowHumanAnswer = z.infer<typeof WorkflowHumanAnswerSchema>;

/** POST body of a member's decision on a workspace workflow step given to them (services/workflow-team/team-ops.ts). */
export const WorkflowStepConsentSchema = z.object({
  decision: z.enum(['allow', 'decline', 'withdraw']),
  days: z.number().int().min(1).max(3650).optional(),
});

/** Workflow id: lowercase slug, used directly in the memory key `workflows.def.<id>`. */
export const WORKFLOW_ID_RE = /^[a-z0-9][a-z0-9-]{0,98}[a-z0-9]$/;
