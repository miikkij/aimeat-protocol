/**
 * @file src/data/builtin-skills.content-pipeline.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The built-in skill `set-up-content-pipeline`: the operator runbook for a recurring
 *   content pipeline (a workflow definition, its schedule trigger and a workspace destination).
 *
 *   Moved out of builtin-skills.ts unchanged when that file passed its 800-line limit. A pure move:
 *   the same text, at the same position in BUILTIN_SKILLS. Its history up to the move is in
 *   builtin-skills.ts.
 * @structure CONTENT_PIPELINE_SKILL_ENTRY
 * @usage import { CONTENT_PIPELINE_SKILL_ENTRY } from './builtin-skills.content-pipeline.js';
 * @version-history
 *   2026-12-30 -- metadata.mcp_list "false": off the MCP list, still in the handbook.
 *   v1.7.3 -- 2026-12-23 -- What a for_each, a while condition and `fresh` ask of the saver (security review portion 39).
 *   v1.7.2 -- 2026-12-12 -- A pipeline the team shares: function steps (one named member, `input` only, a function bound to the workflow) and sub-workflow steps; a function step waits for its doer's consent like an ai step.
 *   v1.7.1 -- 2026-12-12 -- A function step calls a model too: it counts under maxCostUsd like an ai step (AI functions phase 2).
 *   v1.7.0 -- 2026-12-09 -- Step 3 checks the workflow first (integrity in the save answer, aimeat_workflow_check and its
 *     graph) and points to the health's metrics once it runs (landing L6).
 *   v1.6.0 -- 2026-12-09 -- A pipeline built from smaller ones: the sub-workflow step, its bound version, compare and fork (L5).
 *   v1.5.0 -- 2026-12-08 -- The cost guards of a loop or for_each that calls AI: maxCostUsd required, the price on the
 *     save and the preflight, the confirmed price past 20 runs, 80 % and the pause at the limit, an agent's
 *     reported cost (workflow pipelines plan, landing L4b).
 *   v1.4.0 -- 2026-12-08 -- One step per item of a list (for_each) and a step that needs only some of the steps
 *     before it (join) (workflow pipelines plan, landing L4).
 *   v1.3.0 -- 2026-12-08 -- A review that sends the work back: a while or for loop over a block of steps, its
 *     round variable, the round's feedback and the limit question (workflow pipelines plan, landing L3).
 *   v1.2.0 -- 2026-12-08 -- A step's `failure`, the run log, log_retention_days and feedback_key (workflow
 *     pipelines plan, landing L2).
 *   v1.1.0 -- 2026-12-05 -- Branching the publish on a question with `when`, a pipeline the team shares as a
 *     workspace workflow (doers, publish, owner, consent), versions with expected_version, run history and rerun.
 *   v1.0.0 -- 2026-10-26 -- Moved from builtin-skills.ts (pure move).
 */

