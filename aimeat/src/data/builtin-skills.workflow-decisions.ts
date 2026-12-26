/**
 * @file src/data/builtin-skills.workflow-decisions.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The `aimeat-workflow-decisions` built-in skill: a workflow step that waits for a
 *   person to decide (`action.kind: "human-input"`), from both sides. How to write one into a
 *   definition, and how a person's AI finds what is waiting for them and relays their answer.
 *
 *   WHY A SKILL OF ITS OWN. set-up-content-pipeline says how to build and schedule a workflow and
 *   diagnose-a-workflow how to find why one stopped; neither named aimeat_workflow_pending_inputs,
 *   aimeat_workflow_answer, the human-input step or the waiting-human state, and no prompt did
 *   either (docs audit 2026-10-11, gap 5). The decision step is also the one place a workflow hands
 *   control to a person, so who may answer, what an agent's answer counts as, and what happens when
 *   nobody answers are rules a reader needs together. diagnose-a-workflow points here for a run
 *   that waits.
 *
 *   WHAT IT MUST AGREE WITH. models/workflow-schemas.ts (the human-input action and its fields),
 *   services/workflow/store.ts (save validation of on_timeout and default_option),
 *   services/workflow/engine-human.ts (the default timeout, sweepHumanStep, applying an answer and
 *   the provenance rule), services/workflow/lifecycle.ts pendingHumanInputs (the shared walk),
 *   services/workflow/internal/engine-steps.ts askHumanInput (who is told), mcp/workflows.ts and
 *   routes/workflows.ts (the tools and the answer route, byIsHuman), services/workflow/internal/engine-readiness.ts
 *   (`when` and `not-taken`), and for a workspace workflow services/workflow/internal/team-doer.ts (askees, the
 *   waiting-doer reasons, mayAnswer), team-rules.ts (what the save refuses) and team-run.ts (the run row).
 * @structure WORKFLOW_DECISIONS_SKILL_ENTRY
 * @usage import { WORKFLOW_DECISIONS_SKILL_ENTRY } from './builtin-skills.workflow-decisions.js';
 * @version-history
 *   2026-12-23 — The waiting reasons not-reader and holder-left, human.notAsked, and the draft a publish names (security
 *     review portion 40).
 *   2026-12-23 — reviews_key marks only the content the question was asked about, and the person is told when it
 *     changed (services/workflow/internal/review-ask.ts; security review portion 39, F-a9a850d003).
 *   2026-12-09 — A question inside a sub-workflow belongs to the child run and is answered under its ids (landing L5).
 *   2026-12-08 — Section 7: the question at a run's spending limit (raise for this run, or stop) and a loop's
 *     no-progress question (continue, stop), asked only when the definition says `ask`; by default the run stops at
 *     the limit and the loop ends (cost guards, workflow pipelines plan, landing L4b).
 *   2026-12-08 — Section 6 after the security review of L3: how many rounds fit, exactly one pick, and who is asked
 *     when the workspace workflow's owner left.
 *   2026-12-08 — Section 6: a while loop's limit question to the workflow's owner and its three answers
 *     (workflow pipelines plan, landing L3).
 *   2026-12-12 — Section 5: a function step in a workspace workflow names one member and runs a function bound to the workflow (AI functions phase 3).
 *   2026-12-08 — An answer that could not be written says why on the step's `failure`, and the question asked
 *     again after a rerun says why the earlier answer was not kept (workflow pipelines plan, landing L2).
 *   2026-12-05 — Branching on an answer is a step's `when` (an unchosen branch ends `not-taken`, the run
 *     ends done), no longer `required_to_function`. Section 5: a question in a workspace workflow (`by`
 *     as a member, a role or a group, the owner, `work`, `about_key`, `escalate`, who may answer, the run
 *     row), and section 4 names a question's `waiting-doer` reasons.
 *   2026-10-21 — Section 4: a run is asked about its principal before every step, the one after an
 *     answer included, and ends `refused` with `refusal.stoppedBefore` when that principal is gone or
 *     narrowed (secaudit 2026-10, v64, services/workflow/internal/dispatch-authority.ts).
 *   v1.0.0 — 2026-10-12 — Initial (docs audit phase 5a).
 */
