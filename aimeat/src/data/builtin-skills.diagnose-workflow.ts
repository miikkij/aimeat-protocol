/**
 * @file src/data/builtin-skills.diagnose-workflow.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The `diagnose-a-workflow` built-in skill: the runbook for a workflow run that stalled, a step
 *   that was not taken and a schedule that did not run.
 * @structure DIAGNOSE_WORKFLOW_SKILL_ENTRY
 * @usage import { DIAGNOSE_WORKFLOW_SKILL_ENTRY } from './builtin-skills.diagnose-workflow.js';
 * @version-history
 *   v1.0.2 — 2026-12-29 — A one-shot schedule missed while the node was down is turned off (security review portion 92).
 *   v1.0.1 — 2026-12-28 — What CLASSIFIED on an ai step means (security review portion 89).
 *   v1.1.0 — 2026-12-27 — Step 3: an account the operator keeps read only waits as a deactivated one does.
 *   v1.0.0 — 2026-12-27 — Moved out of builtin-skills.ts unchanged, which was at its line limit.
 */
/** The shape of a BuiltinSkill, named here rather than imported so this file closes no import cycle
 *  with builtin-skills.ts, which imports it; the compiler checks the two agree where it is listed. */
type BuiltinSkillEntry = { name: string; skillMd: string; visibility?: 'members' | 'public' };