export const CONTENT_PIPELINE_SKILL_ENTRY = {
    name: 'set-up-content-pipeline',
    skillMd: `---
name: set-up-content-pipeline
description: Operator runbook for setting up a recurring content pipeline on an AIMEAT node — chaining agents with a workflow definition, scheduling it, and delivering results into a workspace. Use when the owner wants recurring produced content (reports, digests, articles) from their agents.
license: MIT
metadata:
  audience: operator
  mcp_list: "false"
---

# Set up a content pipeline

A pipeline = a WORKFLOW definition (chained steps dispatched to agents) + a TRIGGER
(schedule) + a DESTINATION (workspace records/documents).

1. **Check the workers:** \`aimeat_agents_list\` — which agents exist, their capabilities and
   linked skills (\`aimeat_skill_list\` view "linked"). Attach domain skills first
   (e.g. an editorial-style skill) so output quality is set by reference, not by prompt copies.
2. **Author the workflow:** \`aimeat_workflow_get\` an existing one as a template, then
   \`aimeat_workflow_save\`. Steps signal each other through memory keys; set \`resume: true\` in
   the definition to have the engine re-evaluate steps against reality on retry, which is off
   by default (the default is restart-and-skip).
3. **Check, then dry-run:** read the save answer's \`integrity\`, or call \`aimeat_workflow_check\`:
   a record a step reads that no step writes (\`DANGLING_INPUT\`, usually a misspelled key), a step
   that can never run (\`UNREACHABLE\`), a step with no \`timeout_min\` (\`NO_TIMEOUT\`), and a
   sub-workflow not given what it needs. Fix the errors; tell the owner the warnings. Show the owner
   \`graph.mermaid\` from the check when the pipeline has loops or sub-workflows. Then
   \`aimeat_workflow_run\` with \`mode: "signals-only"\` before scheduling. Once it runs,
   \`aimeat_workflow_health\` says per step how long it takes and how often a review sends it back
   (\`metrics\`).
4. **Schedule the trigger:** the trigger is part of the definition, not a separate schedule —
   put \`trigger: { kind: "schedule", cron: "0 7 * * *", timezone: "Europe/Helsinki" }\` in the
   \`aimeat_workflow_save\` descriptor and the save creates the backing cron; verify with
   \`aimeat_workflow_get\`.
5. **Deliver to a workspace:** the final step writes via \`aimeat_workspace_write\` (drafts) —
   publish stays a human decision unless the owner says otherwise. Put that decision into the
   workflow as a question step (skill \`aimeat-workflow-decisions\`), and give the publishing step a
   \`when\` on the answer: the branch the person did not choose ends \`not-taken\`, and the run still
   ends \`done\`.

## A review that sends the work back

When a reviewer should send a draft back until it is good, repeat the write and the review with a
loop, not a step that points back (the save refuses a cycle in \`after\`). Add \`loops\` to the
definition: \`{ "id": "fix", "kind": "while", "first": "write", "last": "review", "max": 3,
"while": { "kind": "deterministic", "key": "post.{run}.review.{round_fix}", "op": "json_field",
"path": "verdict", "equals": "fix" }, "feedback_key": "post.{run}.review.{round_fix}" }\`. The block
is every step from \`first\` to \`last\` along \`after\`. After \`last\` the node reads the condition: while
it holds, the block runs again, up to \`max\` rounds (at most 1000); then the workflow's owner is asked
whether to accept, give more rounds or stop (skill \`aimeat-workflow-decisions\`, section 6). A \`for\`
loop runs the block \`count\` times (a number or a declared variable, at most \`max\`). \`{round_<id>}\`
is the round in key templates, so each round keeps its own record; from round 2 the writer's task
names the round, what it wrote the round before and the \`feedback_key\` record of the round before,
as data. A step after the loop must come after \`last\`. \`aimeat_workflow_preflight\` says
\`maxRounds\`, the most times one step may run; with \`maxCostUsd\` every round counts toward the limit.

## One step per item, and a step that needs only some of the others

When the same work is done for each item of a list (a post per product, a picture per character),
give the step \`for_each\`: \`{ "from_key": "plan.{run}", "path": "characters", "as": "char", "max": 20 }\`
(or \`from_var\` for a run variable holding a JSON list). The step runs once per item, in parallel:
each branch has \`{char}\` (the item) and \`{char_index}\` (0, 1, ...) in its keys, its prompt and its
success_signal, which must name one of them so each branch writes its own record, for example
\`post.{run}.{char_index}\`. An agent gets one task per item, with the item and the record to write.
The step is done when every branch produced; \`for_each.join\` \`{ "mode": "count", "count": 15 }\` or
\`{ "mode": "any" }\` is enough sooner, and \`"rest": "cancel"\` stops the others. An empty list skips
the step and the next steps run; a list longer than \`max\` (at most 100) fails it before anything
starts (LIST_TOO_LONG). A step after several steps can take \`join\` the same way, to start when the
first one, or some of them, produced. \`aimeat_workflow_preflight\` says \`maxBranches\`.

## A pipeline the team shares

When the pipeline belongs to a team rather than to one person, make it a workspace workflow: pass
\`organism_id\` and \`ws\` to \`aimeat_workflow_save\`. Its steps are agent steps, ai steps, function
steps, questions and sub-workflow steps, and each but a sub-workflow step names its doer in \`by\` (\`{ "owner": "<account>" }\`; a question may also name a
\`role\` or a \`group\`). Every key it reads or writes starts with the workspace's root
(\`organism.<organism id>.w.<workspace id>.\`). It starts by hand, on a schedule, or with one run per
new row in a row space of its own workspace. The save is a draft; a manager of the workspace
publishes it with \`aimeat_workflow_publish\`, and \`owner\` in the definition names the member who
answers for it. An agent step, an ai step or a function step given to another member waits
(\`waiting-doer\`) until that member allows it with \`aimeat_workflow_consent_set\`. A function step
there names one member in \`by.owner\`, takes \`input\` (never \`input_key\`), and calls a function that
is bound to this workflow. Extension, datapackage and the other step kinds that run on one
account's own installs stay in a personal workflow.

A big pipeline is built from smaller ones: a step with \`action: { kind: "workflow", workflow: "<id>",
vars: { ... } }\` runs another workflow and waits for it (a sub-workflow step, which names no doer).
A personal workflow runs your own workflows; a workspace workflow runs a published workflow of its
own workspace, or of another workspace of the same organism (\`ws\`), whose own doers do its steps.
The save binds the step to the version published then and answers it in \`subflows\`; a newer
version runs only after a save that names it, and \`aimeat_workflow_compare\` shows first which of
your steps it would break. \`aimeat_workflow_fork\` copies a workflow when the team needs one that
does not change under it. One \`maxCostUsd\` on the top workflow covers the runs it starts. One run of
the whole tree makes at most 10 000 child runs and step dispatches; a larger tree is refused at save.

## Principles
- Show the owner the workflow definition BEFORE saving; \`aimeat_workflow_save\` is a write.
  Every save keeps the version it replaced: \`aimeat_workflow_versions\` says what each save changed,
  and \`aimeat_workflow_restore\` saves an earlier one again. Pass \`expected_version\` (the \`version\`
  \`aimeat_workflow_get\` answered) so a save never overwrites a change somebody made meanwhile.
- Start with a manual run, then schedule. A workflow keeps its 50 newest runs whole and folds older
  ones into one summary line each (\`aimeat_workflow_history\`). A run that ended \`partial\` goes on
  from its failed step with \`aimeat_workflow_rerun\` once the cause is fixed; the step's \`failure\`
  says why it failed. Each run has a log (\`aimeat_workflow_run_log\`); \`log_retention_days\` on the
  definition keeps it that many days after a folded run ended. A step's \`feedback_key\` names a
  record of feedback its agent is given when the step runs again.
- When steps call a model (\`action.kind: "ai"\` or \`"function"\`), set \`maxCostUsd\` on the
  definition: such a step then starts only when what one attempt is expected to cost fits in what
  is left, so a run that goes wrong stops at a known cost, and says so on the run. A step expected
  to cost more than the whole limit still runs once, alone, except in a loop, a \`for_each\` or a tree
  of sub-workflows: there a call whose price is not known yet sets aside the most it can cost (its
  prompt and records, and the output limit it is then sent with, at the model's price) and does not
  start when that does not fit; only a model this node has no price or no output limit for goes
  alone, with no output limit, and the price note says so. A loop or a \`for_each\` that calls AI
  (an ai step, a function step, or an \`llm\` check) is refused without \`maxCostUsd\` (\`COST_CAP_REQUIRED\`). The save
  answer and \`aimeat_workflow_preflight\` show its price (\`cost\`: per round, worst case, rounds the
  limit covers, the basis, or null with a note when nothing gives a price); show it to the owner.
  When such a step may run more than 20 times in a run, the save is refused
  (\`COST_CONFIRMATION_REQUIRED\`) until the definition carries the \`cost_confirmation\` the refusal
  states: send it only after the owner saw that price. It is asked once, and holds until the loops'
  limits, the branches, the paid steps or their models change. In a run the owner is told at 80 %,
  at the limit the run stops, and a loop that repeats the same AI output ends and the run goes on;
  nothing waits for a person unless the definition says \`on_cost_limit: "ask"\` or
  \`on_no_progress: "ask"\` (skill \`aimeat-workflow-decisions\`). Agent steps in a loop show \`tasks.max_per_run\`; an agent may
  report its own cost with \`cost_usd\` on \`aimeat_task_complete\`, shown as reported and never
  counted against the limit. An ai step can also make a picture
  (\`op: "image"\`) or transcribe a stored recording (\`op: "transcribe"\`, \`audio_key\`); check the
  capability with \`aimeat_ai_capabilities\` before saving, because one that is off stops the step.
- The schedule runs on the saver's permissions. The agent that saves the workflow must keep every
  permission its steps need; if the owner later takes one away, the scheduled run is refused and
  the owner is asked, once. A run already going is asked too: the node checks the agent or app the
  run answers to before every step, and a run whose agent was removed or lost a step's permission
  ends \`refused\` before that step (\`refusal.stoppedBefore\` names it). Chaining agents is giving them work, so a step that dispatches to an
  agent costs \`work:request\`: ask the owner for it before saving, or the save answers SCOPE_DENIED.
  A \`for_each\` over \`from_key\` and a loop's \`while\` read a record of the owner: \`memory:read\` and
  \`memory:read-as-owner\`. \`fresh: true\` deletes the records the workflow names before a run starts;
  when no step writes such a record, the saver and whoever starts the run also need \`memory:delete\`
  and \`memory:write-as-owner\`. Use \`{run}\` in the keys instead when the earlier results may stay.
- An extension step reads the run's vars, and nothing else, unless it names what it takes:
  \`input_from: { proposal: "x.{ref}.proposal", decision: "x.{ref}.decision" }\` gives it an
  earlier step's \`result_to_key\` or a person's \`answer_to_key\` as input fields. A key with no record
  arrives as null, so the extension must throw on a field it cannot act without. Naming keys there is
  a read of the owner's records, so the saver needs \`memory:read\`.
`,
};