/** The shape of a BuiltinSkill, named here rather than imported so this file closes no import cycle
 *  with builtin-skills.ts, which imports it; the compiler checks the two agree where it is listed. */
type BuiltinSkillEntry = { name: string; skillMd: string; visibility?: 'members' | 'public' };

export const WORKFLOW_DECISIONS_SKILL_ENTRY: BuiltinSkillEntry = {
  name: 'aimeat-workflow-decisions',
  visibility: 'public',
  skillMd: `---
name: aimeat-workflow-decisions
description: A workflow step that stops and waits for a person to decide, from both sides. How to put a decision step into a workflow definition (the question, the options, where the answer is written, how long it waits and what happens when nobody answers), and how a person's AI finds what is waiting for them and relays their answer (aimeat_workflow_pending_inputs, aimeat_workflow_answer). Covers who is told, what an agent's answer counts as compared with the person's own, branching on the answer with when, a question in a workspace workflow put to a member, a role or a group with escalation, and why a run that waits for a person is not a stalled run. Use when someone says "ask me before it publishes", "let me approve each one", "what is waiting for me", "approve the draft", or a run sits in waiting-step.
license: MIT
metadata:
  audience: agent
---

# A workflow that waits for a person

**What the person gets.** Their agents do the work, and the step that needs judgement waits for them:
publish or not, which draft, approve the order. They answer from their own AI or from the page, and
the run goes on from there. Nothing is published, sent or bought on a guess.

A workflow is a definition of steps saved with \`aimeat_workflow_save\` (the building and scheduling
are in the skill \`set-up-content-pipeline\`). One kind of step, \`action.kind: "human-input"\`, asks a
question and puts the run on hold until it has an answer. A question inside a sub-workflow (a step with
\`action.kind: "workflow"\`) belongs to the child run that step started: it is listed and answered under
the child workflow's id and run id, and the parent goes on when the child run ends.

## 1. Put a decision step into a workflow

\`\`\`json
{
  "id": "approve",
  "after": ["draft"],
  "action": {
    "kind": "human-input",
    "question": {
      "header": "Weekly digest",
      "prompt": "The digest for {week} is ready. Publish it?",
      "options": [
        { "id": "publish", "label": "Publish" },
        { "id": "hold", "label": "Hold for edits" }
      ],
      "multiSelect": false,
      "allowOther": true
    },
    "answer_to_key": "digest.{week}.decision",
    "reviews_key": "digest.{week}.draft",
    "on_timeout": "default",
    "default_option": "hold"
  },
  "timeout_min": 720
}
\`\`\`

- \`question.prompt\` may use the run's \`{vars}\`; \`options\` are the choices, each with an \`id\` and a
  \`label\` the person reads. \`multiSelect\` lets them pick more than one; \`allowOther\` lets them write
  their own answer.
- \`answer_to_key\` is the memory key the answer is written to. Every variable in it must be declared
  in the definition's \`vars\`. With it, the step is done when the key holds an answer, and later
  steps read it. The answer record holds \`picks\` (a list), \`pick\` (the first pick), \`other\`, who
  answered and when. An extension step can also name the key in \`input_from\`.
- **Branch on the answer with \`when\`.** Give the step that runs only on one answer a \`when\`:
  \`{ "kind": "deterministic", "op": "json_field", "key": "digest.{week}.decision", "path": "pick",
  "equals": "publish" }\`. The node checks \`when\` when the step's turn comes, before its input. When
  it does not hold, the step ends \`not-taken\` (skipped by choice), and so does every step whose
  \`after\` steps were all not taken. This is no failure: a run whose other steps produced ends
  \`done\`. A step that comes after two branches (\`after: ["publish", "hold"]\`) runs when the branch
  that was taken produced. Do not branch with \`required_to_function\`: a missing input is a failure,
  so the branch nobody chose ends \`input-red\` and the run ends \`partial\`. Every variable in \`when\`
  must be declared in \`vars\`.
- \`reviews_key\` names the record the person is approving. When the person themselves answers, that
  record is marked as reviewed by a person (editorial control). An agent's answer never marks it. The
  mark goes only on the content the question was asked about: when the record changed before the
  answer, the answer still counts and the run goes on, the record is not marked, and the person is
  told. Let no step write that record between the question and the answer.
- \`timeout_min\` is how long the step waits. Without it, the step waits a day.
- \`on_timeout\` decides what happens when nobody answers in time: \`fail\` (the default: the step
  times out, the steps after it fail and the person is told), \`skip\` (the step is skipped and the
  run goes on), or \`default\` (\`default_option\` is applied as the answer; it must be one of the
  options). Choose with the person: for anything that publishes, sends or spends, the safe default
  is the option that does nothing.
- A decision step takes no \`retry\`: the save refuses it. It costs no permission of its own; with
  \`answer_to_key\` the saver needs \`memory:read\` because later steps read the person's record.

Show the person the question and the options before you save, in their words: the question is what
they will see, possibly on their phone, possibly days later.

## 2. Find what is waiting for the person

\`aimeat_workflow_pending_inputs\` (no input) lists every decision waiting for the person, across all
their workflows: \`workflow_id\`, \`run_id\`, \`step_id\`, the \`question\`, when it was asked and its
\`deadline\`. The same list is \`GET /v1/workflows/pending-inputs\`.

When the person opens a conversation, or asks "is anything waiting for me", read it and say each one
in one sentence: what is being asked and by when. Put the nearest deadline first.

**Who is told.** When a step starts waiting, the node tells the person: a notification in their bell,
and a push to their devices when they turned push on. The link opens the workflows tab of their
profile (\`/v1/profile?tab=workflows\`), where they can answer on the page. Agents are not told; an
agent that should help finds the questions by reading the list.

## 3. Relay the person's answer

\`aimeat_workflow_answer\` with \`workflow_id\`, \`run_id\`, \`step_id\`, \`picks\` (the option ids) and
\`other\` (their own words, when the question allows it).

- **Relay only what the person decided in this conversation.** Do not answer from a rule you infer, a
  habit, or what they said last week. If they say "you decide", tell them that the answer will be
  recorded as yours and that the record will not count as reviewed by a person; then let them choose.
- **What an agent's answer counts as.** An answer through this tool is recorded as given by the agent,
  on the person's behalf. It moves the run on, but it never marks the \`reviews_key\` record as
  reviewed by a person. Only an answer the person gives in their own signed-in session does that
  (the profile page, or \`POST /v1/workflows/{id}/runs/{runId}/steps/{stepId}/answer\` from their
  session). When the review matters (something published under their name), tell the person to answer
  on the page.
- The answer is checked against the question as it was asked: an option that is not on the list is
  refused (400). 409 \`WORKFLOW_STEP_NOT_WAITING\` means the step is no longer waiting: someone
  answered first, or the wait ran out. Read the run with \`aimeat_workflow_get\` and tell the person
  what happened.
- The run goes on at once. Any valid answer completes the step; what each option leads to is decided by
  the steps after it.

## 4. A run that waits is not a stalled run

A run whose status is \`waiting-step\`, with a step in \`waiting-human\`, is doing what it should. Do not
restart it, raise its timeout or change the definition to get it moving. In a workspace workflow
(section 5), a question can also wait in \`waiting-doer\`: nobody can answer it now. Its
\`waitingDoer.reason\` says why: \`not-member\` (the member it names left the organism), \`not-reader\`
(that member may not read the workspace), \`nobody\` (nobody holds the role), \`group-empty\` (no member
of the group is an active member who reads the workspace) or \`holder-left\` (the member who published
the workflow no longer reads the workspace; a manager publishes it again). \`human.notAsked\` names the
members a question could not be put to. The workflow's owner is told, and the step starts by itself when somebody can answer. Read the pending list,
remind the person of the question and the deadline, and leave it to them. When the person no longer
wants the decision, they can cancel the run on the workflows page
(\`POST /v1/workflows/{id}/runs/{runId}/cancel\`).

A run answers to the agent or app that started it (for a trigger's run, the one that saved the
workflow), and the node asks it again before it starts each step, the step after an answer included.
When that agent or app was removed or lost a permission the next step needs, the run ends
\`refused\`: its open steps are skipped, a question still waiting goes with them (an answer then gets
409 \`WORKFLOW_STEP_NOT_WAITING\`), and \`refusal.stoppedBefore\` names the step that did not start. The
person's answer is kept on the run. Tell the person, and point them to the next steps in skill
\`diagnose-a-workflow\`, step 6.

## 5. A question in a workspace workflow

A workspace workflow belongs to a workspace of an organism, and its members share it. Each step
names its doer in \`by\`. A question names one of three: \`{ "owner": "<account>" }\` (one member),
\`{ "role": "admin" | "member" }\` (whoever holds the role) or \`{ "group": "<group id>" }\` (the
members of a group of the organism who read the workspace; \`aimeat_organism_groups\` lists the
groups). An agent step, an ai step and a function step always name one member. A function step runs
an AI function on that member's AI only when the function is bound to this workspace workflow, and it
takes \`input\`, never \`input_key\`. A personal workflow names no doer.

- **Save, then publish.** Pass \`organism_id\` and \`ws\` to \`aimeat_workflow_save\`: any member who may
  write in the workspace saves a draft, and the draft runs nothing. A manager of the workspace (or
  the member the published version names its owner) publishes it with \`aimeat_workflow_publish\`,
  sending the \`draft_version\` and \`draft_at\` of the draft they read, so that no other draft goes out.
  Every key the workflow names starts with the workspace's own root,
  \`organism.<organism id>.w.<workspace id>.\`, so \`answer_to_key\` is a record of the workspace.
- **The owner.** The definition's \`owner\` names the member who answers for the workflow (an account
  name; the publisher when left out). The owner is told when a step waits for its doer, and may
  publish the next version.
- **Three fields for the person.** \`work\` says what kind of work the question is: \`choose\`,
  \`approve\`, \`answer\` (in words), \`do\` (do something and say it is done) or \`provide\` (a value).
  The page and the notification word the question by it. \`about_key\` names the record the question
  is about, which the person sees beside it.
- **Escalation.** \`escalate: { "after_min": 240, "to": { "role": "admin" } }\`: when nobody answered
  in \`after_min\` minutes, the question goes to the people \`to\` names as well, once. The people first
  asked can still answer, and the step's \`timeout_min\` still ends it, so \`after_min\` must be less.
- **Who is told and who answers.** Each person the question is put to gets it in their own
  notifications, with a link to the run on the Workflows page. In \`aimeat_workflow_pending_inputs\`
  such a question has \`organism_id\`, \`ws\` and \`to\` (the members who may answer), and \`work\`,
  \`about_key\`, \`escalates_at\`, \`escalates_to\` and \`escalated_from\` when they apply. Relay the
  answer with \`aimeat_workflow_answer\` and the same \`organism_id\` and \`ws\`. Only a member in \`to\` may
  answer; anybody else gets \`NOT_ASKED\`. The answer is written as a record of the workspace, in the
  name of the member who answered, under the workspace's own write rules. When the workspace refuses
  the write, the step fails and the run's event lines say why, and so does the step's \`failure\` on
  the run (the workspace's code, such as \`SCHEMA_VALIDATION_FAILED\`, and its message). A personal
  workflow's answer that could not be written says why in the same \`failure\`. When the run is
  continued from that step, the question asked again says why the earlier answer was not kept.
- **What the members see.** Each run of a workspace workflow is a row of the workspace's row space
  \`workflow-run\` (row id = run id), and it carries the run's event lines: who started it, what each
  step produced, whom a question was put to, who answered. Members read it with the workspace row
  tools, and \`aimeat_workflow_get\`, \`aimeat_workflow_run_get\` with \`organism_id\` and \`ws\` read the run.

## 6. A loop that reached its limit

A workflow can repeat a block of steps with a \`while\` loop (skill \`set-up-content-pipeline\`). When
the loop has run its \`max\` rounds and its condition still holds, the run stops and asks the
workflow's owner: the person who owns a personal workflow, or the owner a workspace workflow names.
The question sits on the loop's last step (\`waiting-human\`, with \`human.loop\` naming the loop), and
\`aimeat_workflow_pending_inputs\` lists it with \`loop\` and \`deadline: null\`: it waits until the owner
answers or cancels the run. Relay the owner's choice with \`aimeat_workflow_answer\` on that step:

- \`picks: ["accept"]\`: the result as it is now is good enough. The loop ends and the run goes on.
- \`picks: ["more"]\` and \`other: "3"\`: run that many rounds more. No step of the run runs more than
  1000 times, the loops around and inside this one counted; the question says how many fit, a number
  past that is refused (400 \`BAD_ANSWER\`), and when none fit the option is not offered. Rounds added
  to a loop inside another stay with it in the next round of the outer loop.
- \`picks: ["stop"]\`: the run ends \`cancelled\`.

Exactly one pick: an answer with none, or with two, is refused and changes nothing. Tell the owner
how many rounds ran and what the last round produced before they choose. Nothing is written to a
key; the answer is on the run and in its log. In a workspace workflow whose owner has left, the
question goes to the member who published it, if that member still reads the workspace, and to the
organism's admins.

## 7. A run that reached its spending limit, or a loop that made no progress

A workflow whose loop or branches call AI has a spending limit (\`maxCostUsd\`). By default nothing
waits for a person: at the limit the run ends \`stopped\` and the owner is told, and a loop whose AI
steps produced exactly what they produced the round before ends and the run goes on. The owner chose
to be asked only when the definition says \`on_cost_limit: "ask"\` or \`on_no_progress: "ask"\`.

With \`on_cost_limit: "ask"\`, the step that would spend more waits (\`waiting-human\` with
\`human.cost\`: the limit, what was spent, the step's expected cost) and the same person as above is
asked. \`aimeat_workflow_pending_inputs\` lists it with \`cost\` and \`deadline: null\`. Tell the owner
what the run has spent and what it produced so far, then relay their choice:

- \`picks: ["raise"]\` and \`other: "2.50"\`: add that many US dollars to this run's limit only (above
  0, at most 10000). The definition does not change; the next run has the old limit again.
- \`picks: ["stop"]\`: the run ends \`cancelled\`.

Never pick an amount for the owner. The owner was told once already when the run spent 80 % of the
limit. With \`on_no_progress: "ask"\`, a loop whose AI steps produced exactly what they produced in
the round before asks too (\`human.noProgress\`): \`picks: ["continue"]\` runs another round,
\`picks: ["stop"]\` cancels the run. A wrong answer to either question is refused (400 \`BAD_ANSWER\`) and changes nothing. A
workflow saved before it needed a limit does not start at all (\`COST_CAP_REQUIRED\`; its trigger
records one \`refused\` run): there is no question to answer, the owner saves it again with a limit.

## The rule underneath

The decision step exists so that a person, not the system, makes the call. Keep it that way: ask in
plain words, relay exactly what they chose, and never answer for them because it is faster.
`,
};
