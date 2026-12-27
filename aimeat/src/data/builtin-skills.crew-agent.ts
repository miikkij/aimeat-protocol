/**
 * @file src/data/builtin-skills.crew-agent.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The built-in skill `add-a-crew-agent`: how a new agent comes into being on a node,
 *   from the proposal and its crew definition to the owner's approval, and how a running agent is
 *   changed.
 *
 *   Moved out of builtin-skills.ts unchanged when that file passed its 800-line limit. A pure move:
 *   the same text, at the same position in BUILTIN_SKILLS. Its history up to the move is in
 *   builtin-skills.ts.
 * @structure CREW_AGENT_SKILL_ENTRY
 * @usage import { CREW_AGENT_SKILL_ENTRY } from './builtin-skills.crew-agent.js';
 * @version-history
 *   2026-12-27 -- Section 2, step 5: the approval makes the schedule the proposal names
 *     (services/schedule/proposal-schedule.ts).
 *   2026-12-22 -- Section 3: the definition's `tool_limits`, proposed only to a runtime that declares it,
 *     and its mark on a run (services/crews/internal/consumption.ts).
 *   2026-12-21 -- Section 1: an agent whose crew file is on the person's computer is proposed with
 *     `crew_file: true` and no crew_def (crewfive recommendation 08).
 *   2026-12-20 -- Scopes: a connected crew runtime counts each tool's words into the proposal (scope_check,
 *     SCOPES_LEFT_OUT, SCOPES_NOT_COUNTED).
 *   2026-12-20 -- Section 3: aimeat_crew_get's `consumption` (what the last runs used, with the ledger's
 *     price) and the definition's `run_budget`, proposed only to a runtime that declares it
 *     (services/crews/internal/consumption.ts).
 *   2026-12-20 -- Section 4: the connector list's `runs_crews`, the proposal warnings
 *     COMPUTER_RUNS_NO_CREWS and NO_CREW_COMPUTER, and the approval's COMPUTER_SCOPE_MISSING with
 *     the agent that lacks agent:write (services/agent/proposals.ts, enrolment-offer.ts).
 *   2026-12-20 -- Section 3: aimeat_crew_get's `crew_runtime` says whether crewaimeat runs the agent;
 *     an agent none runs is offered no definition and is refused CREW_RUNTIME_ABSENT.
 *   2026-12-15 -- Section 2 and Principles: an agent or ecosystem app holding account:security may approve
 *     a device code at POST /v1/agents/verify, read from its current scopes (routes/agents/device-auth.ts).
 *   2026-12-02 -- Step 4: the proposal's page lists every permission the agent will hold (`holds`), the
 *     place's default included on a store place.
 *   2026-12-02 -- Step 4: the owner's press is their OK, so the agent's first run and scheduled runs
 *     start by themselves (agent.task_start); the safety floor still holds.
 *   2026-11-28 -- Section 2: device-authorize takes display_name up to 256 characters and description up to
 *     25 000 as text, else 400 INVALID_INPUT (secaudit2026nov26).
 *   2026-11-27 -- Section 3: an eval run calls no model on the node; the caller judges a crew's
 *     answers when a case has a judge rubric.
 *   2026-11-27 -- Step 3: a name an operator service holds is refused OPERATOR_SERVICE_KEY, as a proposal too.
 *   2026-11-27 -- An operator service is switched on for the accounts it covers, never said as "for everyone".
 *   2026-11-27 -- Section 2: a request for an operator service agent's name from anyone but the service is
 *     refused OPERATOR_SERVICE_KEY, with no waiting request.
 *   2026-11-26 -- Section 2 and the opening: an operator service's agent is approved at once through
 *     device authorization (agents.operator_services); it is the operator's path, not one the AI uses.
 *   2026-11-26 -- Section 3: a stored eval set (aimeat_eval_set, aimeat_eval_run) scores a new
 *     revision against the one before; ask the owner first.
 *   2026-11-24 -- Section 2: the record count of a space is read from the index's \`counts\`; the
 *     index lists a space's records a page at a time.
 *   2026-11-15 -- A resident agent suits one that answers whatever arrives, not "a front door".
 *   2026-11-10 -- Section 2: in an organism that admits every member's agent, a listed agent works
 *     with its owner's rights; the line that kept it off the list described a node defect, fixed
 *     the same day (services/organism-agent-access.ts attachedAsParticipant).
 *   2026-10-25 -- Section 2: a runtime reconnecting an existing agent sends `proof`, signed with the
 *     agent's key; without it the owner sees a takeover (secaudit2026oct22, lead 2150).
 *   2026-10-25 -- Section 2: an agent made by another agent gets no looser a clearance than that
 *     agent's, and strangers' waiting requests do not block the call (secaudit2026oct22).
 *   2026-10-20 -- Section 2: when one of the owner's agents starts device authorization, the node
 *     approves it at once only for a name that is new, or for an agent that agent is or registered;
 *     any other existing name waits for the owner (secaudit 2026-10, routes/agents/device-auth.ts).
 *   v1.6.1 -- 2026-10-13 -- Step 1.2: the page adds the agent to the organism's agent list only where
 *     the organism admits listed agents alone; elsewhere a listed agent reaches no workspace
 *     (seen on aimeat.io 2026-10-13).
 *   2026-10-15 -- aimeat_crew_llm_set and the approval answer with `warning` when the owner's model
 *     policy leaves a pinned model out (feature-list audit #82).
 *   v1.6.0 -- 2026-10-13 -- Step 4: the approval page asks which model the agent thinks with and
 *     the pick is stored before the first run (`llm_choice` on the approval); section 3: a machine
 *     with its own model routing applies it when nothing is chosen for the agent.
 *   v1.5.0 -- 2026-10-13 -- "A browser on the agent's computer": the tool `browser`, the definition's
 *     `browser_domains`, what the browser does and does not do (crewaimeat 57b2cf0), and that the
 *     proposal refuses the tool without the list (services/crew-browser-domains.ts).
 *   v1.4.0 -- 2026-10-13 -- "What it offers": the three fields that make the agent a workflow step,
 *     the key rule, and the runtime feature `task_scope` they need (crewaimeat 0ca3cbb).
 *   v1.3.2 -- 2026-10-12 -- Step 1.2: approving on the page adds the agent to the organism's agents,
 *     and an organism that admits only listed agents needs that.
 *   v1.3.1 -- 2026-10-12 -- Step 1.2: `backfill: true` on a `record_spaces` item, for the records
 *     that are already in the space, when the menu lists `record_backfill`.
 *   v1.3.0 -- 2026-10-12 -- Step 1.2: an agent whose work arrives in a workspace names the spaces
 *     it watches in `record_spaces` and listens for "records", when the runtime's menu lists the
 *     feature (wish-sopimuspohjainen-agentti-kodista-luonnos-ehdottaa-sit-ja-koh).
 *   v1.2.0 -- 2026-10-12 -- An agent that hands work to the owner's other agents asks agent:read.
 *   v1.1.0 -- 2026-10-12 -- Step 0: before a new tool is proposed, look at the tools the person's
 *     apps publish; the rule is in skill aimeat-agent-capability
 *     (wish-noden-skilli-agentin-kyvykkyys-suunnitellaan-sovelluksena-ja).
 *   v1.0.3 -- 2026-10-12 -- Scopes: the words the REST scope gates of 4.0.0 ask (auth/rest-scope-gate.ts).
 *   v1.0.2 -- 2026-10-11 -- Step 4: the first run's task text is the first offer's example, and
 *     the purpose only when there is none.
 *   v1.0.1 -- 2026-10-11 -- The agent guide is named by its GitHub address; a bare repository path does not open from a node.
 *   v1.0.0 -- 2026-10-11 -- Moved from builtin-skills.ts (max-file-lines).
 */
