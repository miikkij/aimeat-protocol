/**
 * @file src/data/builtin-skills.recurring-work.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The `aimeat-recurring-work` built-in skill: what to do when somebody asks for
 *   something to happen regularly, before you build the mechanism yourself. Until 2026-09-19 it
 *   was called `hatchery-agent-requests`.
 *
 *   WHY THE NAME CHANGED. In July two tool descriptions pointed at an agent hatchery as the place
 *   where a person's agents were made and run. There is no agent hatchery: an agent is made with
 *   aimeat_agent_propose and a crew definition, which step 3 of the skill now says. The skill's
 *   subject is its first heading, "Somebody wants something to happen regularly", and every tool it
 *   names is live, so the content stayed and the name went.
 *
 *   HOW THE OLD NAME LEAVES A RUNNING NODE. It is on the list in builtin-skills.retired.ts, and the
 *   seeder removes a retired skill from a node that never edited it. For a few hours on 2026-09-19
 *   the old name was kept as a three-line text pointing here; the developer ruled that a skill
 *   named after something that does not exist is removed, not redirected.
 *
 *   WHY IT EXISTS. Two tool descriptions had been naming it since July: aimeat_schedule_create
 *   and aimeat_extension_install both told the reader to load the skill BEFORE
 *   they build, and the skill did not exist. Every agent that obeyed got NOT_FOUND and then built
 *   the thing the instruction was written to prevent, which is the most expensive kind of missing
 *   file: one that two other files promise.
 *
 *   Its own module because builtin-skills.ts was at the 800-line limit, the same reason
 *   builtin-skills.open-items.ts is separate. It also earns the separation: the two descriptions
 *   that point here are edited on their own rhythm, and when one of them changes what it promises,
 *   this is the file that has to agree with it.
 * @structure RECURRING_WORK_SKILL_ENTRIES (one skill; a list because builtin-skills.ts spreads it)
 * @usage
 *   import { RECURRING_WORK_SKILL_ENTRIES } from './builtin-skills.recurring-work.js';
 * @version-history
 *   2026-12-27 -- Section 4: the approval makes the schedule the proposal names.
 *   2026-12-26 -- Section 5: an ai schedule takes input_sources and deliver.
 *   2026-12-24 -- A workflow's timer: workflow:read lists it, workflow:write pauses and resumes it, and its time is
 *     changed by saving the workflow.
 *   2026-12-23 — Section 5: a sibling's function schedule waits for the owner too (security review portion 40).
 *   2026-12-23 — Section 5: `ai` and `function` need memory:write-as-owner when `output_key` holds a record no AI wrote (security review portion 33).
 *   2026-12-20 — Section 4: a connected crew runtime counts what each tool of the crew_def needs.
 *   2026-12-13 — The agent approval page's model field is named "Model" (it was "Which model it uses").
 *   2026-12-12 — Section 3 offers `kind: "function"` too; `daily_limit` caps an `ai` schedule only.
 *   2026-12-12 — Section 5: `kind: "function"`, an AI function on a clock (AI functions phase 2).
 *   2026-12-02 — Section 4: the proposal's page lists every permission the agent will hold.
 *   2026-12-02 — Section 4: the approval is the person's OK, so the first run and the scheduled runs
 *     start by themselves; a floor-held agent's waiting work is under "Waiting for you".
 *   2026-11-27 — aimeat_agent_propose: a name an operator service holds is refused OPERATOR_SERVICE_KEY.
 *   2026-11-05 — Section 5: an `ai` schedule's answer at `group` needs an output record that has a group (services/schedule-write.ts).
 *   2026-11-02 — Section 5: an agent_task schedule's `deliver: "owner"`, the node hands the result to the
 *     owner when the person was promised it (services/task-result-delivery.ts), and the target agent's
 *     notify tool goes out of its definition (services/crews/delivery-crew.ts).
 *   2026-11-01 — Sections 4 and 5: `kind: "dataproduct"`, one data product build each fire, made with the
 *     definition's own schedule (plan doc-mvwxcas3dom3, D9.5).
 *   2026-10-27 — Section 5: a sibling's new instruction to an ai schedule that reads more than the
 *     sibling may waits for the owner and answers approval_request (secaudit2026oct26).
 *   2026-10-25 — Section 5: aimeat_schedule_list lists the agents' schedules and those that target
 *     the caller; the app-made and outside-app-made ones need workflow:read (secaudit2026oct22).
 *   2026-10-21 — Section 5 says which older app-made schedules keep running as before (the unknown-app
 *     maker counts as the owner; kept app extension schedules fire and run now).
 *   2026-10-21 — Section 5: the `extension` kind needs `ext:invoke` on create, edit and run, and the
 *     `extension` and `agent_task` fires ask the maker again, as the `ai` fire does (secaudit 2026-10,
 *     services/schedule-gate.ts, services/schedule-actor.ts scheduleFireRefusal).
 *   2026-10-20 — Section 5: an `ai` schedule's `output_visibility` over REST is checked when it is
 *     saved, and a fire refuses when the maker is gone or lost the word its kind needs (secaudit
 *     2026-10, services/schedule-write.ts, services/scheduler-ai-job.ts, services/schedule-actor.ts).
 *   2026-10-20 — Section 5: a schedule belongs to its maker's kind. An agent reaches a sibling
 *     agent's schedules and no app-made or outside-app-made one, and a connected outside app
 *     reaches only its own (secaudit 2026-10, services/schedule-write.ts canManageSchedule).
 *   2026-10-16 — Section 5: editing and running a schedule need the word for its kind, as creating
 *     it does; a pause, rename or delete needs none (QA audit F08a-02).
 *   2026-12-20 — Section 4: the work runs in crewaimeat, and the proposal warns about a computer
 *     that runs no crew definitions (services/agent/proposals.ts computerWarnings).
 *   2026-10-15 — Section 4: the approval's llm_choice.warning when the person's model policy leaves
 *     the picked model out (feature-list audit #82).
 *   2026-10-15 — Says whose schedules update, trigger and delete reach: any agent-made one of the owner,
 *     never the owner's own; an app only its own (feature-list audit #85).
 *   v1.8.1 — 2026-10-13 — Section 4: the approval page asks which model the agent thinks with, and
 *     with no pick the computer's own setting applies, which can be a small model.
 *   v1.8.0 — 2026-10-11 — Section 5, putting the work on a clock: the schedule kinds and fields, the
 *     REST routes for an agent with no model, steps joined by memory keys, who starts a task a fire
 *     gives (the agent's task-start answer, not its mode alone) and the edge cases. Folded in from
 *     the Finnish scheduler guide of the package docs, a file the node never served, now deleted
 *     (docs audit 2026-10-11, D7).
 *   v1.7.2 — 2026-10-11 — Section 4: one `offers` entry in the definition puts the agent on the
 *     person's offers page; the node adds one when there is none.
 *   v1.7.3 — 2026-10-11 — Section 4: the first run's task text is the offer's example.
 *   v1.7.1 — 2026-10-11 — Section 4: the approval gives the new agent its work once, as a task with
 *     its name and its purpose (services/agent-first-run.ts).
 *   2026-10-11 — The word a person reads for a connector is "computer" (laptop, server, cloud, AIMEAT instance), never "machine" (Jouni, 2026-10-11).
 *   v1.7.0 — 2026-10-10 — Section 4: a person with more than one connector names the machine, with
 *     aimeat_connector_list and the proposal's `connector`.
 *   v1.6.2 — 2026-10-08 — Section 4: an agent approved without a connector waits and gets its key
 *     when the connector next connects.
 *   v1.6.1 — 2026-10-02 — Section 4: the node adds ai:use when the person's crews think through it,
 *     and a resident ask is stored as spawn where the connector cannot keep an agent up.
 *   v1.5.0 — 2026-10-02 — Section 4: the agent is proposed here and never sent elsewhere, built on
 *     the organisms and workspaces the person keeps, and the person is given the approval address.
 *   v1.4.0 — 2026-09-29 — `kind: "refinery"`, one mail refinery batch each fire.
 *   v1.3.0 — 2026-09-28 — `kind: "ai"` runs on the owner's AI providers; an ai step or job can make a
 *     picture or transcribe (op), and the capability is checked at setup (System 2 plan, V5).
 *   v1.2.0 — 2026-09-19 — The old name is gone for good (builtin-skills.retired.ts), and step 3
 *     names the way an agent is made today: aimeat_agent_propose with a crew definition.
 *   v1.1.0 — 2026-09-19 — Renamed to aimeat-recurring-work; the old name stays as a superseded stub.
 *   v1.0.1 — 2026-09-19 — `kind: "ai"` no longer claims the person's own OpenRouter key pays for
 *     it. The content audit of 2026-09-19 compared every claim in this skill with the code; the
 *     rest of it holds.
 *   v1.0.0 — 2026-08-23 — Initial.
 */