export const DIAGNOSE_WORKFLOW_SKILL_ENTRY: BuiltinSkillEntry = {
  name: 'diagnose-a-workflow',
  skillMd: `---
name: diagnose-a-workflow
description: Runbook for diagnosing AIMEAT agent workflows — a run that stalled, a step that timed out or was not taken, a workspace workflow's step that waits for its doer, a run to continue from its failed step, or a schedule that did not fire. Use when the owner reports a workflow or scheduled job misbehaving.
license: MIT
metadata:
  audience: owner
---

# Diagnose a workflow

## Steps
1. **Get the definition:** \`aimeat_workflow_get\` with the workflow id — read the step chain,
   triggers, and signal conditions. Its \`health\` is the trend over the last 20 runs. One run, with
   each step's state, is \`aimeat_workflow_run_get\`; a run older than the 50 the workflow keeps is one
   summary line in \`aimeat_workflow_history\`. When it stopped working after a change,
   \`aimeat_workflow_versions\` says what each save changed, and \`aimeat_workflow_restore\` saves an
   earlier version again once the owner agrees. A workflow of a workspace takes \`organism_id\` and
   \`ws\` on every one of these tools.
   **Check it for loose ends first:** \`aimeat_workflow_check\` answers \`{ ok, findings, graph }\`, down
   through its sub-workflows at their bound versions. \`ok\` is false when a finding is an error. The
   codes: \`DANGLING_INPUT\`, a record a step reads that no step writes and nothing the run is given
   provides (usually a misspelled key; an error when a step that comes after others waits for it);
   \`UNREACHABLE\`, a step that can never run (its \`when\` asks an answer the question does not offer,
   or the conditions on the way to it exclude each other); \`UNUSED_OUTPUT\` (info), an output no step
   reads; \`NO_TIMEOUT\`, a step that waits the default 60 minutes (a question 1440); \`CHILD_INPUT_MISSING\`
   and \`CHILD_OUTPUT_MISSING\`, a sub-workflow not given what it needs, or a record a step reads that the
   bound version no longer writes (a save refuses these two unless the definition says
   \`accept_contract_change: true\`); \`SUBFLOW_*\` and the loop and fan-out limits. A finding with
   \`subflow\` is inside that sub-workflow. A save and \`aimeat_workflow_preflight\` answer the same
   findings as \`integrity\`. Show the owner \`graph.mermaid\` when the shape matters: it draws the
   steps, the loops, the sub-workflows and the steps with findings, and a workspace document renders it
   as a \`\`\`mermaid block.
   **Where it is slow or its work comes back:** \`aimeat_workflow_health\` answers the trend and
   \`metrics\` (\`aimeat_workflow_get\` carries the trend alone), read from the run logs of the newest 50 runs (\`sample\` says how many): per step and per
   doer the runs, the executions (one round's work), \`mean_ms\` and \`p90_ms\`, \`rounds_mean\`,
   \`first_pass_rate\` (produced with no failed attempt, no continue and, in a while loop, one round), the
   failures by code and the cost. A low first-pass rate on a step inside a review loop means the review
   sends its work back: read the review's feedback record before you change the step.
   **Why a step failed is on the step:** \`failure\` has a code, a short message, when and the attempt
   (\`INPUT_MISSING\`, \`KEY_NOT_BUILT\` when a check names a key this run's variables cannot complete: correct the
   variable or the definition, \`OUTPUT_MISSING\` with the keys the output check found missing, \`TASK_FAILED\`,
   \`TIMED_OUT\`, \`AGENT_OFFLINE\`, \`AI_STEP_FAILED\`, \`ECOSYSTEM_STEP_FAILED\`, \`FUNCTION_STEP_FAILED\` or the AI function's own refusal code (such as \`INPUT_SHAPE\` or \`VERSION_NOT_FOUND\`) for a function step, \`REFUSED\`,
   \`AGENT_MODEL_REQUIRED\`, \`AGENT_MODEL_RULE_UNREADABLE\`, or the code of a write the workspace refused,
   such as \`SCHEMA_VALIDATION_FAILED\`). Everything that happened in the
   run, in order, with who acted, the model and the output's fingerprint, is \`aimeat_workflow_run_log\`;
   its \`chain.ok\` false means an event was changed after it was written, or its end is gone (\`missing: "end"\`).
   **A sub-workflow step** (action \`kind: "workflow"\`) waits for a run of another workflow: the step's
   \`child\` names that run (\`runId\`, the workflow, its \`version\` and \`ws\`), and the log has
   \`child-started\` and \`child-ended\`. Read the child run with the child's own id (and its \`ws\`): its
   steps say why it ended. The step fails \`CHILD_<STATUS>\` (\`CHILD_PARTIAL\`, \`CHILD_CANCELLED\`,
   \`CHILD_STOPPED\`) with \`failure.childRun\`, \`CHILD_DENIED\` when whoever started the run may not run
   the child's workspace, and \`CHILD_NOT_STARTED\` when the child or its bound version is gone. The step
   runs the version its save bound; \`aimeat_workflow_compare\` shows what a newer version would change.
   A child of another workspace gives the parent only its status, not its reason: read the child run in
   its own workspace. A child the parent no longer waits for (a join that went on without it, a cancel)
   ends \`cancelled\`. A run that waits at the cost cap of a tree waits for another run's call to answer;
   the top run's \`treeLedger\` says what the whole tree spent and holds.
2. **Dry-run the signals:** \`aimeat_workflow_run\` with \`mode: "signals-only"\` — evaluates each
   step's signals against current memory WITHOUT dispatching work. A step whose signal never
   becomes true is usually the stall point.
3. **Check the trigger:** \`aimeat_workflow_get\` returns the trigger and the recent runs. With
   \`workflow:read\`, \`aimeat_schedule_list\` has the workflow's timer too: whether it is paused, when it
   last ran and when it runs next. Every user schedule logs each run; only the node's internal \`core\` ticks leave
   their successes out of the log. A run that does not end within its time limit is logged as an
   error and the next run goes ahead. A schedule that fails five times in a row is paused, and its
   owner is told in the notifications. A one-shot (max_runs 1) that fails is turned off at once and
   not retried: it keeps \`lastRunError\` and has no next run, and the owner turns it on again or runs
   it now once the cause is fixed. A run that was due while the node was down is logged as skipped
   with a message starting \`Missed:\` and is not made up. A run the server could not reserve in the
   database (each run is reserved there first, so two server processes do not both run it) is tried
   three times; when no try gets an answer, it does not run and is logged as skipped with a message
   starting \`Skipped: the server could not reserve\`, and the next run happens at its time. While the operator has deactivated the
   account, its schedules are logged as skipped with outcome \`stopped\` and a message that names
   the deactivation, its workflow triggers start nothing, and nothing is deleted: they run again at
   their next time after the account is reactivated. A workflow run already going dispatches no
   further step while the account is deactivated, and its goals start no round; both go on after
   reactivation. An account the operator keeps read only waits in the same way, with a message that
   says so, until the operator lets it write again (\`ACCOUNT_READ_ONLY\`). While the operator has extensions switched off (\`AIMEAT_EXTENSIONS_ENABLED\`), a
   schedule of an extension the node does not ship is logged as skipped with outcome \`stopped\` and a
   message that names the setting, and it runs again at its next time when extensions are on; a
   workflow step that calls such an extension fails with \`FEATURE_DISABLED\`. A schedule
   set to run once whose time comes during a deactivation, while the account is read only, while extensions are off, while the node is
   down or when the server cannot reserve the run is turned off, and the owner gets a notice: they run
   it now or turn it on again.
   An \`ai\` or \`function\` schedule logged as skipped with outcome \`stopped\` and a message starting
   \`Waiting for the owner:\` has a new instruction from another agent that waits for the owner's
   answer in the notifications. If the owner allows it, the next run uses it; if not, the next run uses the
   instruction the schedule had before.
   **A schedule acts as whoever made it**, asked again at every fire, so a run can fail for the
   maker rather than for the work. The message says which: the agent or app that made it is gone
   ("no longer connected", "no longer holds your permission"), it no longer holds the permission the
   kind needs (\`ai:use\` for an \`ai\` or \`function\` schedule, \`ext:invoke\` for an \`extension\` one, \`task:write\`
   for an \`agent_task\` one, which then puts no task in the queue, \`work:request\` for one that calls
   a connected outside app, \`connections:use\` for a scheduled post), or the file a publishing schedule names is one its maker may no longer read. Each
   of these is logged as an error with that sentence, and nothing ran. The fix is the maker's
   permission or a schedule made again by someone who has it, never the cron. A schedule an app made
   before 2026-10-05 has no grant, so the node cannot tell which app made it and says so. A
   schedule older than the account itself was left by an earlier holder of the account name, does
   not run, and is deleted.
4. **Check the worker:** \`aimeat_agents_list\` for the agent a step dispatches to — is it
   connected and seen recently (\`last_seen\`, \`mode\`)? \`aimeat_agent_activity\` and
   \`aimeat_task_list\` report on the CALLING agent only, so neither reads the worker's queue.
   Read \`stopped\` on the same row: an agent the owner stopped counts as not reachable for a
   step, and a schedule's run for it is logged as skipped with outcome \`stopped\`. Nothing is
   broken then. Tell the owner the agent is stopped, and when they say so, start it with
   \`aimeat_agent_start\`; a skipped run is not made up, the next one happens at its time.
   A step that is \`dispatched\` with \`waitingComputer\` has not failed: the computer of its agent is
   not connected, and the step starts when it connects. Tell the owner to switch that computer on;
   \`aimeat_connector_list\` names it. How long a step waits is the server's setting
   \`agents.wait_for_computer_hours\`; at 0 the step ends as \`agent-offline\` after five minutes.
5. **Retry semantics:** both are flags on the definition and both are off unless the workflow
   sets them — \`resume: true\` re-evaluates steps against reality instead of restart-and-skip,
   and \`skip_done: true\` leaves a step whose output already exists alone. Safe to suggest a
   retry after fixing the cause. A run that ended \`partial\` can go on in the same run:
   \`aimeat_workflow_rerun\` with the step that failed (\`input-red\`, \`output-red\`, \`timed-out\` or
   \`agent-offline\`) puts that step and the steps after it that did not produce back to pending; the
   steps that produced keep their result, and the spending limit keeps counting what the run spent.
   A step dispatched again (a \`retry\` or this) tells its agent \`attempt\`, \`previous_failure\` and the
   step's \`feedback_key\` record, as data about the earlier output.
   Fix the cause first: a step that fails the same way ends the run \`partial\` again. The run's
   \`reruns\` lists each time it was continued. \`STEP_NOT_FAILED\` means the step named is not the one
   that failed (the skipped steps after it follow it), \`RUN_NOT_PARTIAL\` that the run did not end
   with a failed step.
6. **A run the node ended itself:** status \`stopped\` means the run stopped at its spending limit
   (\`maxCostUsd\`, US dollars per run): its \`reason\` and \`costCap\` say what the run had spent on
   AI and which ai or function step did not start. When \`costCap.neededUsd\` is present, the run had not spent
   the limit: that step was expected to cost \`neededUsd\` (its \`estimateUsd\`, the most one attempt
   of it cost in the workflow's last ten finished runs), and that did not fit in what was left. Each
   step has its own \`costUsd\`, and \`signalCostUsd\` is what the node's model cost judging the
   run's \`llm\` signals. An ai or function step whose earlier steps are done and that stays \`pending\` while a
   model call is open is waiting for room under the limit. A step's \`openCalls\` lists its calls
   still running, each with what it holds (\`reservedUsd\`) until it answers, even when the watchdog
   already moved the step on; a restart clears them on a run in flight. Raising the limit
   is a change to the definition, so it waits for the owner like any other. A workflow whose
   loop or \`for_each\` calls AI stops at its limit with a \`reason\` that starts
   \`cost-cap-reached\` (log \`cost-cap-reached\`); with \`on_cost_limit: "ask"\` it waits instead
   (status \`waiting-step\`, the step \`waiting-human\` with \`human.cost\`) for the owner to raise
   this run's limit or stop it (skill \`aimeat-workflow-decisions\`). \`costGuard\` on the run says
   when the owner was told at 80 % and each raise, and the run log has \`cost-warning\` and
   \`cost-cap-raised\`. A loop that ended with \`endReason: "no-progress"\` (log \`no-progress\`)
   produced the same output twice in its AI steps; with \`on_no_progress: "ask"\` it asks instead
   (\`human.noProgress\`). In such a run a call whose price is not known yet holds its upper bound
   (\`upperBoundUsd\`: its prompt and records and the output limit it is sent with, \`boundTokens\`, at the
   model's own catalogue output limit) and does not start when that does not fit; only a model this
   node has no price or no output limit for gets no bound (and no output limit), and a fan-out on it
   starts one branch first, to learn what a call costs. A worded check waits its turn
   under the limit like an AI call; a step's
   \`callModel\` is the model its call resolved to, and only past runs on that model set an estimate. \`reportedCostUsd\` is what
   the agents reported their work cost: as reported, never counted against the limit. Status \`refused\`
   means the trigger did not start the run: the agent or app that saved the workflow
   (\`savedBy\`) is disconnected or lost a permission its steps need, and \`refusal.missing\` names
   it. The owner either runs it once as themselves from the notification, approves the
   permission again, or saves the workflow in person so the trigger runs on their authority.
   Without \`refusal\`, the run's \`reason\` names what the definition is missing: \`COST_CAP_REQUIRED\`
   (a loop or fan-out that spends has no \`maxCostUsd\`) or \`KEY_NOT_BUILT\` (a check names a key the
   start's variables cannot complete). Correct the definition and save it.
   A run that had already started can end \`refused\` too. A run answers to the agent or app that
   started it (for a trigger's run, the saver), and the node asks that principal again before it
   starts each step. When it is gone, or no longer holds a permission that step needs, the step is
   not started, the steps not yet finished are skipped, and \`refusal.stoppedBefore\` names the step
   that did not start. The owner is told once and has the same three choices.
7. **An ai step that failed on its provider:** the error names the refusal. 400
   \`AI_CAPABILITY_UNAVAILABLE\` lists each provider with the reason it was left out (\`untested\`,
   \`failing\`, \`no-key\`, \`key-held\` (its address changed after the key was saved), \`no-model\`, \`capability-off\`, \`leaves-machine\`, and \`too-costly\` when the
   owner's routing sets a ceiling per call that the model's catalogue price exceeds); \`aimeat_ai_providers\`
   shows each provider's health, and \`aimeat_ai_provider_test\` checks one again. A provider that
   failed three times in a row is skipped for five minutes while another can answer, and one
   whose key was refused waits for the owner's test or a new key (a provider of the node is tried
   again after five minutes, then after longer waits up to an hour). The refusal's details contain
   \`fix\`, the sentence to tell the owner, and \`settingsUrl\`, the link that opens their AI settings
   at the provider to fix. An answer that did come contains \`route\`: when \`fellBack\` is true, the
   first provider failed and the attempts say why. A 402 \`QUOTA_EXHAUSTED\` on the node's key means
   the owner's allowance is spent and the operator's setting refuses, or a daily cap the operator
   set was reached, or the call would cost more than is left (the node prices a call before it
   runs, with the answer at most the operator's length limit), or, on a model the catalogue has no
   price for, another call of the account still holds what is left; its message says which. The owner's
   own key, more allowance, or a shorter answer or a cheaper model for the last case, is the fix.
   A step that named no model is answered by the free model instead only when the free model as the
   last resort is on for the owner (\`free_model\` on \`GET /v1/ai/routing\`); off, it gets this 402 too.
   A 402 \`AI_BALANCE_SPENT\` means the node's own key has reached the limit it was bought with (a
   node from the store keeps its owner's AI allowance as that limit). Its details contain \`choices\`:
   buy more in the store, the owner's own key, or the free model, which only the owner's own rule
   turns on here (\`freeModelLastResort: true\`). A top-up is seen within a minute.
   A 400 \`AI_MODEL_NOT_IN_REGION\` means the step's model is not offered in the OpenRouter region the
   owner's calls are processed in (EU, US or any country), and no fallback region the owner and the
   node allow offers it; the message names models the region does offer. The fix is one of those
   models, or the owner's own word on \`openrouterRegionFallback\` (\`openrouter_region\` on
   \`GET /v1/ai/routing\` says what applies); never move the owner's data to another region for them.
   When the operator chooses the model for everybody (\`operator.locked\` on \`GET /v1/ai/policy\`),
   the model a step names is set aside and the operator's model answers: a step that seems to ignore
   its \`model\` is that rule, not a fault. A 403 \`AI_MODEL_NOT_ALLOWED\` naming the \`node\` layer is
   the operator's allowed list (\`operator.allowed\`), which only the operator changes.
   The run's ai steps ask the model as the run's \`aiCaller\`: the agent or app that started it, the
   saver for a trigger's run, or the owner for "Run as me". So the owner's model rules and daily cap
   for that agent or app apply, and they can refuse a step that the owner's own call would pass.
   \`CLASSIFIED\` means a rule keeps the content of the step from every model that would have answered:
   its classification, or a permission that allows only a model on the server's own machine. The fix
   is a model the rule allows, or a step without that content; never ask for the rule to be widened
   to get the run through.
8. **An extension step that got null for an input field:** its \`input_from\` named a key that held no
   record when the step started. Usually the step that should write it is not in the step's \`after\`
   list, wrote a different key, or ran in a sandbox run under the run's key prefix; a classification
   label that keeps the record from the node's own work hides it too. Read the key with
   \`aimeat_memory_read\` and compare it with the writing step's \`result_to_key\` or \`answer_to_key\`.

9. **A run that waits for a person:** status \`waiting-step\` with a step in \`waiting-human\` is a
   decision step waiting for an answer, not a stall. \`aimeat_workflow_pending_inputs\` shows the
   question and its deadline; tell the owner, and leave the answer to them (skill
   \`aimeat-workflow-decisions\`). A question with \`human.loop\` set (\`loop\` in the list, no deadline)
   is a while loop at its limit (\`run.loops[id].status\` \`asking\`): its owner accepts, gives more
   rounds or stops the run (that skill, section 6). A loop's \`run.loops\` says each round and why it
   ended (\`count-reached\`, \`condition-false\`, \`accepted\`, \`stopped\`, \`failed\`, and \`limit-reached\`
   when another round would run a step more than 1000 times); a step failed inside its block ends it
   \`failed\`, and a rerun of that step opens it again in the same round. Each run log event carries its
   \`round\`. A run \`stopped\` with no \`costCap\` and a \`log-full\` event last reached its log's 20 000
   events; the save refuses loops that could, so it came from rounds added at the limit question.
   A fan-out step (\`for_each\`) keeps its branches on the step (\`branches\`: each item, its state,
   its tasks and why it failed); it waits while enough of them can still produce, and fails
   JOIN_UNREACHABLE when they cannot. LIST_TOO_LONG, LIST_NOT_FOUND, LIST_NOT_ARRAY,
   LIST_ITEM_TOO_LARGE and BRANCH_KEY_REFUSED name a list it could not fan out over; a step
   \`skipped\` with \`skipReason\` \`empty-list\` or \`join-cancelled\` is no failure. A step with a
   \`join\` that went \`input-red\` with JOIN_UNREACHABLE had too few of its predecessors produce.
   Each branch has its own run log events (\`detail.branch\`).
10. **A workflow that starts on an event and did not start:** read the trigger. One run of a
   workflow is live at a time, so an event that arrives while a run is live starts nothing, unless
   the trigger says \`coalesce: true\`; then one more run starts when the live run ends, and its
   \`event_folded\` variable says how many events it stands for. A \`workspace.rows\` trigger starts
   only while the workflow's owner is a member who may read that row space, and only for the
   organism, workspace and space its \`match\` names. A run an event started shows what arrived in
   its \`vars\` (\`event_on\`, \`event_at\`, \`event_key\` or \`event_row_ids\`), so a run that handled
   the wrong thing can be told from one that never started. A workspace workflow starts one run per
   new row, each on its own, with the row in \`event_row_id\`. A row that was already there (sent
   twice, or a revision restored) starts no second run, and the rows of the workflow's own runs start
   nothing.
11. **A step that did not run, and is no fault:** \`not-taken\` means skipped by choice: the step's
   \`when\` did not hold (its \`whenObserved\` says what it saw), or every step it comes after was not
   taken. A run whose other steps produced ends \`done\`. \`skipped\` is different: a step before it
   failed.
12. **A workspace workflow's step that waits for its doer:** a step of a workflow that belongs to a
   workspace is done by the member its \`by\` names. State \`waiting-doer\` means that doer may not do
   it now; the run's other steps go on, and the step starts by itself when the doer may. Its
   \`waitingDoer.reason\` says why: \`not-allowed\` (the member has not allowed their agent or AI
   account for this step yet), \`declined\`, \`withdrawn\`, \`expired\` (the consent ran out),
   \`changed\` (a new published version changed what the step does in the member's name, so the
   member is asked again), \`daily-limit\` (the member set how many times a day the step may start in
   their name, and today's are used: the step starts the next UTC day, or when the member raises
   \`per_day\`), \`not-member\` (the member left the organism), \`not-reader\` (the member a
   question names may not read the workspace), \`nobody\` (nobody holds the
   role a question names) or \`group-empty\` (no member of the group is an active member who reads the
   workspace). The workflow's owner is told once per reason. The fix is the member's consent
   (\`aimeat_workflow_consents\` and \`aimeat_workflow_consent_set\`, by that member's own AI) or a new
   version that gives the step to someone else, never a new run. \`holder-left\` is the whole
   workflow: the member who published it no longer reads the workspace, so it starts no run
   (\`installed.stopped\` in \`aimeat_workflow_get\`; a start answers HOLDER_LEFT) until a manager of
   the workspace publishes it again with \`aimeat_workflow_publish\`.
13. **What the members of a workspace read of a run:** each run of a workspace workflow is a row in
   the workspace's row space \`workflow-run\` (row id = run id), and \`events\` on the run holds its
   event lines, oldest first: \`run-started\`, \`step-started\`, \`asked\`, \`escalated\`, \`answered\`,
   \`produced\`, \`not-taken\`, \`skipped\`, \`failed\`, \`waiting-doer\`, \`doer-ready\`,
   \`write-refused\` (the workspace refused to write an answer; the note has its reason) and
   \`run-ended\`. Read them before anything else: they say who did what and where the run stopped.

## Principles
- Diagnose before touching: collect the evidence from steps 1-4 and present the likely cause.
- Fixes that change the workflow definition go through \`aimeat_workflow_save\` only after the
  owner confirms the diff.
`,
};