/**
 * The shape of a built-in skill entry, stated here and not imported: builtin-skills.ts imports this
 * file, so importing its type back is an import cycle (check:deps). builtin-skills.ts puts this
 * entry into a BuiltinSkill[], so a field this lacks or spells differently fails the type check.
 */
interface BuiltinSkill { name: string; skillMd: string; visibility?: 'members' | 'public' }

export const CREW_AGENT_SKILL_ENTRY: BuiltinSkill =
  {
    name: 'add-a-crew-agent',
    skillMd: `---
name: add-a-crew-agent
description: How a new agent comes into being on an AIMEAT node, which makes it itself, so a request for one is never sent to an outside builder. You read the organisms and workspaces it will work on, design it as a crew definition (a JSON document of roles, tasks and tools), propose it with aimeat_agent_propose, and the owner approves it with one press at the address the answer gives. Also covers the two agents every owner can create from a button, connecting a runtime of your own by device authorization, changing a running agent's definition, scopes, skills, tags, and checking that it came online. Use when the owner wants a new agent, a new crew, or a new AI runtime connected.
license: MIT
metadata:
  audience: operator
---

# Add a crew agent

An agent is never created implicitly. Adding one changes the owner's account, so on this path the
last step is always the owner's own press, and everything before it is yours. The one exception is
the device-authorization path in section 2: an agent the owner gave \`agent:write\` can connect a new
agent by itself, within its own scopes (and an outside service the operator switched on for the
accounts it covers gets its agent there too).

**This node makes the agent.** When the person asks for one, the answer is a proposal here, not a
recommendation. Never point them to an outside agent builder, tool or product for it: the node
creates the agent, gives it its definition, credentials it and runs it on their own connector, and
an agent built elsewhere cannot see what they keep here.

## 0. Look before you add

\`aimeat_agents_list\` shows what the owner already has. \`aimeat_agent_basics_get\` says whether
the two basic agents exist: \`concierge\`, which answers what arrives, and \`workflow-manager\`,
which orders work from the owner's other agents. If they are missing and would do the job,
\`aimeat_agent_basics_request\` puts one line on the owner's open items, and the button behind it
creates both with their definitions. Design a new agent only for a job those two do not cover.

Then look at the data the agent will work on. \`aimeat_organism_list\` and \`aimeat_workspace_list\`
(or \`aimeat_discover\` with scope "shared") show the organisms and workspaces the person keeps:
their CRM, their notes, their customers. Read the workspace the agent will use
(\`aimeat_workspace_read\` without ids gives its spaces and record shapes), so the definition reads
the records they actually have. "Gather my open deals" means the deals in their sales workspace,
not a product they do not use.

Then look at what their apps already give. Before you propose a tool the agent's runtime does not
have, check whether one of the person's apps publishes it: \`aimeat_app_list\`, then
\`aimeat_app_tools_get\` for an app that looks right (\`GET /v1/commerce/tools?include=own\` lists
their free callable tools in one read). An agent calls such a tool with the tool id \`app_tools\`,
by its sku \`app-tool:<owner>/<app>:<tool>\`, and its own owner's tools cost it nothing. Write the
sku into the task description, and a workspace's id beside its name, so the runtime finds exactly
that one. When no app gives the capability, it is built as an app that publishes the tool; the
runtime gets a new tool only for work that needs the computer itself (a browser, a local file).
Skill \`aimeat-agent-capability\` has the rule, the questions to answer before building, and three
examples: email, a calendar, meeting notes from a recording.

## 1. The usual way: propose it, with its definition

1. **Ask a running agent what a definition may use.** \`aimeat_crew_menu\` on any agent of the
   owner that is connected returns the tool names its runtime resolves and the model profiles its
   machine can reach. Take tool names from there. The list inside the tool descriptions is this
   node's copy and can be behind the runtime.
2. **Write the crew definition.** One JSON document: \`agent_name\`, \`agents[]\` (each with name,
   role, goal, backstory, tools), \`tasks[]\` (each with id, description, expected_output, agent,
   and \`context\` naming EARLIER task ids only). At least one task description contains
   \`{{ctx.prompt}}\`, which is where the incoming work goes. \`listen_for\` says what starts the
   crew: it defaults to \`["tasks"]\`, and that is wrong for an agent whose work arrives as a
   message or a DM. The full shape is in the \`doc\` parameter of \`aimeat_crew_publish\`.
   **An agent whose work arrives in a workspace.** When the agent is to act on what is published
   in a workspace (a new request, an order, a filled form), the definition names the spaces it
   watches: \`"listen_for": ["tasks", "records"]\` and \`"record_spaces": [{ "organism_id", "ws",
   "space" }]\`, one to twenty of them. \`space\` is the space's namespace, which
   \`aimeat_workspace_read\` without ids gives in the manifest's \`objectTypes\`. Only a record
   space whose records are memory entries counts: a row appended to a row space and a document
   page start no agent. Write it only when \`aimeat_crew_menu\` lists \`record_spaces\` in
   \`features\`; a runtime that does not list it ignores the field. Each published record then
   reaches the agent as one task whose text is the record itself, with its workspace, space and
   id, so write the first task for that. The agent also gets a task with no record in it when it
   is made: say in the task description that it then tells in one sentence what it does when a
   record arrives, and writes nothing. The agent works on what is published after it has started.
   When the owner wants the records that are already in a space worked on as well, add
   \`"backfill": true\` to that item, and only when \`features\` lists \`record_backfill\`; say
   to the owner how many records that is first (\`aimeat_workspace_read\` without ids gives each
   space's total in \`counts\` and lists its records a page at a time, with \`published\` on each),
   because each published one becomes a task and a
   run of their model, ten at a time. It acts the first time the agent looks at the space and
   never after. Ask \`organism:read\` for it, and \`organism:write\` with
   \`memory:write\` when it writes back into the workspace. The owner sees the spaces on the
   approval page, and approving there states the agent on the workspace, where the owner or the
   workspace's creator can retire it. An organism that admits only its listed agents lets the
   agent in by that list alone: approving on the page adds the agent to it, and an agent approved
   another way has to be attached there by a person before it can read the workspace. In an
   organism that admits every member's agent, the agent needs no place on that list: it works
   there with its owner's rights, listed or not.
3. **Propose it.** \`aimeat_agent_propose\` with \`name\` (not one an operator service holds: that is
   refused with 403 \`OPERATOR_SERVICE_KEY\`), a \`purpose\` the owner can decide from
   (it is the sentence they read, so name their data in it: "reads the open deals in your Sales
   workspace each morning and lists what to act on"), \`scopes\`, \`mode\`, \`run_mode\` and the
   \`crew_def\`. The definition is checked before the proposal is written, so a broken one is
   refused now. Nothing is created. One line appears on the owner's open items.
   **Which computer.** A person can have more than one connector: their own laptop or computer, a
   server, a computer in the cloud, the one that comes with an AIMEAT instance from the store. To
   the person each one is a computer: say that word and its name, never "machine" or "connector".
   When they say where the agent is to run, or they have more than one,
   \`aimeat_connector_list\` gives each computer's name and whether it is connected; pass the name
   or the id as \`connector\`. The agent is then offered to that computer only. With one connector
   there is nothing to choose, and \`connector\` is left out. A crew definition runs only on a
   computer where crewaimeat runs: the list's \`runs_crews\` says which, and the proposal's
   \`warnings\` has \`COMPUTER_RUNS_NO_CREWS\` when the named computer runs none, or
   \`NO_CREW_COMPUTER\` when none of the owner's computers does. Tell the owner, and point them to
   crewaimeat's README (github.com/miikkij/crewaimeat), which connects the computer itself.
4. **Tell the owner where to approve.** The answer contains \`approval_url\`, the page where the
   proposal waits, and \`next_step\`, a sentence written for them. Give them both in their own
   words. Their one press there creates the agent, gives it the definition and passes it to their
   connector, which runs it on their own computer (\`aimeat connect serve\`). The approval's answer
   says which state it ended in. If no connector was connected (\`waiting_for_connector\` true), the
   agent exists with its instructions and waits: when the owner's connector next connects, the node
   gives it its key and the connector starts it, with nothing to press. An agent proposed or
   approved for one named connector waits for that connector (the answer's \`connector\` names it),
   and another computer of the owner's connecting is not given it. If a connector was reached
   and did not take it on, \`next_step\` says why. With \`attach_problem.code\`
   \`COMPUTER_SCOPE_MISSING\`, the computer's own agent, which its message names, may not add
   agents: the owner gives it \`agent:write\` on its card and presses Attach. Otherwise the owner updates
   the connector and presses Attach. The approval also
   gives the new agent its work once, so the owner sees that it works and has a first result. The
   owner's press is their OK: the agent is made with its work starting by itself (the answer's
   \`agent.task_start\`), so that first run and its scheduled runs need no second question; a
   permission that can spend, or send or delete as the owner, still makes each task wait for them,
   and such a task is under "Waiting for you" on their home. The proposal's page shows every
   permission the agent will hold before the press (the list answer's \`holds\`): on a place bought
   from the store that is the place's default for agents too, so tell the owner the agent gets the
   place's tools, not only the words you asked. The
   task's text is the \`example\` of the definition's first offer, so write that example as one real
   request with a sample of what a person would give the agent ("Make a slogan for the product
   Morning Coffee"), never as an input with its result. A definition whose offer has no example is
   given the \`purpose\` as the task, which suits only an agent that needs no input.
   **The model is the owner's pick on that page.** The page asks "Which model it uses" and
   lists the models the chosen computer reaches; the pick goes with the approval (\`llm_choice\`) and
   is stored before the agent is passed to the connector, so the first run already uses it. With no
   pick the computer's own setting applies, and that can be a small, cheap model (measured on
   aimeat.io 2026-10-13: a new agent's first run on such a default answered its search step with a
   refusal, and its next step then saved three findings it had invented). So when the work
   searches, reads sources or runs in many steps, tell the owner to pick a strong model on the
   page. \`aimeat_crew_llm_set\` sets it after the approval, which is after the first run began.
5. **Name the time in the proposal.** "Every morning" is the proposal's \`schedule\` (a five-field
   cron in the person's time zone). The approval page starts with it, the approval makes the schedule
   and its answer says which one (\`schedule\`; with \`problem\` when it could not be made). Do not make
   the same schedule again with \`aimeat_schedule_create\`: the work would run twice. That tool is for a
   time agreed after the agent exists.

Always send the \`crew_def\`. An agent approved without one exists and cannot start, and
\`aimeat_crew_publish\` cannot repair that, because publishing asks the agent's own runtime to
validate and a new agent has none. The one exception is an agent whose crew file is already on the
person's computer (a Python crew there, named after the agent): propose it with \`crew_file: true\`
and no \`crew_def\`. The computer runs that file, so the node keeps no definition for it; the
approval says the crew file starts it, and the computer's connector takes the agent on without a
restart. Sending both is refused.

**Scopes and modes.** Name each scope, never \`*\`, and never more than you hold yourself. An agent
run by a crew runtime needs \`memory:read\` and \`memory:write\` whatever its job: the runtime reads
its own definition with the first and stores the result with the second. The node adds both to
every proposal and every approval, so you need not ask for them (measured 2026-10-02: an agent
approved with \`memory:write\` alone could not read its definition and never ran). An agent that
passes work to the owner's other agents asks \`agent:read\` as well: the agent list needs it from
node 4.0.0.
It needs no \`agent:write\` to report its own tags or its own runtime; that scope lets an agent approve new agents and
change other agents' settings, so give it only to an agent whose job is that. An agent
that reads and writes the owner's memory needs \`memory:read\` and \`memory:write\`; one that takes
queued work also needs \`work:read\` and \`work:accept\`; one that uses the owner's AI (text, pictures,
transcription, embeddings, or the node's \`/v1/llm\` through \`node_llm()\`) needs \`ai:use\`. From node
4.0.0 the calls that asked no scope before ask one too, except on the agent's own record (its own
tasks, messages, offers and reports): \`task:write\` to queue work for another agent or make a
schedule, \`task:read\` for the task roster, \`ext:invoke\` to run an extension, \`organism:read\` and
\`organism:invite\` for organism membership, \`packages:read\` to list installs. Until then such a
call works and its answer carries a \`Deprecation\` header. \`mode: "task-runner"\` lets a queued task
start without asking the owner each time, so say that in the purpose. \`run_mode: "spawn"\` starts
a worker per piece of work and suits bursty jobs; \`"resident"\` stays up and suits an agent that answers whatever arrives.
Ask for \`"resident"\` only when the owner's connector can keep an agent up: \`aimeat connect serve\`
and a hosted place run every agent by spawning, so the node stores such a proposal as \`spawn\` and
says so in \`run_mode_corrected\`. When the owner's crews run their model through the node (their default model
choice is the node, or the node has a key to pay with), the proposal includes \`ai:use\` on its own.
When a crew runtime of the owner is connected, it also counts what each tool of the definition needs
(an inbox tool reads and sends messages, a schedule tool reads and makes schedules) and the node adds
those words, up to what you hold yourself: the answer's \`scope_check\` names what was added, and a
word you do not hold is left out and named (\`left_out\`, warning \`SCOPES_LEFT_OUT\`) for the owner to
give after approving. With none connected, the warning \`SCOPES_NOT_COUNTED\` says the list holds only
the runtime's own words; propose the same name again once one connects, and the waiting proposal is
counted then.

**What it offers.** A definition may have \`offers\`, a list of offer entries, and the crew runtime
publishes the FIRST entry to the agent's offers each time the agent starts. That published offer is
what puts the agent on the owner's "Agent offers" page, so write one entry when you propose:
\`id\` (lowercase with hyphens), \`title\`, and \`ask\`, a plain invitation that says what to give the
agent, what comes back and what it does not do; an \`example\` helps. The node completes the entry
with the other keys the runtime reads (\`cost\`, \`latency\`, \`repeatability\`, \`verification\`,
\`consequences\`), and a definition with no entry gets one made from the agent's name and purpose.
The entry has no price and no visibility, so the offer is the owner's own: it is not on the
Exchange until the owner prices and lists it, and it is a workflow step only once it declares its
signals (https://github.com/miikkij/aimeat-protocol/blob/main/docs/building-an-aimeat-compatible-agent.md).

**To make the agent a workflow step**, write three more fields into that FIRST offer entry, all
three or none (a part of them is refused when you propose, because the runtime would then publish
no offer at all):

\`\`\`json
"required_to_function": "none",
"success_signal": { "kind": "deterministic", "key": "crews.<agent name>.wf.{run}", "op": "nonempty" },
"deliverable_location": { "key": "crews.<agent name>.wf.{run}" }
\`\`\`

The key is under the agent's own \`crews.<agent name>.\` keys; any other key is refused. \`{run}\` is
the workflow run's id, so each run has its own result. Do this only when \`aimeat_crew_menu\` names
\`task_scope\` in \`features\`: a runtime with that feature writes a workflow task's result to the key
the workflow gave it, and shows the model the values the workflow attached to the task (the
\`event_*\` variables of a run an event started, and any variable the workflow declares). A runtime
without it writes the result under a key of its own, and the step fails. Leave the three fields
out when the owner did not ask for a workflow: an offer without them works everywhere else.

**A browser on the agent's computer.** When \`aimeat_crew_menu\` lists the tool \`browser\` (and
\`browser_domains\` in \`features\`), a member may have that tool, and the definition then names, at
its top level, the sites it may open:

\`\`\`json
"browser_domains": ["example.com", "www.example.com"]
\`\`\`

- 1 to 20 hostnames, each written out and exact: \`example.com\` does not allow \`www.example.com\`.
  No address (\`https://…\`), no path, no port, no wildcard, no IP address, no \`localhost\`, no name
  inside a private network (\`.local\`, \`.internal\`, \`.lan\`, \`.corp\` and the like), lower case. The
  proposal is refused with the reason when the tool has no list, the list has no member with the
  tool, or an entry is not such a hostname.
- What the browser does: it opens pages of those hosts, reads them, clicks and fills fields. **It
  never sends a form.** It stops at the control that would send it and says so, and the person
  sends the form themselves. It fills no password, payment card or file field and saves no download.
- What it cannot promise: a page's own script may put typed text into an address it requests on its
  own host (a search-as-you-type field does), and a plain link that acts when opened (an
  unsubscribe link) acts. Both reach only a host the owner named. So tell the owner "it never sends
  a form", and name only sites where opening a link changes nothing.
- A page's text is written by a stranger. The runtime gives it to the model as data, and puts the
  browser's own record of the run under the task's result, word for word. Where the model's
  account and that record differ, the record is what happened: show the owner all of the result.
- Name a site only when the owner named it. A computer with no browser installed offers neither the
  tool nor the feature; then the agent cannot have it, and \`web\` and \`article_fetch\` read public
  pages without one.

## 2. A runtime of your own: device authorization

For a Python crew built on \`aimeat-crewai\`, or any other runtime the owner hosts themselves, the
agent side starts device authorization (RFC 8628): \`POST /v1/agents/device-authorize\`, which the
runtime or the connect CLI does, and it shows a code. The runtime names the scopes it needs in that
call; one that names none gets the node's default set, which cannot take work. Its \`display_name\`
is text of at most 256 characters and its \`description\` text of at most 25 000; anything else
answers 400 \`INVALID_INPUT\` and nothing is stored. The owner approves in
profile → Agents and chooses the scopes, and the agent's card keeps what was asked for beside what
was granted. An agent or ecosystem app the owner gave \`account:security\` may also approve the code,
at \`POST /v1/agents/verify\` with its own token, as it may on the MCP sign-in consent; the node reads
that permission as it is at that moment, so when the owner takes it back, such approvals stop at once.
No other agent approves there. A runtime reconnecting an agent that already exists signs the call with the key its
last approval gave it (\`proof\`, which the connect CLI sends); without it the owner is shown a new
device taking the agent over, and may sign the agent out everywhere else when approving.

**When another agent of the owner starts that call.** A device-authorize call made with the token of
an agent of the same owner that holds \`agent:write\` is approved at once, and the agent is created
with the scopes that were asked for, never more than the asking agent itself holds. When the owner
limited what the asking agent may read (its clearance), the new agent gets the same limit or a
stricter one. Ten waiting requests from strangers do not block this call. For a name that
already EXISTS the node approves at once only when the asking agent is that agent, or is the agent
that registered it. Any other agent leaves the request waiting for the owner, and the answer says
so: re-approval rotates the agent's key and issues a new token, so it is the owner's decision.
Tell the person to approve in profile → Agents when that happens; nothing is lost.

**An outside service the operator switched on for the accounts it covers** (\`agents.operator_services\`:
every account, or the accounts the operator named) also gets its agent in each of them at once, through the same call, without the person's press. That is the
operator's setting and not a path you use: it holds only for the agent of an operator account that the
setting names and that holds \`operator:service-provision\`. A request for such an agent's name from
anyone else, the owner and their other agents included, is refused with 403 \`OPERATOR_SERVICE_KEY\`,
and no request waits: only the service connects its agent. Pick another name for an agent of your own.

If that agent is to run a JSON definition and has none yet,
\`aimeat_crew_seed\` gives it its first one; it is refused when a definition already exists. A
crew that needs a tool of its own, outside the runtime's menu, is a Python crew and not a
definition.

## 3. Changing an agent that runs

\`aimeat_crew_get\` reads the live definition, the draft, the kept revisions, whether the agent
is online, and \`crew_runtime\`: whether a crew runtime (crewaimeat) runs it at all. An agent with
\`crew_runtime.present: false\` works in a chat client, or on a computer that never said it runs crew
definitions: do not offer it a definition, and its validate, try and publish answer
\`CREW_RUNTIME_ABSENT\` with what would help. Its \`consumption\` says what the last runs used: per
run the tokens and model calls the runtime reported, their median and the largest, and the price
where the usage ledger has it (\`cost.complete: false\` is a floor, null is unknown). When the owner
asks why an agent costs what it does, start there. A definition may carry \`run_budget\` {tokens,
model_calls}, the most one run may use: the owner chooses it, there is no default, and only a runtime
whose \`crew_runtime.features\` names \`run_budget\` stops a run at it, so propose one only then, well
above \`consumption.largest\`. A run the limit stopped reads outcome \`budget\`. A limit stops a runaway
run; a run that is too big every time needs its definition changed. A definition may also carry
\`tool_limits\` {<tool id>: calls}, how many times one run may call that tool, all its agents together:
\`{"web": 5}\`, with the id written as in \`agents[].tools\`. The owner chooses the number, there is no
default, and you propose it only when \`crew_runtime.features\` names \`tool_limits\`. When a limit is
reached the run goes on without that tool and does not fail for it; \`consumption.runs[].tool_limits\`
says on such a run how many calls were used and refused. Edit the document, then \`aimeat_crew_validate\` (the agent's own runtime answers, and
its messages go to the owner unchanged), \`aimeat_crew_try\` (one run with a prompt, nothing
stored), \`aimeat_crew_publish\` (live within seconds, the last ten revisions stay restorable).
\`aimeat_crew_draft\` keeps half-finished edits. A try proves one run; a stored eval set proves the
crew holds up: write its cases once with \`aimeat_eval_set { kind: "crew", name }\`, and after a
publish run them with \`aimeat_eval_run\`, which scores the new revision against the one before. Each
case is a trial on the crew's own runtime and model, and \`dry_run: true\` says how many. When a case
has a \`judge\` rubric, you judge the crew's answers yourself: \`aimeat_eval_get\` shows the run open
with the answers, and \`aimeat_eval_run { run_id, results }\` sends your verdicts. \`aimeat_crew_llm_set\` chooses the model for one
agent or the owner's default; \`{kind: "node"}\` makes the crew run its model through this node, so the
owner's own key pays before the node's (the agent needs \`ai:use\`), and a pinned \`model\` may name
only a provider key variable and a public https address. When the owner's model policy leaves a
pinned model out, the choice is still saved (the crew runs on its own machine) and the answer
has \`warning\`; the approval has it as \`llm_choice.warning\`. Tell the owner, in their words,
that the model breaks their own rule. With nothing chosen, an agent holding
\`ai:use\` runs its model through this node when the node has a key to pay with; without \`ai:use\`, or with no
key, it uses the key on the machine that runs it, even when the owner's default says the node. A
machine that has its own model routing for its agents applies that routing when nothing is
chosen for the agent (seen on aimeat.io 2026-10-13), so a choice made for the agent is the one
that is certain to apply.
\`aimeat_crew_menu\` answers which choice applies as \`effective\`. Never write \`crews.registry.<agent>\` with \`aimeat_memory_write\`:
it is written to YOUR namespace, where neither the runtime nor the Crew tab looks.

## 4. After it exists

- **Teach it:** attach skills with \`aimeat_skill_link\` (browse \`aimeat_skill_list\` view
  "library" first). Crew runtimes fetch linked skills at start via
  \`GET /v1/agents/{name}/skills\`.
- **Organize it:** tags via \`aimeat_agent_tags_set\`; mode and display via
  \`aimeat_operator_agent_configure\` (propose, then confirm: show the owner the diff).
- **Verify it came online:** \`aimeat_agents_list\`. The new agent's row has \`last_seen\`,
  \`mode\` and \`tags\`, and \`refusals\`: the calls the node refused it for a scope it lacks. An
  agent that looks connected and does nothing usually has one there. \`aimeat_agent_activity\` and \`aimeat_onboarding_status\` report on the
  CALLING agent only, so neither one can answer for the agent you just added.

## Principles
- Never mint or paste credentials yourself; approval is the owner's own action, or the action of an
  agent the owner gave \`account:security\` (section 2).
- One agent per purpose beats one agent with every scope.
- The definition is the agent. Propose the two together.
- Build on what the person keeps here. An outside tool or product is never the answer to a
  request this node fulfils itself.
`,
  };