/**
 * The shape of a built-in skill entry, stated here and not imported: builtin-skills.ts imports this
 * file, so importing its type back is an import cycle (check:deps). builtin-skills.ts spreads these
 * entries into a BuiltinSkill[], so a field this lacks or spells differently fails the type check.
 */
interface BuiltinSkill { name: string; skillMd: string; visibility?: 'members' | 'public' }

const RECURRING_WORK_ENTRY: BuiltinSkill =
{
    name: 'aimeat-recurring-work',
    visibility: 'public',
    skillMd: `---
name: aimeat-recurring-work
description: What to do when someone asks for something to happen regularly ("every morning", "each week", "keep an eye on"). Find out whether they already have an agent that could do it and give the work to that agent, rather than building a fourth parallel implementation they will never find again. Covers how to look, how to give the work to an agent, and the two token-free options when there is no agent to give it to, and how to propose a new agent when the work needs one. Then how to put the work on a schedule, with the schedule kinds and their fields, the REST routes for an agent with no model in the loop, steps joined by memory keys, who starts a scheduled task, and what a fire does when an agent is offline or the last run is still going. Use before creating any schedule or installing any extension that runs on a schedule.
license: MIT
metadata:
  audience: agent
---

# Somebody wants something to happen regularly

Before you build anything: **find out whether they already have an agent that could do this.**

The failure this prevents is specific and common. A person asks for "a summary every Monday",
and the nearest tool is a schedule, so a schedule gets built over a memory key that nothing
writes. It runs. It stores nothing. It looks finished on every screen the person opens, and it
is the fourth place their weekly summary now half-exists. Nobody goes looking for the other
three.

## 1. Look first

\`aimeat_agents_list\` returns the owner's agents: name, mode, capabilities, tags and when each
was last seen. That list is the answer to "is there already something running for this person".

Read it for two things:

- **Is one of them already doing this?** Capabilities and tags usually say. If yes, the work is
  an addition to that agent, not a new mechanism.
- **Is one of them ALIVE?** \`last_seen\` is the test. An agent that has not been seen for weeks
  is a record, not a runtime, and giving it work means the work never happens.

An agent whose profile has a console address is hosted somewhere that actually runs it: a
fleet runtime, an agent console, the person's own daemon. That is the strongest signal you can get from
here, because it means something outside this node is keeping it alive.

## 2. Give the work to the agent

\`aimeat_task_create\` assigns a task to another agent of the SAME owner. That is the whole
mechanism, and it is enough:

- Say what the outcome is, not how to get it. The agent receiving this has its own tools and
  its own model, and they are probably not yours.
- Say where the result should be written — the memory key, the workspace space, the record shape.
- Say what "done" looks like, so the agent can close it rather than leaving it open forever.

To make it recur, a schedule of \`kind: "agent_task"\` queues that task on a schedule. Note what
that costs: the receiving agent spends its own tokens on its own account, and this node
measures none of it. Say so before you set it up, rather than after the first bill.

## 3. When there is no agent to give it to

Say that plainly first — "you have no agent running that could do this" is information, not a
failure, and the person may want to connect one before anything else. Connecting an AI they
already pay for is in the profile under Agents.

Then offer what the node itself can do, cheapest first:

- **\`kind: "extension"\`** — a sandboxed action on the node's own schedule. **Zero tokens**, no key
  of theirs, no account anywhere else. This is the right answer for fetch-and-store, for
  checking whether something changed, and for any tidying that needs no judgement.
- **\`kind: "ai"\`** — a server-side completion over memory keys, on **their own AI providers** (their
  routing picks which one), otherwise on the node's key while their allowance has something left, and
  on a free model once it is spent. Right when the work genuinely needs a model: summarising,
  translating, drafting. A workflow \`ai\` step or a background job can also make a picture
  (\`op: "image"\`) or transcribe a stored recording (\`op: "transcribe"\`, \`audio_key\`). Check the
  capability with \`aimeat_ai_capabilities\` when you set it up: a capability that is off when the run
  comes stops that step with a refusal that names what to set.
- **\`kind: "refinery"\`** — one batch of a mail refinery (\`input: { prefix }\`) each fire: the
  mailbox read, sorted and filed as workspace rows. Right when the recurring work is "go through my
  mail". It runs as you, so its mailbox must be one you connected. Skill: aimeat-refinery.
- **\`kind: "dataproduct"\`** — one build of a data product (\`input: { name }\`) each fire: a data
  package version built from the person's records, files, extension actions or other packages.
  Right when the recurring work is "keep this table up to date". Make it with the definition's own
  \`schedule\` (\`aimeat_dataproduct\` action \`define\`), which also removes it when the product goes;
  it runs as you and reads each source as you. Skill: aimeat-data-ownership, section 1.
- **\`kind: "function"\`** — one run of an AI function (\`function\` its id, \`input\`, \`output_key\`) each fire,
  on the payer's AI: the same named piece of work every time, its answer checked against the
  function's output shape and written to \`output_key\`. Right when the recurring work is one task a
  function already does ("score this week's offers"). It needs \`ai:use\`.

Prefer the extension whenever the work does not need reasoning. A model called on a schedule to do
something a script could do is a bill that arrives every week for no reason.

## 4. When the work needs an agent of its own

Some recurring work is more than one completion: several steps, tools, judgement about what was
found, something that answers when spoken to. Then propose a new agent, here. This node makes it,
so never point the person to an outside agent builder, tool or product for it.

First read what it will work on: \`aimeat_organism_list\` and \`aimeat_workspace_list\` (or
\`aimeat_discover\` with scope "shared") show the organisms and workspaces they keep. "Every
morning, gather my open deals" is about the deals in their own sales workspace, so read that
workspace's record shape and design the agent for it.

\`aimeat_agent_propose\` takes a name (one the person's agents do not have, and not one an operator
service holds: that is refused with 403 \`OPERATOR_SERVICE_KEY\`, so pick another), a \`purpose\` the
person can decide from (name their data in it), the scopes the agent needs (never more than you hold yourself; the node adds \`memory:read\`
and \`memory:write\`, which a crew runtime needs for itself, \`ai:use\` when the person's crews
use this node's AI, and, when a crew runtime of theirs is connected, what each tool of the
\`crew_def\` needs, up to what you hold) and a \`crew_def\`, the JSON document that says what the agent is: its
roles, its tasks and its tools. Leave \`run_mode\` out: a worker per piece of work is what the
person's connector runs, and a \`resident\` ask is stored as \`spawn\` with \`run_mode_corrected\`
saying so wherever the connector cannot keep an agent up. The call creates nothing.
It puts one line on the person's open items, and their press on it creates the agent, gives it the
definition and passes it to their connector to run. The answer contains \`approval_url\` and
\`next_step\`: give the person both, so they know where to press. Send the \`crew_def\` with the
proposal: an agent approved without one exists and cannot start. One \`offers\` entry in the
definition (\`id\`, \`title\`, \`ask\`) is what puts the agent on the person's "Agent offers" page once
it has started; the node adds one from the name and the purpose when the definition has none.

The approval gives the new agent its work once, as a task with its name and the offer's \`example\`
(its purpose when the offer has none), so the person sees a first result without waiting for the schedule.
Their press on the approval is their OK: the agent is made with its work starting by itself
(\`agent.task_start\` \`automatic\` in the answer), so the first run and every scheduled run start
without a second question. An agent that can spend money, or send or delete in their name, still
waits for them each time, and that work is listed under "Waiting for you" on their home with one
Start press (\`aimeat_home_waiting\`, kind \`agent_task\`). The proposal's page lists every permission
the agent will hold, the place's default included on a place bought from the store.

Put the time in the proposal's \`schedule\` (a five-field cron in the person's time zone): the approval
makes that schedule, so do not make it again afterwards, or the work runs twice. A time agreed later
is a schedule of \`kind: "agent_task"\` (section 5). How to write the definition and how to check it is
in the skill \`node:add-a-crew-agent\`.

Say what this needs before you propose it: a connector of theirs running on a computer of theirs,
and a model that computer can reach. Without the connector the agent is created and waits, and the
answer to the approval says so; when their connector next connects, the node gives the agent its
key and the connector starts it, with nothing for them to press. A person with more than one
connector says which computer: \`aimeat_connector_list\` names them, and the proposal's
\`connector\` holds the choice, so the agent waits for that computer and no other. The work runs
in crewaimeat: a computer without it starts nothing, and the proposal's \`warnings\` says so
(\`COMPUTER_RUNS_NO_CREWS\`, \`NO_CREW_COMPUTER\`).

Say which model the work needs, too. The approval page has a "Model" field that lists
the models the chosen computer reaches; the person's pick is stored before the first run. With no
pick the computer uses the model in its own settings, which can be a small one: tell a person
whose agent searches, reads sources or works in many steps to pick a strong model there. When the
person's own model policy leaves the picked model out, the agent is still made with it and the
approval says so in \`llm_choice.warning\`: tell the person.

## 5. Putting the work on a schedule

The node runs the schedule. A schedule fires while the agent that made it is offline, and the owner
sees every schedule and can pause or delete any of them.

\`aimeat_schedule_create\` takes \`kind\`, \`cron\` (five fields: \`"0 7 * * *"\` is 07:00 every day),
\`display_name\`, \`purpose\` (the owner reads it) and \`timezone\`. Give an IANA timezone
(\`"Europe/Helsinki"\`) to every daily schedule, or summer time moves it by an hour. Then, by kind:

| kind | Fields | The caller needs |
|---|---|---|
| \`ai\` | \`prompt\`, \`input_keys\` (the owner's memory keys given to the model), \`input_sources\` (lists of this node read fresh at each run: \`team_waiting\`, what waits for the owner in their teams, and \`late_invoices\`, their unpaid invoices past the due date), \`output_key\` (where the result is written, private), \`deliver: "owner"\` when the person was promised the answer | \`ai:use\`; \`organism:read\` for \`team_waiting\`, \`finance:read\` for \`late_invoices\`, \`notifications:send\` for \`deliver\`; an owner's or another agent's private record also needs \`memory:read-as-owner\`; an \`output_key\` that already holds a record no AI wrote needs \`memory:write-as-owner\`, a new key does not |
| \`agent_task\` | \`target_agent\` (an agent of the same owner; yourself when left out), \`task_title\`, \`task_description\`, \`deliver: "owner"\` when the person was promised the result | \`task:write\` |
| \`extension\` | \`extension_name\`, \`action_id\`, \`input\` (the action's parameters on every fire), \`instance_id\` | \`ext:invoke\` |
| \`refinery\` | \`input: { prefix }\` | \`connections:read-through\`, \`ai:use\`, \`organism:rows\`, \`memory:write\` |
| \`dataproduct\` | \`input: { name }\` (a data product you defined; better made with the definition's \`schedule\`) | \`storage:write\`, \`memory:write\` |
| \`function\` | \`function\` (the AI function's id, \`aifn:<owner>/<name>\`), \`function_version\` (left out, each fire runs its current version), \`input\` (checked against its input schema when the schedule is made), \`output_key\` (where its output object is written, private unless \`output_visibility\` says otherwise) | \`ai:use\`, \`memory:write\`; \`memory:write-as-owner\` as for \`ai\` |

**When the person was promised the result** ("it comes to your email every morning"), give the
\`agent_task\` or \`ai\` schedule \`deliver: "owner"\`. The node then sends each finished task's result,
or each answer, to the owner itself, into their bell and by email when they have a notification address, under a heading
with the date the node writes. Do not leave that promise to the agent's notify tool: a model can
forget the call, and it can get the date wrong. \`aimeat_schedule_update\` with \`deliver: "owner"\`
adds it to a schedule that has none, and \`"none"\` takes it off. Setting it also takes the notify
tool out of the target agent's crew definition, as a new revision the owner can restore: a model
that still called notify would send the result twice, or have the call refused and fail the run.

It answers \`schedule_id\`. \`aimeat_schedule_list\` lists the schedules you and your owner's other
agents made and the ones that target you (\`detail: true\` adds each one's prompt); with
\`workflow:read\` it also lists the ones an app or a connected outside app made, and the timers of your
owner's workflows. \`aimeat_schedule_update\` pauses (\`enabled: false\`), resumes, or changes the
cron, the timezone, the name or the prompt, \`aimeat_schedule_trigger\` runs one now, and
\`aimeat_schedule_delete\` removes it. These three reach any schedule an agent of your owner made, a
sibling's included, and no further: a schedule an app or a connected outside app made is that
maker's own, and so is one the owner made. An app and a connected outside app each reach only the
ones they made themselves. The timer of your owner's workflow has its time in the workflow: with
\`workflow:write\` you change the time, or take the timer off, with \`aimeat_workflow_save\` and another
trigger, pause and resume it with \`aimeat_schedule_update\`, and run the workflow now with
\`aimeat_workflow_run\`. Nobody is asked. Changing what a schedule does (its prompt, input, cron or timezone, or resuming it) and
running it now need the same permission as creating it, the last column above; pausing, renaming and
deleting need none. When you change the prompt or input of a sibling's \`ai\` schedule that reads
your owner's records you may not read yourself, or the input of a sibling's \`function\` schedule while
that sibling has a permission you do not have, the change is stored and the answer contains
\`approval_request\`: its next run waits for your owner's one press, and you hear the answer. Tell
your owner in one sentence what you changed and why. A schedule you run yourself, outside the node, can still be shown
to the owner: \`aimeat_schedule_report_internal\` lists it beside theirs, and the node does not run it.

**Over REST, for an agent with no model in the loop.** \`POST /v1/agents/{name}/schedules\` puts a
schedule on the named agent, and any token of the same owner may call it: the target is the path, not
the token. \`POST /v1/schedules\` takes the target in the body as \`agent_name\` (or \`target_agent\`,
or \`agent\`). An \`agent_task\` schedule needs the task, either \`task_template: { title,
description }\` or \`task_title\` and \`task_description\`. An agent of another owner answers 404
AGENT_NOT_FOUND. The rest is \`GET /v1/schedules\`, \`GET\`, \`PATCH\` and \`DELETE
/v1/schedules/{id}\`, and \`POST /v1/schedules/{id}/trigger\`. An \`ai\` schedule can name
\`output_visibility\` for its answer in the body; the node refuses a word memory does not use, and an
\`organism:<id>\` that names an organism the maker's account is not in, both when the schedule is
created and when it is edited. A schedule names no sharing group, so \`group\` is refused too unless
the record at \`output_key\` already has a group, which it then keeps: write that record once with
\`group_id\` first. With nothing named the answer stays private.

**Steps are joined by memory keys, not by order.** No schedule waits for another to finish. Put the
steps at different times (fetch at 06:00, write at 07:00), and name the exact memory key each step
reads and writes, in \`task_description\` and in \`input_keys\`, so each step finds what the one before
it left.

**Who starts a scheduled task.** An \`agent_task\` fire queues a task. It starts on its own only
when the agent's owner lets that agent start tasks by itself (\`aimeat_agent_task_start_set\`, or an
agent in \`task-runner\` mode when the owner has said nothing); otherwise it waits for the owner's OK
on each one. An agent that can spend money, send mail or delete as the owner always waits. The
\`ai\`, \`function\`, \`extension\`, \`refinery\` and \`dataproduct\` kinds need no agent at all, which makes them the choice for work
nobody should have to approve every morning.

**What a fire does when things are not ready.**

- The target agent is offline: the task waits in its queue and is picked up when it connects.
- The previous run is still going, or its task is still open: this fire is skipped.
- A fire missed while the node was down is not made up later. A "every morning" job skips that
  morning; it does not run at noon.
- The owner can cap a schedule: \`max_runs\` turns it off after that many runs, and \`daily_limit\`
  caps the day's AI spend in US dollars (an \`ai\` schedule only; a \`function\` schedule is bounded
  by the function's own limits and quota).
- The maker is gone, or lost the permission the kind needs. A schedule acts as whoever made it, and
  the node asks again at each fire. An \`ai\` or \`function\` schedule whose maker no longer holds \`ai:use\`, an
  \`extension\` one whose maker no longer holds \`ext:invoke\`, an \`agent_task\` one whose maker no
  longer holds \`task:write\`, and one that calls a connected outside app whose maker no longer holds
  \`work:request\`, do not run: the fire is logged as an error saying to approve the maker again or
  delete the schedule. An \`agent_task\` fire refused this way puts no task in the queue. The same
  happens when the agent or app that made it was deleted. Five failed runs in a row pause the
  schedule and the owner is told, so the fix is the maker's permission, not the cron. Two kinds of
  older schedule keep running as before: one an app made before 2026-10-05, which counts as the
  owner's, and an \`extension\` one an app made without \`ext:invoke\` before the node's 2026-10 security update, which still
  fires and can be run now; changing it needs the permission.

## The rule underneath all of this

**One capability, one place.** Before you build, ask what already exists for this person, and
add to it if anything does. A new mechanism needs a reason that survives the question "why is
this not part of the thing they already have".

And whatever you build: it belongs where the person will look for it. A schedule they cannot
find in their own agent surfaces is a thing that happens TO them rather than something they own.
`,
};

export const RECURRING_WORK_SKILL_ENTRIES: BuiltinSkill[] = [RECURRING_WORK_ENTRY];
