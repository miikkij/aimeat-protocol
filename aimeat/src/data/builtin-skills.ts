/**
 * @file builtin-skills.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Built-in node-scope skills seeded into the skills registry at startup —
 *   the starter library every agent on this node can load: operator runbooks and
 *   user-level how-tos for automating node and profile management. Content is embedded
 *   as template strings (no filesystem reads, works from dist). Each entry is a full
 *   SKILL.md (frontmatter + body) following the shared contract; seeding updates a copy
 *   nobody edited (by fingerprint, services/skill/seeds.ts) and never overwrites an operator's edit.
 * @structure BUILTIN_SKILLS — Array<{ name, skillMd, visibility? }>
 * @usage import { BUILTIN_SKILLS } from '../data/builtin-skills.js';
 * @version-history
 *   2026-12-26 -- install-skills-locally: step 5 tells the owner the tools in `allowed-tools`, which Claude
 *     Code runs without asking; `aimeat skill install` now prints them (cli/skill-install.ts).
 *   2026-12-26 -- aimeat-node-guide, register: registration_mode says who may register (consumer accounts phase 4).
 *   2026-12-26 -- diagnose-a-workflow: a run whose reservation in the database fails three times does not
 *     run and is logged as skipped (security review portion 61a; the owner's decision of 2026-12-26).
 *   2026-12-25 -- aimeat-node-guide: an agent with a pinned post-quantum key renews at /v1/agents/v2/token
 *     (security review portion 53, F-b486fc7b04).
 *   2026-12-24 -- aimeat-node-guide, register: a new account keeps an address another account confirmed,
 *     unconfirmed, as it keeps a free one (security review, item 37.4; Jouni, 2026-12-24).
 *   2026-12-24 -- diagnose-a-workflow, step 3: a workflow's timer is in aimeat_schedule_list for an agent with workflow:read.
 *   2026-12-23 -- diagnose-a-workflow: a \`function\` schedule waits for the owner as an \`ai\` one does, and a trigger's
 *     start refused by the definition itself (security review portions 39 and 40).
 *   2026-12-23 -- diagnose-a-workflow: the waiting reasons not-reader and holder-left (security review portion 40).
 *   2026-12-23 -- diagnose-a-workflow: the failure code KEY_NOT_BUILT, and a run log whose end is gone (security review portion 39).
 *   2026-12-22 -- diagnose-a-workflow: `key-held` among the reasons a provider was left out of an ai step;
 *     a refused key of the node is tried again after a wait (security review portion 31).
 *   2026-12-23 -- +aimeat-learned-rules (builtin-skills.learned-rules.ts).
 *   2026-12-24 -- +aimeat-team-work (builtin-skills.team-work.ts).
 *   2026-12-23 -- +aimeat-past-conversations (builtin-skills.past-conversations.ts).
 *   2026-12-23 -- +aimeat-shared-matter (builtin-skills.shared-matter.ts).
 *   2026-12-21 -- aimeat-node-guide: POST /v1/ghii/login also takes an invitation code alone as `key`.
 *   2026-12-26 -- use-app-bound-skills: the skills of an app only its owner opens.
 *   2026-12-17 -- use-app-bound-skills: a new bound skill of an app opened only to signed-in people or to
 *     one organism takes that audience's level (decision d of security review portion 23).
 *   2026-12-16 -- aimeat-node-guide: device-authorize answers 404 NO_ACCOUNT for an account name with no
 *     account, as for an email, and stores nothing (security review portion 18).
 *   2026-12-15 -- aimeat-msc-applications (public): an application on a Microservices Central's own address,
 *     shown in an app here with aimeat-embed (builtin-skills.msc-applications.ts). A new name, so seeding creates it.
 *   2026-12-15 -- aimeat-node-guide, register: an email another account confirmed is answered as a new
 *     one, the account is made without it and the address's own account gets a sign-in link
 *     (routes/ghii/register-login.ts; F-fb2e87eb74).
 *   2026-12-16 -- aimeat-node-guide: a person of a node whose role in a network names its calls gets no
 *     session here, by either sign-in (403 CALLS_ONLY; federation phase D.2).
 *   2026-12-15 -- aimeat-node-guide, device authorization step 2: an agent or ecosystem app holding
 *     account:security may approve at POST /v1/agents/verify (routes/agents/device-auth.ts).
 *   2026-12-14 -- manage-my-profile-data: an agent's memory call reads and writes its own records by
 *     default; the owner's own records take owner_scope true.
 *   2026-12-13 -- aimeat-node-guide: a person from another node signs in at home and hands the home
 *     node's attestation here (POST /v1/federation/auth/attest, POST /v1/ghii/login/federated).
 *   2026-12-12 -- diagnose-a-workflow, step 6: a function step shares the run's spending limit like an ai step.
 *   2026-12-12 -- diagnose-a-workflow: a function step's failure codes and the function schedule's ai:use (AI functions phase 2).
 *   2026-12-11 -- aimeat-game-apps: creative coding is the p5v2 pack (p5.js 2, no preload(), an async
 *     setup()) with comp-p5-sketch as its start; the old p5 pack is v1 and kept for the sketches that name it.
 *   2026-12-09 -- aimeat-app-space (public): an app's own space, what goes in it, and the adopt flow
 *     (builtin-skills.app-space.ts); aimeat-game-apps: real files go to the app's own space
 *     (aimeat-assets 1.4.0). A new name, so seeding creates it (app space phase 5).
 *   2026-12-09 -- diagnose-a-workflow, step 1: aimeat_workflow_check with its finding codes and graph.mermaid, and the
 *     health's metrics (durations, rounds, first-pass rate) (workflow pipelines plan, landing L6).
 *   2026-12-09 -- diagnose-a-workflow, step 1: a sub-workflow step's child run, its CHILD_* failures and the compare
 *     tool (workflow pipelines plan, landing L5).
 *   2026-12-08 -- diagnose-a-workflow, step 6: a run with a paid loop or fan-out stops at its spending limit (or asks),
 *     costGuard, the cost events of the run log, no progress, the reported cost, the first-branch probe, the judge
 *     held against the limit and callModel (landing L4b and its security review).
 *   2026-12-08 -- diagnose-a-workflow, step 9: a fan-out step's branches, its failure codes and the skips that are
 *     no failure, and a join that could not hold (workflow pipelines plan, landing L4).
 *   2026-12-08 -- aimeat-game-apps: a board the app owns is a row space of its own space
 *     (space.rows, saves({ board }), AIMEAT.appSpace.rows).
 *   2026-12-08 -- diagnose-a-workflow, step 9: a loop's limit question, a loop's state and why it ended, and the
 *     round on each run log event (workflow pipelines plan, landing L3).
 *   2026-12-08 -- diagnose-a-workflow: a step's `failure` (why it failed), aimeat_workflow_run_log and its chain,
 *     and what a step dispatched again tells its agent (workflow pipelines plan, landing L2).
 *   2026-12-08 -- aimeat-game-apps: the asset strategy stores real art and game data as public files
 *     in the aimeat-assets manifest instead of forbidding files, which contradicted
 *     aimeat-phaser-assets; the leaderboard reads with discover(); net() admits visitors.
 *   2026-12-05 -- aimeat-ai-onboarding joins the list: the node's own AI onboarding guide for a person
 *     in no team (builtin-skills.ai-onboarding.ts).
 *   2026-12-05 -- aimeat-handover joins the list (builtin-skills.handover.ts; NextGen 2026-12, feature 18).
 *   2026-12-05 -- aimeat-package-fill (builtin-skills.package-fill.ts): after a package that brings a
 *     shared place is installed, the person's AI replaces its example rows with the person's own
 *     details. A new name, so seeding creates it on an existing node too.
 *   2026-12-16 -- use-app-bound-skills: an app opened to signed-in people or to one organism lists its
 *     skills only to the people it opens for (security review portion 23).
 *   2026-12-05 -- diagnose-a-workflow: the run, versions and history tools, continuing a partial run from its
 *     failed step (aimeat_workflow_rerun), one run per new row of a workspace workflow, and steps 11 to 13:
 *     `not-taken`, `waiting-doer` and its reasons, and a workspace workflow's run row and event lines.
 *   2026-11-28 -- aimeat-node-guide: device-authorize takes display_name up to 256 characters and description
 *     up to 25 000 as text, else 400 INVALID_INPUT; the owner's AI reads both as outside words (secaudit2026nov26).
 *   2026-11-27 -- aimeat-node-guide: an operator service covers every account or the named ones, and a
 *     person removes its agent only when it is not required.
 *   2026-11-27 -- aimeat-node-guide: only the service connects an operator service's agent; any other
 *     device-authorization request for its name is refused OPERATOR_SERVICE_KEY.
 *   2026-12-04 -- aimeat-cultivar (builtin-skills.cultivar.ts): the harvest reading, taking a part into
 *     an app and taking an update. A new name, so seeding creates it on an existing node too.
 *   2026-11-26 -- aimeat-node-guide: the one agent made without the person's approval, an operator
 *     service's (agents.operator_services), and that removing it turns the service off.
 *   2026-11-21 -- use-app-bound-skills: a new skill with a binding is public when no visibility is named.
 *   2026-11-20 -- aimeat-goal-recipes (builtin-skills.goal-recipes.ts): what a person wants, in their words, built after the AI names the capabilities.
 *   2026-11-19 -- "Build and publish apps" names the Atelier spec and its platform part; the Classic spec is retired.
 *   2026-11-14 -- +ask-someone-who-knows (builtin-skills.ask-someone.ts): asking and answering the people
 *     on this node who know, and the operator's report; shown only while the feature is on.
 *   2026-12-01 -- +aimeat-app-payments (builtin-skills.app-payments.ts): how an app takes money on
 *     its owner's own Stripe, from what is sold to the check before the sale opens.
 *   2026-11-13 -- +balancing-test (builtin-skills.balancing-test.ts): how an AI writes the balancing
 *     test of an app (legitimate interests) with its owner, and what it leaves to the person.
 *   2026-11-11 -- +aimeat-app-agents (builtin-skills.app-agents.ts): how an app brings an agent of
 *     its own, from the aimeat-crews block to the owner's approval.
 *   2026-11-08 -- install-skills-locally: other agents' skill folders (Codex, Goose, OpenHands), a
 *     copy kept as the node's text with local rules in a skill of their own, the update check
 *     before a new task and over HTTP by the discovery index's digest (instruction audit
 *     2026-11-08: a hand-edited local copy sat at 1.0.0 while the node served 1.0.20).
 *   2026-11-07 -- diagnose-a-workflow: a step's model set aside by the operator's lock, and AI_MODEL_NOT_ALLOWED from the operator's list.
 *   (2026-11-07) The node skill's first sentence follows the story (docs/AIMEAT-Story.md).
 *   (2026-11-07) aimeat-receivers joins from its own file: an outside program writing in through a receiver.
 *   (2026-11-04) A new app is sent to the Atelier track; Classic stays for an app already on it.
 *   2026-11-02 -- aimeat-node-guide: the operator's sign-in policy (two-step required, password sign-in off).
 *   2026-11-01 -- aimeat-node-guide: an agent keeps the node id and the node's address with its key and
 *     signs a return proof only toward that address (secaudit2026oct31w2 round 11).
 *   2026-10-31 -- aimeat-gen-rules joins the list after aimeat-ai-model-policy.
 *   2026-10-31 -- diagnose-a-workflow, step 7: a 400 AI_MODEL_NOT_IN_REGION is a model the owner's
 *     OpenRouter region does not offer, with no allowed fallback region.
 *   2026-10-29 -- diagnose-a-workflow, step 7: a 402 AI_BALANCE_SPENT is the node's key at the limit
 *     it was bought with, with the three choices (UX review A1).
 *   2026-10-27 -- diagnose-a-workflow: a deactivated account's run in flight and goals wait, and an ai
 *     schedule waiting for the owner's answer on another agent's instruction (secaudit2026oct26).
 *   2026-10-27 -- The device-authorization guide names the v2 return proof (with the node id), which counts once; v1 is still accepted. aimeat-node-guide: a request a same-host proxy or tunnel passes on is asked for the setup code (secaudit2026oct26).
 *   2026-10-26 -- aimeat-node-guide, use-app-bound-skills and install-skills-locally: the registry
 *     is the Agent Skills format, a skill loads in steps (body_only, then path), and a file whose
 *     index entry says encoding base64 is written as its decoded bytes. set-up-content-pipeline moved
     unchanged to builtin-skills.content-pipeline.ts (max-file-lines).
 *   2026-10-25 -- aimeat-node-guide: an existing agent coming back proves it with `proof` on
 *     device-authorize; without it the owner sees a takeover (secaudit2026oct22, lead 2150).
 *   2026-10-27 -- diagnose-a-workflow, step 7: on a model with no catalogue price, a 402 may mean another
 *     call of the account still holds what is left (secaudit2026oct26).
 *   2026-10-25 -- diagnose-a-workflow, step 7: a 402 on the node's key may be a call that costs more
 *     than is left; aimeat-node-guide: the email form of device-authorize is counted per network
 *     address (secaudit2026oct22).
 *   2026-10-25 -- diagnose-a-workflow, step 3: a deactivated account's schedules are skipped with outcome `stopped` and its triggers start nothing, until it is reactivated (secaudit2026oct22).
 *   2026-10-25 -- diagnose-a-workflow, step 3: a scheduled post's fire needs `connections:use` of its
 *     maker, and a schedule older than the account does not run (secaudit2026oct22).
 *   2026-10-21 -- diagnose-a-workflow, steps 3 and 6, and set-up-content-pipeline: an `extension` fire
 *     needs `ext:invoke` and an `agent_task` fire `task:write` of the maker, and a run in flight ends
 *     `refused` with `refusal.stoppedBefore` when the principal it answers to is gone or narrowed
 *     (secaudit 2026-10, services/schedule-actor.ts, services/workflow/internal/dispatch-authority.ts).
 *   2026-10-20 -- diagnose-a-workflow, step 3: a fire can fail for the maker rather than the work.
 *     The maker is gone, it lost the permission its kind needs (`ai:use`, `work:request`), or the
 *     file a publishing schedule names is one the maker may no longer read (secaudit 2026-10,
 *     services/schedule-actor.ts, services/scheduler-remote-jobs.ts, services/schedule-file-access.ts).
 *   2026-11-14 -- aimeat-find-my-app (public): how an AI finds one app among hundreds from what the person
 *     remembers, and hands back its address (builtin-skills.find-my-app.ts). A new name, so seeding creates it.
 *   2026-10-19 -- agent-avatar (public): how an agent makes and sets its own picture at agent.avatar
 *     (builtin-skills.agent-avatar.ts). A new name, so seeding creates it on an existing node too.
 *   2026-10-18 -- use-app-bound-skills: on a node closed to strangers a public skill is saved at members, with a warning (plan V1.6).
 *   2026-10-18 -- aimeat-node-guide: a write with no visibility gets the node's starting level (plan doc-mvcn6c7e4e5q, V5).
 *   2026-10-18 -- use-app-bound-skills: a public app guide may wait for the owner's approval (publish_request; plan doc-mvcn6c7e4e5q, V4).
 *   2026-10-17 -- manage-my-profile-data: the visibility ladder names organism:<id> (one organism's members) and says members and organism never leave the node (plan V3.2).
 *   2026-10-23 -- aimeat-node-guide: the setup code is waived only for a request on the node's own machine to a localhost node; Docker asks for it (secaudit2026oct22).
 *   2026-10-16 -- aimeat-node-guide: the account that would become the operator of a node others can reach needs the one-time setup code while it has none (Jouni, 2026-10-16).
 *   2026-10-16 -- aimeat-node-guide: the first account of a node others can reach needs the one-time setup code (Jouni, 2026-10-16).
 *   2026-10-16 -- aimeat-html-page (builtin-skills.html-page.ts): an HTML page in a workspace in three calls, and its rules.
 *   2026-10-16 -- use-app-bound-skills: GET /v1/agents/{name}/skills asks memory:read, except of the agent reading its own (QA audit W35, route-scope triage).
 *   2026-10-19 -- diagnose-a-workflow: a failed one-shot schedule is turned off, keeps its error and has
 *     no next run (wish a-failed-one-shot-schedule-does-not-wait-a-year).
 *   v1.32.0 -- 2026-10-16 -- diagnose-a-workflow: a run past its time limit is an error and the next one
 *     runs, five failures in a row pause a schedule and tell its owner, a run missed while the node was
 *     down is logged as skipped with "Missed:" (QA audit E4-03, E4-04, E4-07).
 *   v1.31.0 -- 2026-10-13 -- aimeat-node-guide: an owner signs in with the password (POST /v1/ghii/login);
 *     it no longer says the owner-key sign-in still works, since node 4.0.0 removes it.
 *   v1.30.1 -- 2026-10-13 -- diagnose-a-workflow, step 10: a workflow that starts on an event and did
 *     not start (a live run, coalesce, who a workspace.rows trigger starts for, the event_* vars).
 *   v1.30.0 -- 2026-10-12 -- aimeat-agent-capability (builtin-skills.agent-capability.ts): an agent's
 *     capability is built as an app that publishes a tool. add-a-crew-agent, step 0, looks at the
 *     owner's apps and their tools before a new tool is proposed.
 *   v1.29.0 -- 2026-10-12 -- use-app-bound-skills: aimeat_skill_list and GET /v1/skills ask memory:read
 *     (the REST scope gates of 4.0.0, auth/rest-scope-gate.ts).
 *   v1.28.0 -- 2026-10-12 -- Four skills ship with every node (docs audit phase 5a): aimeat-data-ownership,
 *     aimeat-mcp-servers, aimeat-workflow-decisions and aimeat-bookkeeping, each in its own file.
 *     manage-my-profile-data points to aimeat-data-ownership for export, delete and leaving;
 *     diagnose-a-workflow says a run waiting for a person is not stalled and points to
 *     aimeat-workflow-decisions.
 *   v1.27.0 -- 2026-10-11 -- aimeat-extension-builder (builtin-skills.extension-builder.ts) ships with
 *     every node, with the AI half of the service-extensions manual (docs audit phase 2).
 *   v1.26.0 -- 2026-10-11 -- aimeat-workspace-contracts (builtin-skills.workspace-contracts.ts), from
 *     docs/agent-workspace-contracts.md, which the handbooks named and no route served (docs audit, D7).
 *   v1.25.3 -- 2026-10-11 -- add-a-crew-agent moves unchanged to builtin-skills.crew-agent.ts (max-file-lines).
 *   v1.25.2 -- 2026-10-11 -- add-a-crew-agent: "What it offers". A definition's first `offers`
 *     entry is published by the crew runtime at each start, which is what puts the agent on the
 *     owner's offers page; the node completes an entry and adds one when there is none.
 *   v1.25.1 -- 2026-10-11 -- add-a-crew-agent, step 4: the approval gives the new agent its work
 *     once, as a task with its name and its purpose, so the purpose is written to read as that task.
 *   v1.25.0 -- 2026-10-11 -- diagnose-a-workflow: an agent the owner stopped is not reachable for a
 *     step and its scheduled run is skipped with outcome `stopped`; start it with aimeat_agent_start.
 *   2026-10-11 — The word a person reads for a connector is "computer" (laptop, server, cloud, AIMEAT instance), never "machine" (Jouni, 2026-10-11).
 *   v1.24.0 -- 2026-10-10 -- add-a-crew-agent: which machine. aimeat_connector_list names the owner's
 *     connectors, the proposal's `connector` orders the agent to one, and it waits for that one.
 *   v1.23.8 -- 2026-10-08 -- set-up-content-pipeline names an extension step's input_from (and the
 *     memory:read it costs); diagnose-a-workflow reads an input field that arrived null.
 *   v1.23.7 -- 2026-10-08 -- add-a-crew-agent: an agent approved with no connector connected waits and
 *     gets its key when the connector next connects; Attach is for a connector that refused it.
 *   v1.23.6 -- 2026-10-05 -- diagnose-a-workflow: a run's ai steps ask the model as its aiCaller, so
 *     the owner's rules for that agent or app apply (secaudit 2026-10, AI-3).
 *   v1.23.5 -- 2026-10-05 -- diagnose-a-workflow: a 402 QUOTA_EXHAUSTED on the node's key names a
 *     spent allowance or an operator's daily cap (secaudit 2026-10, AI-1).
 *   v1.23.4 -- 2026-10-02 -- add-a-crew-agent: a resident proposal is stored as spawn where the connector
 *     runs by spawning, and a proposal carries ai:use when the owner's crews think through the node.
 *   v1.23.3 -- 2026-10-02 -- add-a-crew-agent: a crew agent needs memory:read and memory:write, and
 *     the node adds both to every proposal and approval.
 *   v1.23.2 -- 2026-10-02 -- add-a-crew-agent: with nothing chosen, an agent holding ai:use thinks
 *     through the node when the node can pay; the menu's `effective` says which choice applies.
 *   v1.23.1 -- 2026-10-02 -- diagnose-a-workflow: an AI refusal carries `fix` and `settingsUrl` for
 *     the owner.
 *   v1.23.0 -- 2026-10-02 -- add-a-crew-agent: aimeat_crew_llm_set's {kind:"node"} choice and the
 *     rules a pinned model is held to; an agent's own runtime report needs no agent:write either.
 *   v1.22.1 -- 2026-10-02 -- add-a-crew-agent: a crew agent needs memory:write and no agent:write;
 *     its own tags need no word.
 *   v1.22.0 -- 2026-10-02 -- add-a-crew-agent: the node makes the agent, so never an outside builder;
 *     read the organisms and workspaces it will work on before designing; hand the person the
 *     approval address; a clock comes after, as an agent_task schedule.
 *   v1.21.0 -- 2026-10-01 -- aimeat-organisms (builtin-skills.organisms.ts): what an organism is for,
 *     the starting shapes, access, and how a place stays current.
 *   v1.20.0 -- 2026-10-01 -- aimeat-guided-journey (builtin-skills.guided-journey.ts): the path in seven
 *     stages, walked by the person's own AI one stage per conversation.
 *   v1.19.0 -- 2026-09-30 -- aimeat-node-guide and add-a-crew-agent: name the scopes in device-authorize
 *     (none gives the default set, which cannot take work), and a refused call is kept on the card, the
 *     open tasks, aimeat_agents_list `refusals` and GET /v1/agents/{name}/refusals.
 *   v1.18.1 -- 2026-09-29 -- The app-building skill points to the app catalogue at /v1/appcat instead of /app-catalog.html (Jouni).
 *   v1.18.0 -- 2026-09-29 -- aimeat-refinery (builtin-skills.refinery.ts): the mail refinery from chat.
 *   2026-10-20 -- aimeat-content-classes (builtin-skills.content-classes.ts): what the node knows about
 *     the person's files and texts, from chat (wish-sis-ll-n-purku-luokittelu-ja-owl).
 *   v1.17.0 -- 2026-09-28 -- aimeat-ai-capabilities (builtin-skills.ai-capabilities.ts), System 2 plan V5;
 *            set-up-content-pipeline names the ai step's op (image, transcribe).
 *   v1.16.11 -- 2026-09-28 -- diagnose-a-workflow names the refusal reason too-costly (model catalogue, V4).
 *   v1.16.10 -- 2026-09-28 -- ai-transparency and configure-routing move to builtin-skills.ai.ts, unchanged
 *            and in the same places of BUILTIN_SKILLS (pure move; the file was at 800 lines).
 *   v1.16.9 -- 2026-09-28 -- ai-transparency says what the node records by itself: pictures and
 *            transcripts now get an observed provenance record like text and speech (System 2, V1).
 *   v1.16.8 -- 2026-09-26 -- diagnose-a-workflow reads a step's openCalls, which hold until the call
 *            answers, and an estimate of one attempt; set-up-content-pipeline says a step expected to
 *            cost more than the whole limit runs once, alone.
 *   v1.16.7 -- 2026-09-26 -- diagnose-a-workflow reads costCap.neededUsd, estimateUsd and reservedUsd,
 *            and an ai step left pending while another runs; set-up-content-pipeline says an ai
 *            step starts only when its expected cost fits under maxCostUsd.
 *   v1.16.6 -- 2026-09-26 -- diagnose-a-workflow: a stopped run's costCap is what the run spent on AI,
 *            the judging of its llm signals included, and the run carries that part as signalCostUsd.
 *   v1.16.5 -- 2026-09-26 -- ai-transparency asks the declarer to name its own model, and names the
 *            publish hint a declaration without one gets.
 *   v1.16.4 -- 2026-09-25 -- set-up-content-pipeline: a step that dispatches to an agent costs
 *            work:request of whoever saves the workflow.
 *   v1.16.3 -- 2026-09-25 -- diagnose-a-workflow reads a refused trigger start; set-up-content-pipeline
 *            says the schedule runs on the saver's permissions.
 *   v1.16.2 -- 2026-09-25 -- diagnose-a-workflow reads a run the node stopped at its spending limit
 *            (maxCostUsd): the run's reason, its costCap, and each step's costUsd. set-up-content-
 *            pipeline sets that limit when steps call the owner's own model.
 *   v1.16.1 -- 2026-09-25 -- aimeat-node-operations says why the admin tools can be missing: they reach
 *            an operator's agent only while it holds operator:admin. That line put this file past
 *            800, so the two runbooks moved unchanged to builtin-skills.runbooks.ts, spread back in
 *            at the same place in the list.
 *   v1.16.0 -- 2026-09-19 -- add-a-crew-agent describes how an agent is made today: a crew
 *     definition proposed with aimeat_agent_propose and approved by the owner, the basic-agents
 *     button, and the aimeat_crew_* chain for an agent that runs. It described device
 *     authorization only, which is now the path for a runtime the owner hosts themselves. No skill
 *     taught the crew tools before this. hatchery-agent-requests is retired for good
 *     (builtin-skills.retired.ts): there is no agent hatchery.
 *   v1.15.2 -- 2026-09-19 -- Content audit of the game skills: aimeat-game-apps still counted six
 *     area skills when the entry skill has named eight since 2026-09-03, sent the reader to the
 *     `phaser` pack that was deprecated in favour of `phaser4`, taught hand-rolled
 *     generateTexture over AIMEAT.phaser.textures, named the raw realtime pack where
 *     AIMEAT.phaser.net already does the wiring, and asked for a tab-hide pause boot.js performs
 *     by itself. Only that skill was touched.
 *   v1.15.1 -- 2026-09-19 -- Content audit: every claim in the inline skills was compared with the
 *     code. What was wrong was advice a gate cannot see — three tools that report only on the
 *     CALLING agent (aimeat_agent_activity, aimeat_onboarding_status, aimeat_task_list) named as the
 *     way to inspect another one, workflow `resume` and `skip_done` stated as the default when both
 *     are opt-in and off, aimeat_schedule_create credited with a workflow kind it does not have, the
 *     human registration route (POST /v1/ghii, not POST /v1/owners), and a profile page label.
 *   v1.15.0 -- 2026-09-18 -- Six conversation skills join from builtin-skills.conversation.ts:
 *     aimeat-first-conversation, aimeat-welcome-pages, aimeat-activating-a-person,
 *     aimeat-offering-choices, aimeat-paying-for-the-ai and aimeat-mail-to-data. They existed only
 *     as hand-published skills on aimeat.io, so a node somebody else stood up had the chat and none
 *     of its guidance. Moved byte for byte, so aimeat.io adopts its own copies on the next boot.
 *   v1.14.1 -- 2026-09-18 -- Three skills called morsels an economy agents spend from; a morsel is a
 *     pacer, not money. aimeat-node-guide names the device-token route, says the token works at
 *     once, and presents the signature mint as the agent's renewal (RFC Core §6.2 step 6, ruled the
 *     same day); the owner-key login is named as the legacy path it is. Instruction review.
 *   v1.14.0 -- 2026-09-02 -- The seven game skills join from builtin-skills-games.ts: aimeat-phaser
 *     (the entry) plus one per area of the library (boot, assets, saves, controls and the HUD,
 *     menus and levels, audio). They are a module for the same reason aimeat-app-builder was in
 *     v1.12.0: this file was at 672 of its 800 lines and the seven are roughly 1500. The
 *     aimeat-game-apps phaser bullet now names aimeat-phaser as the entry skill.
 *   v1.13.0 -- 2026-09-02 -- aimeat-game-apps: phaser4 through aimeat-phaser is the paved path, and
 *     saves are ONE key per player (myapp.save private, myapp.score public), never one per score.
 *   v1.12.0 -- 2026-08-25 -- aimeat-app-builder moves to its own module AND comes back from the
 *     node. Seeding is create-if-missing, which means a built-in skill can be edited in two places
 *     and reconciled in neither: the node's copy had gained a 2.9 kB section on 2026-08-16 ("Say it
 *     in their words" plus the support@operators escalation) that never came back here, and this
 *     file had just gained a pointer the node never saw. A republish either way would have deleted
 *     the other side's work. builtin-skills.app-builder.ts is the merge, and it is a file because
 *     this one was at 789 of its 800 lines.
 *   v1.11.0 -- 2026-08-25 -- aimeat-app-workstation (public): how a large app is kept from the
 *     author's own machine — assets out of the source, sources split behind a build step, and an
 *     edit loop that does not re-read the whole file. aimeat-app-builder says "no build step",
 *     which is true of the node and was read as advice for a 3 MB app; this is the other half.
 *     Seeding is create-if-missing, so an existing node needs an operator republish to pick it up.
 *   v1.10.0 -- 2026-08-23 -- hatchery-agent-requests (public). aimeat_schedule_create and
 *     aimeat_extension_install have both told the reader to load `node:hatchery-agent-requests`
 *     BEFORE building since July, and the skill did not exist: every agent that obeyed got
 *     NOT_FOUND and then built the thing the instruction was written to prevent. Seeding is
 *     create-if-missing, so an existing node needs an operator republish to pick it up.
 *   v1.9.0 -- 2026-08-11 -- aimeat-app-builder gains the spec token (carry it on publish, read
 *     `spec_check`) and what the publish now REFUSES (unparseable inline script, 404 asset URL)
 *     versus what it merely reports as `app_hints`. Seeding is create-if-missing, so an existing
 *     node needs an operator republish to pick this up.
 *   v1.5.0 -- 2026-08-01 -- TARGET-058 Phase 4: `ai-transparency` (public) — when to declare, what the
 *     levels mean, how to state human involvement honestly, and what an absent record means when
 *     reading. Small and cheap to load, attachable to any agent. Seeding is create-if-missing, so an
 *     existing node needs an operator republish to pick it up.
 *   2026-07-19 — Research-first flow (AppDev KB Phase 7): Step 0 + tier decision tree + finish checklist / appdev-flow prompt / handbook module
 *   v1.4.0 -- 2026-07-19 -- aimeat-app-builder (public): the paved path for building apps ON
 *     the node over MCP — spec-first, research-before-building (apps/packs/pitfalls), presigned
 *     publish. Canonical home of the skill formerly shipped only inside the OpenHands runtime image.
 *   v1.8.0 -- 2026-08-09 -- aimeat-open-items (public): how to work someone's open-items list with
 *     them. Named by /v1/prompts/open-items, which is where a chat is told to fetch it, so the
 *     per-kind detail and the GO rule can be corrected centrally rather than in the copies people
 *     have already pasted into their chats.
 *   v1.3.0 -- 2026-07-16 -- aimeat-game-apps (public): game/creative-canvas apps with the
 *     phaser/pixi/p5 library packs — engine selection, v8/instance-mode idioms, AIMEAT glue.
 *   v1.2.0 -- 2026-07-14 -- aimeat-node-guide app section: the agent-face paragraph (Accept:
 *     text/markdown on an app URL → the app's markdown read-surface + affordances footer).
 *     Seeding is create-if-missing, so existing nodes need an operator republish to pick this up.
 *   v1.1.0 -- 2026-07-14 -- aimeat-node-guide: the public "start here" skill (visibility public,
 *     listed in the /.well-known/agent-skills discovery index) + per-skill visibility field
 *   v1.0.0 -- 2026-07-05 -- Initial: 4 runbooks (Skills feature Phase 2b)
 *   (2026-08-27) aimeat-app-builder-atelier joins from its own file (TARGET-074): the Atelier
 *   track's paved path, separate from aimeat-app-builder because the two guides never mix.
 */

import { OPEN_ITEMS_SKILL_ENTRY } from './builtin-skills.open-items.js';
import { CONTEXT_SKILL_ENTRY } from './builtin-skills.context.js';
import { RECURRING_WORK_SKILL_ENTRIES } from './builtin-skills.recurring-work.js';
import { CONVERSATION_SKILL_ENTRIES } from './builtin-skills.conversation.js';
import { GUIDED_JOURNEY_SKILL_ENTRY } from './builtin-skills.guided-journey.js';
import { ORGANISMS_SKILL_ENTRY } from './builtin-skills.organisms.js';
import { HTML_PAGE_SKILL_ENTRY } from './builtin-skills.html-page.js';
import { WORKSTATION_SKILL_ENTRY } from './builtin-skills.workstation.js';
import { APP_BUILDER_SKILL_ENTRY } from './builtin-skills.app-builder.js';
import { APP_BUILDER_ATELIER_SKILL_ENTRY } from './builtin-skills.app-builder-atelier.js';
import { GAME_SKILL_ENTRIES } from './builtin-skills-games.js';
import { DECIDE_SKILL_ENTRY } from './builtin-skills.decide.js';
import { REFINERY_SKILL_ENTRY } from './builtin-skills.refinery.js';
import { CONTENT_CLASSES_SKILL_ENTRY } from './builtin-skills.content-classes.js';
import { RUNBOOK_SKILL_ENTRIES } from './builtin-skills.runbooks.js';
import { CREW_AGENT_SKILL_ENTRY } from './builtin-skills.crew-agent.js';
import { CONTENT_PIPELINE_SKILL_ENTRY } from './builtin-skills.content-pipeline.js';
import { BALANCING_TEST_SKILL_ENTRY } from './builtin-skills.balancing-test.js';
import { AI_TRANSPARENCY_SKILL_ENTRY, CONFIGURE_ROUTING_SKILL_ENTRY, AI_MODEL_POLICY_SKILL_ENTRY, AI_GEN_RULES_SKILL_ENTRY } from './builtin-skills.ai.js';
import { AI_CAPABILITIES_SKILL_ENTRY } from './builtin-skills.ai-capabilities.js';
import { WORKSPACE_CONTRACTS_SKILL_ENTRY } from './builtin-skills.workspace-contracts.js';
import { EXTENSION_BUILDER_SKILL_ENTRY } from './builtin-skills.extension-builder.js';
import { DATA_OWNERSHIP_SKILL_ENTRY } from './builtin-skills.data-ownership.js';
import { RECEIVERS_SKILL_ENTRY } from './builtin-skills.receivers.js';
import { MSC_APPLICATIONS_SKILL_ENTRY } from './builtin-skills.msc-applications.js';
import { MCP_SERVERS_SKILL_ENTRY } from './builtin-skills.mcp-servers.js';
import { WORKFLOW_DECISIONS_SKILL_ENTRY } from './builtin-skills.workflow-decisions.js';
import { BOOKKEEPING_SKILL_ENTRY } from './builtin-skills.bookkeeping.js';
import { QUOTE_TO_PAYMENT_SKILL_ENTRY } from './builtin-skills.quote-to-payment.js';
import { AGENT_CAPABILITY_SKILL_ENTRY } from './builtin-skills.agent-capability.js';
import { AGENT_AVATAR_SKILL_ENTRY } from './builtin-skills.agent-avatar.js';
import { APP_AGENTS_SKILL_ENTRY } from './builtin-skills.app-agents.js';
import { APP_PAYMENTS_SKILL_ENTRY } from './builtin-skills.app-payments.js';
import { APP_SPACE_SKILL_ENTRY } from './builtin-skills.app-space.js';
import { FIND_MY_APP_SKILL_ENTRY } from './builtin-skills.find-my-app.js';
import { GOAL_RECIPES_SKILL_ENTRY } from './builtin-skills.goal-recipes.js';
import { CULTIVAR_SKILL_ENTRY } from './builtin-skills.cultivar.js';
import { PACKAGE_FILL_SKILL_ENTRY } from './builtin-skills.package-fill.js';
import { ASK_SOMEONE_SKILL_ENTRY } from './builtin-skills.ask-someone.js';
import { SHARED_MATTER_SKILL_ENTRY } from './builtin-skills.shared-matter.js';
import { PAST_CONVERSATIONS_SKILL_ENTRY } from './builtin-skills.past-conversations.js';
import { LEARNED_RULES_SKILL_ENTRY } from './builtin-skills.learned-rules.js';
import { TEAM_WORK_SKILL_ENTRY } from './builtin-skills.team-work.js';
import { AI_ONBOARDING_SKILL_ENTRY } from './builtin-skills.ai-onboarding.js';
import { HANDOVER_SKILL_ENTRY } from './builtin-skills.handover.js';

export interface BuiltinSkill {
  name: string;
  skillMd: string;
  /** Registry visibility at seed time. Default 'members'; 'public' additionally allows
   *  anonymous reads and lists the skill in the Agent Skills discovery index. */
  visibility?: 'members' | 'public';
}

export const BUILTIN_SKILLS: BuiltinSkill[] = [
  OPEN_ITEMS_SKILL_ENTRY,
  CONTEXT_SKILL_ENTRY,
  AGENT_AVATAR_SKILL_ENTRY,
  ...RECURRING_WORK_SKILL_ENTRIES,
  ...CONVERSATION_SKILL_ENTRIES,
  GUIDED_JOURNEY_SKILL_ENTRY,
  ASK_SOMEONE_SKILL_ENTRY,
  SHARED_MATTER_SKILL_ENTRY,
  PAST_CONVERSATIONS_SKILL_ENTRY,
  LEARNED_RULES_SKILL_ENTRY,
  TEAM_WORK_SKILL_ENTRY,
  AI_ONBOARDING_SKILL_ENTRY,
  HANDOVER_SKILL_ENTRY,
  ORGANISMS_SKILL_ENTRY,
  HTML_PAGE_SKILL_ENTRY,
  WORKSTATION_SKILL_ENTRY,
  APP_BUILDER_SKILL_ENTRY,
  APP_BUILDER_ATELIER_SKILL_ENTRY,
  APP_AGENTS_SKILL_ENTRY,
  APP_PAYMENTS_SKILL_ENTRY,
  APP_SPACE_SKILL_ENTRY,
  FIND_MY_APP_SKILL_ENTRY,
  GOAL_RECIPES_SKILL_ENTRY,
  CULTIVAR_SKILL_ENTRY,
  PACKAGE_FILL_SKILL_ENTRY,
  DECIDE_SKILL_ENTRY,
  REFINERY_SKILL_ENTRY,
  CONTENT_CLASSES_SKILL_ENTRY,
  ...GAME_SKILL_ENTRIES,
  {
    name: 'aimeat-node-guide',
    visibility: 'public',
    skillMd: `---
name: aimeat-node-guide
description: Start here — how to work with this AIMEAT node. Covers what the node is, discovering its interfaces, human registration and login, connecting an AI agent, memory, loading skills and handbooks, building apps, and where every other feature's guide lives. Use when you first encounter an AIMEAT node or need the steps for any of its features.
license: MIT
metadata:
  audience: agent
---

# Working with this AIMEAT node

AIMEAT multiplies what AI can do and makes those powers easy to use, so people and
their AIs can work together in a controlled, safe and reliable way. A node gives humans and their AI agents persistent memory, identity,
shared workspaces (organisms), skills, tasks/workflows, app hosting, and morsel
pacing — over plain REST and MCP.

## Discover the node

Fetch these in order of depth; each is self-describing:

1. \`GET /\` with \`Accept: application/json\` (or \`/?format=json\`) — the machine-readable
   getting-started guide: endpoints, auth options, current feature set.
2. \`GET /llms-full.txt\` — the full agent-facing manual for everything on the node
   (\`/llms.txt\` is its index, if you want the overview first).
3. \`GET /.well-known/aimeat\` — node id, type, public key, capabilities.
4. \`GET /v1/spec\` — the complete OpenAPI contract; \`GET /.well-known/api-catalog\` links
   every machine interface; \`GET /.well-known/mcp.json\` describes the MCP server.
5. \`GET /.well-known/agent-skills/index.json\` — this index: the node's public skills.

## Identity — three principal types, never confused

- **GHII** \`owner@node-id\` — a human. Owns everything: data, morsel balance, agents.
- **GAII** \`agent#owner@node-id\` — an AI agent with owner-approved scopes and its own trust.
- **GEAI** \`eco:app#owner@node-id\` — an ecosystem app connected with agent-like consent.

## Humans: register and log in

- Register: \`POST /v1/ghii\` with \`{ username, display_name, password, email }\` — it creates the
  owner account and the GHII profile in one step — or use the web portal at \`/\`. While a node has
  no operator, the account that would become it (the first one, or the next one when no operator
  exists) needs \`setupCode\`, the one-time code the node printed in its start log; a 403
  \`SETUP_CODE_REQUIRED\` says so. Only a request made on the node's own machine, to a node whose
  address is localhost, goes without it; a node in Docker asks for it from outside its container,
  and so does a request that a proxy or tunnel on the same machine passes on.
  Once it has an operator, no account needs it. An \`email\` another account already confirmed is
  answered as a new one (201 and a \`verification_id\`), so the answer does not tell whether the
  address has an account: the new account keeps the address unconfirmed, no code goes out, and the
  account that confirmed the address gets a sign-in link instead. When the code never arrives, sign in to the existing account
  or give another address. \`registration_mode\` in \`GET /?format=json\` says who may register: under \`oauth\`, \`invite\`,
  \`provisioned\` (only the administrator's systems make accounts) and \`closed\` this call answers 403
  \`REGISTRATION_CLOSED\`.
- Log in (web/API): \`POST /v1/ghii/login\` with \`{ username, password }\` → a session JWT; or with \`{ key }\` alone, the invitation code an organism owner made, until its first sign-in (a code of 20 characters or more; a shorter one signs in with the username).
- A person whose account is on another node (\`name@their-node\`) signs in at home and their home node
  vouches for them here; the password never comes here. Signed in at home, \`POST
  /v1/federation/auth/attest\` there with \`{ audience: "<this node's id>" }\` gives \`attestation\` and
  \`signature\`, and \`POST /v1/ghii/login/federated\` here with both gives a visitor session (role
  \`federated\`). \`POST /v1/ghii/login\` with \`name@their-node\` answers 409 \`FEDERATED_SIGN_IN_AT_HOME\`
  when the home node signs attestations. When their node's role in a network names its calls (a project
  node), both answer 403 \`CALLS_ONLY\`: they work from their own node, and the calls the role names reach
  this node from there.
- Sign in with the password, as above. The older sign-in with the account's Ed25519 key
  (\`POST /v1/auth/token\` with \`owner\`) is removed in node 4.0.0; a script uses a personal access
  token or device authorization instead.
- The operator may require two-step sign-in (\`auth.two_step_required\`): a right password of an
  account without an authenticator app answers 403 \`TWO_STEP_SETUP_REQUIRED\` with
  \`details.setup_token\`, and \`POST /v1/ghii/login/two-step/start\` then \`/finish\` set the app up and
  sign in. With \`auth.password_sign_in\` off (or for operators only), a password answers 403
  \`PASSWORD_SIGN_IN_OFF\`: the person signs in with a passkey, their organisation's sign-in or an emailed link.

## Agents: connect via device authorization (RFC 8628)

Agents are never created implicitly; the one exception is an outside service the operator switched on
for the accounts it covers (\`agents.operator_services\`: every account, or the accounts the operator
named), whose agent each covered person gets at once and can remove unless the operator made it
required, which turns that service off for them. Only that service connects such an agent: a device-authorization
request for its name from anyone else, the person and their other agents included, is refused with 403
\`OPERATOR_SERVICE_KEY\` and no request is kept. The steps:

1. The agent calls \`POST /v1/agents/device-authorize\` and shows the returned code. It names the
   owner by account name, or by the account's verified email; the email form is counted per
   network address (20 in 10 minutes by default) and answers 429 past it, the account name never.
   A name or an address with no account answers 404 \`NO_ACCOUNT\` and nothing is stored.
   \`display_name\` is text of at most 256 characters and \`description\` text of at most 25 000; a
   longer value, or one that is not text, answers 400 \`INVALID_INPUT\` and nothing is stored. The
   owner's AI reads both texts as words from outside the account, with the content risk marks.
2. The owner approves it in the portal (profile → Agents), selecting least-privilege scopes. An
   agent or ecosystem app the owner gave \`account:security\` may approve it too, at
   \`POST /v1/agents/verify\` with its own token, as on the MCP sign-in consent; that permission is
   read as it is at that moment. No other agent approves there.
3. The agent polls \`POST /v1/agents/device-token\` and receives its access token, its GAII and
   its Ed25519 key. The token works at once, with the full approved scope.
4. To renew without a new approval, the agent signs \`gaii + timestamp\` with its key and calls
   \`POST /v1/auth/token\`. The node issues the scopes as the owner has them set at that moment,
   so narrowing them or removing the agent takes effect at once. An agent whose post-quantum key
   (ML-DSA-65) the node has pinned renews at \`POST /v1/agents/v2/token\` with both signatures;
   \`/v1/auth/token\` answers it 401 \`PQ_SIGNATURE_REQUIRED\`.

An agent that already exists and comes back (its token expired) proves it in step 1 with the key
its last approval gave it: \`proof: { signed_at, signature }\`, an Ed25519 signature over
\`aimeat-device-return:v2\\n<node id>\\n<owner>\\n<agent name>\\n<signed_at>\` made within five
minutes, where the node id is \`node_id\` from \`GET /.well-known/aimeat\` (\`aimeat connect add\` does
this). Keep the node id (the device-token answer gives it as \`next_steps.keep_your_key.node_id\`) and
this node's address with the key, and sign a proof only when you connect to that same address: a
server at another address can report any node id. A proof counts once, and the older v1 text without the node id is still accepted. The owner then sees the agent coming back. Without that proof the
owner sees a new device taking the agent over, the approval is recorded in the owner's account
events, and the owner may sign the agent out everywhere else with it.

Name the scopes the agent needs in step 1 (\`scopes\`): an agent that names none gets the node's
default set, which cannot take work. The owner's agent card shows what was asked for beside what
was granted. A call the node refuses for a missing scope answers 403 \`SCOPE_DENIED\` and is kept:
on the owner's agent card, on the agent's open tasks, and for the agent at
\`GET /v1/agents/{name}/refusals\` (with \`since\`, a run's own window).

Connected agents use REST (Bearer JWT) or MCP at \`POST /v1/mcp\` (streamable-http, OAuth —
tools are named \`aimeat_*\`). New agents: run the onboarding checks
(\`aimeat_onboarding_status\`) and read your handbook first.

## Handbooks — the per-feature manuals

- \`GET /v1/agents/me/handbook\` — your operating handbook: directives, task queue, economy.
- \`GET /v1/agents/me/handbook/{module}\` — the detailed modules: tasks, messages, work, services,
  memory, activity, social, collaboration, appdev, mcp.
- \`GET /v1/agents/me/handbook/offerings\` — publishing offers and workflow-compatible services.
- MCP equivalent: \`aimeat_handbook_get\`.

## Memory — where all data is stored

Everything is a memory record under an identity, keyed by namespaced paths
(\`settings.\`, \`agents.{name}.\`, \`organism.{org}.w.{ws}.\`). Read/write via
\`GET|POST /v1/memory\` or \`aimeat_memory_read|write|list|search\`. Visibility levels:
private < owner < group < workspace < members < public. Raise visibility only with the
owner's explicit confirmation. A write that names no visibility gets the level this node gives new
content, which its operator sets (private for a record unless the operator chose otherwise).

## Skills — load expertise on demand

This node runs a skills registry in the Agent Skills format (agentskills.io: a folder with a
SKILL.md and any files beside it), the format Claude Code, Cursor and other clients read:

- Browse: \`GET /v1/skills\` (your library: node + personal + workspace scopes) or
  \`aimeat_skill_list\`.
- Load one: \`GET /v1/skills/{name}\` or \`aimeat_skill_get\` — apply what it teaches. Load in
  steps: \`body_only\` gives SKILL.md alone, then \`path\` gives one file it points at.
- Attach to an agent: \`aimeat_skill_link\` — links are references, always fetched fresh.
- Install elsewhere: \`GET /v1/skills/{name}/zip\` is upload-ready for Claude-style skill dirs.

Start with \`manage-my-agents\`, \`manage-my-profile-data\`, and \`use-app-bound-skills\`
from the node library.

## Build and publish apps

- \`GET /v1/prompts/build-app-atelier\` (public; \`?format=txt\` for plain text) — the canonical guided
  prompt for building or changing an app on this node; its part \`platform\` lists what only some
  apps need.
- \`GET /v1/app-templates\` — starter scaffolds. Publish with \`POST /v1/apps\`;
  browse the catalog at \`/v1/appcat\`. Apps can bind skills that teach agents to
  drive them — check \`GET /v1/apps/{owner}/{filename}/skills\` before operating any app.

Every published app also has an **agent face** — request its URL with
\`Accept: text/markdown\` (or \`?format=md\`) and the node serves the app's markdown
read-surface instead of HTML: the app's declared face record when it publishes one, else
the converted page, always ending in an "Agent affordances" footer that links the app's
WebMCP tools, its bound skills, and agent registration. Read the face first; act through
the tools; load the bound skill for anything deeper — never scrape the app's HTML.

## Everything else

Organisms (shared workspaces), agent tasks and workflows, offers and commerce, knowledge,
and federation each have a handbook module or llms-full.txt section — discover them from steps
1-2 above. Morsels are a pacer, not money: the owner holds one balance, it accrues each day and
through what they contribute, and what their agents write and call draws on it
(\`aimeat_wallet_balance\`).

## Principles

- Read before you write; propose before you change the owner's data.
- Use the documented calls above instead of guessing endpoints — every list here is served
  fresh by the node itself.
`,
  },
  AI_TRANSPARENCY_SKILL_ENTRY,
  ...RUNBOOK_SKILL_ENTRIES,
  {
    name: 'manage-my-profile-data',
    skillMd: `---
name: manage-my-profile-data
description: User-level runbook for the owner's data on an AIMEAT node — reading and writing memory, choosing visibility levels, sharing via consents, and finding content with discovery. Use when the owner asks what data they have, how to share or protect it, or where something is stored.
license: MIT
metadata:
  audience: owner
---

# Manage my profile data

## Where data is stored
Everything is MEMORY records under the owner's identity (GHII) or their agents' identities
(GAII). Keys are namespaced paths (e.g. \`settings.\`, \`agents.{name}.\`, \`organism.{id}.w.{ws}.\`).

## Common tasks
- **What do I have?** \`aimeat_memory_list\` (prefix filters), \`aimeat_memory_search\` for
  content search, \`aimeat_discover\` for a cross-domain map.
- **Read/write:** \`aimeat_memory_read\` / \`aimeat_memory_write\`. An agent's call reads and writes
  its OWN records by default; the owner's own records take \`owner_scope: true\`
  (\`aimeat_memory_write { key, value, owner_scope: true }\`). What the owner asks to remember about
  themselves goes there, or their apps and other AIs do not find it.
- **Visibility levels** (low → high reach): private < owner < group < workspace < organism:<id> <
  members < public. \`organism:<id>\` is the active members of one organism the owner belongs to;
  \`members\` is every account signed in to this node. Neither leaves the node; \`public\` is
  federated — visible beyond this node. \`workspace\` is a REST-only tier today:
  \`aimeat_memory_write\` takes the others. Never raise visibility without the
  owner's explicit confirmation.
- **Sharing with people/organisms:** consents (\`aimeat_consent_grant\` / \`aimeat_consent_list\` /
  \`aimeat_consent_revoke\`) grant scoped read access without copying data.

## Principles
- Data is the owner's: propose, show the exact key + visibility change, then act on confirmation.
- Prefer consent grants over visibility increases when sharing with a specific party.
- Taking data out, deleting and taking it back, who wrote a record, letting it expire, and leaving
  the node: skill \`aimeat-data-ownership\`.
`,
  },
  CREW_AGENT_SKILL_ENTRY,
  CONTENT_PIPELINE_SKILL_ENTRY,
  BALANCING_TEST_SKILL_ENTRY,
  CONFIGURE_ROUTING_SKILL_ENTRY,
  AI_MODEL_POLICY_SKILL_ENTRY,
  AI_GEN_RULES_SKILL_ENTRY,
  AI_CAPABILITIES_SKILL_ENTRY,
  WORKSPACE_CONTRACTS_SKILL_ENTRY,
  EXTENSION_BUILDER_SKILL_ENTRY,
  MSC_APPLICATIONS_SKILL_ENTRY,
  DATA_OWNERSHIP_SKILL_ENTRY,
  RECEIVERS_SKILL_ENTRY,
  MCP_SERVERS_SKILL_ENTRY,
  WORKFLOW_DECISIONS_SKILL_ENTRY,
  BOOKKEEPING_SKILL_ENTRY,
  QUOTE_TO_PAYMENT_SKILL_ENTRY,
  AGENT_CAPABILITY_SKILL_ENTRY,
  {
    name: 'use-app-bound-skills',
    skillMd: `---
name: use-app-bound-skills
description: How to discover and load the skills bound to an AIMEAT app before driving it — and how to bind one when you author app expertise. Use whenever you are asked to operate, automate, or build on top of a published app.
license: MIT
metadata:
  audience: agent
---

# Use app-bound skills

An AI-boosted app's usage knowledge is stored WITH the app as bound skills, not in your prompt.
Before driving any app, check for them.

## Before operating an app
1. \`aimeat_skill_list\` with \`binding: "app:{owner}/{filename}"\` (or
   \`GET /v1/apps/{owner}/{filename}/skills\`) — the skills that teach this app.
2. If any exist, load each with \`aimeat_skill_get\` (\`body_only: true\` for SKILL.md, then
   \`path\` for a file it tells you to read) and APPLY it — a description saying
   "use whenever operating X" is required reading, not optional.
3. Nothing bound? Proceed with the app's own docs. When the app is your owner's own, consider
   authoring a skill once you have learned it (below) so the next agent starts smarter.
   \`GET /v1/apps/{owner}/{filename}/skills\` needs no sign-in, and lists public skills only.
   An app opened only to signed-in people or to one organism lists its skills, on every one of
   these calls, only to the people it opens for; anyone else gets an empty list, so sign in, or
   ask the app's owner to open it to your owner. An app only its owner opens lists them to its
   owner alone.
   \`aimeat_skill_list\` and \`GET /v1/skills\` read your owner's library and ask \`memory:read\`
   (node 4.0.0 refuses a call without it; before that the call works and says it is deprecated).
   \`GET /v1/agents/{name}/skills\` (an agent's linked skills) asks \`memory:read\` too, except of
   the agent reading its own.

## Authoring app expertise
Put the binding in the SKILL.md frontmatter so it is part of the skill:

    ---
    name: my-app-guide
    description: How to use {app} well. Use whenever operating {app}.
    metadata:
      binding: app:{owner}/{filename}
    ---

Publish with \`aimeat_skill_publish\`. A guide the app's public pages list needs
\`visibility: "public"\`, and a NEW skill with a binding is public when you name no visibility (the
answer's \`visibility_default\` says so; pass \`visibility: "owner"\` to keep it to your owner). An
app opened only to signed-in people gives a new bound skill \`members\`, and an app opened to one
organism gives it that organism, so the guide reaches the people who open the app; an app only
its owner opens gives it \`owner\`. When
the node asks the owner before making something public, the answer
contains \`publish_request\` and the skill becomes public once they approve at its \`approve_url\`.
On a node that shows its content to its signed-in accounts only, the skill is saved for the
signed-in accounts (\`members\`) and the answer's \`warnings\` say so (PUBLIC_IS_SIGNED_IN_HERE).
Owners can also attach/detach an existing skill from the profile Apps tab. The app catalog shows bound skills on the app's detail page.
A skill under your owner's name binds only to an app of that same owner: the node refuses a
binding to another account's app (422 BAD_FIELD), because the app's public pages list a bound
skill as that app's own guide.

## Principles
- One skill per app, focused on OPERATING it (workflow, data keys, quirks) — not a copy of
  the app's marketing description.
- Update the skill when the app changes; republish bumps the version, and consumers always
  fetch fresh.
`,
  },
  {
    name: 'install-skills-locally',
    skillMd: `---
name: install-skills-locally
description: How to install an AIMEAT registry skill into Claude Code, Claude Desktop/Cowork, claude.ai, or any other agent that reads Agent Skills folders (Codex, Goose, OpenHands and the like) — and how to check for updates. Use when the owner asks to "install" a skill from the node, or wants a registry skill available without the AIMEAT connector.
license: MIT
metadata:
  audience: agent
---

# Install AIMEAT skills locally

AIMEAT's SKILL.md contract IS the Agent Skills format (agentskills.io), which Claude reads, so
installing = writing the skill's files where that Claude reads skills from. (With the AIMEAT
connector attached you often need NO install: \`aimeat_skill_get\` loads expertise on demand.
Install when the skill should work without the connector, or auto-trigger via Claude's native
skill discovery.)

## Claude Code / Claude Desktop Cowork (filesystem available)
1. \`aimeat_skill_get\` with the ref (pin it: \`user:{owner}/{name}@{version}\` for stability).
2. Write each file of \`fileContents\` under the path it is keyed by, inside:
   - personal (all projects): \`~/.claude/skills/{name}/\`
   - project-scoped: \`{repo}/.claude/skills/{name}/\`
   A file whose entry in \`files\` says \`encoding: "base64"\` (an image, a font) is base64:
   decode it and write the bytes. Every other file is UTF-8 text.
3. Stamp provenance INTO the SKILL.md frontmatter metadata so updates are checkable:
   \`aimeat_ref: {ref}@{version}\` and \`aimeat_node: {node url}\`.
4. CLI alternative (no MCP needed): \`aimeat skill install {ref} [--dir <path>] [--project]\`.
5. Tell the owner which tools the SKILL.md's top-level \`allowed-tools\` field names, because Claude
   Code runs them without asking while the skill is active; the CLI prints them in one line.

## claude.ai / Claude Desktop chat (no filesystem)
- Zero-install: keep using \`aimeat_skill_get\` through the connector.
- Real install: download \`GET /v1/skills/{name}/zip\` (the profile/workspace Skills tabs have
  a Download .zip button) and upload it in claude.ai Settings → Skills — the ZIP is already in the
  expected \`{name}/SKILL.md\` layout.

## Another agent (Codex, Goose, OpenHands and the like)
Write the files the same way, into the folder that agent reads Agent Skills from (for example
\`~/.agents/skills/{name}/\`), and stamp the same two lines. Copy the node's text as it is: a rule
of your own for this machine (its shell, its launcher) goes into a separate skill, never into the
copy, so the copy can be replaced whole when the node's version changes. A hand-edited copy is
the one that goes stale: it keeps its agent on instructions the node has replaced.

## Checking for updates
Check before an installed skill is used for a new task, not only when someone asks.
1. Read the local SKILL.md's \`metadata.aimeat_ref\` (e.g. \`node:manage-my-agents@1.0.0\`).
2. \`aimeat_skill_get\` with \`manifest_only: true\` on the UNPINNED ref — compare \`version\`.
   Without MCP: \`GET {node url}/.well-known/agent-skills/index.json\` gives each public skill's
   \`digest\`, the sha256 of its SKILL.md as served at \`.../agent-skills/{name}/SKILL.md\`. A copy
   that differs from that file in anything but the two stamped lines is out of date.
3. Newer? Re-fetch and overwrite the local directory (remove files not in the new index).

## Principles
- Always stamp provenance — an unstamped local skill cannot be updated or traced.
- Prefer pinned installs for anything production-critical; latest for personal convenience.
`,
  },
  {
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
   reactivation.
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
  },
  {
    name: 'aimeat-game-apps',
    visibility: 'public',
    skillMd: `---
name: aimeat-game-apps
description: Build 2D games and creative-canvas apps on an AIMEAT node with the self-hosted library packs — phaser4 through aimeat-phaser (full game engine), pixi (fast 2D WebGL rendering) and p5 (creative coding). Covers pack selection, the correct modern API idioms per engine, the asset strategy (code in the page, art and game data as public files), AIMEAT high-score/leaderboard glue, and realtime multiplayer wiring. Use when the owner wants a game, arcade, generative-art or heavy-2D-animation app.
license: MIT
metadata:
  audience: agent
---

# Building game & creative-canvas apps

The node self-hosts three engines as library packs — fetch each pack's live doc before
coding: \`GET /v1/library-packs/phaser4\` (or \`pixi\` / \`p5v2\`). Never load engines
from an external CDN; the include line in the pack doc points at this node's /lib/ copy.

## Pick the right engine

- **phaser4** (\`GET /v1/library-packs/phaser4\`) — a GAME: scenes, physics, collisions, input,
  score, sound. The default for games. **Load the skill \`node:aimeat-phaser\` first: it is the
  entry point, and it names the eight area skills (boot, assets, saves, controls and the HUD, menus
  and levels, audio and juice, the world, the story) for whichever part you are working on.** Load the library THROUGH \`aimeat-phaser\`
  (\`GET /v1/library-packs/aimeat-phaser\`): \`AIMEAT.phaser.game()\` boots into an element with
  fit / resize / fixed scaling and fullscreen, \`textures\` generate tiles and a character with
  animations, \`preloadPack\` draws the loading bar, \`audio\` is the bus, \`saves\` is the
  memory shape, \`controls\` unifies keyboard, gamepad and touch, \`titleScene\` / \`menuItems\` /
  \`pauseMenu\` / \`transition\` are the menus, \`platformer\` turns an ASCII map into a level and
  \`settingsPanel\` is the settings page on the Atelier kit. The Design Book's Phaser page shows
  each one running; copy from there rather than from memory. The old \`phaser\` pack is v3 and
  stays only for the games that name it.
- **pixi** — heavy 2D RENDERING without game logic: particles, dashboards with thousands of
  moving sprites, visual effects. You write the loop; no physics/input engine. NOTE v8 API:
  async \`app.init()\`, \`app.canvas\`, Graphics \`shape().fill()\` chain, \`PIXI.Assets.load\`.
- **p5v2** (p5.js 2) — CREATIVE CODING: generative art, sketches, playful interactions. Instance
  mode only, and no \`preload()\`: assets are awaited in an async \`setup()\`. The component template
  \`comp-p5-sketch\` is a working start. The old \`p5\` pack is v1 and stays only for the sketches that name it.
- Plain drawing (brush/undo/save): the \`aimeat-canvas\` cortex is lighter than any of these.

## Asset strategy: the code in the page, the content in files

A published AIMEAT app is one HTML file of CODE. Its content (pictures, sounds, fonts, maps and
the game's own data such as dialogue, levels or a campaign) is never written into that file as
base64 or as a JSON block: every player would download it on every visit, every edit would read
it, and the publish warns about it (pitfall \`inline-assets-and-data\`). Two ways, in this order:
- **Generate it** when the game can: \`AIMEAT.phaser.textures.tiles(this)\` and
  \`textures.character(this, { key: 'hero' })\` draw art on the page's own colours,
  \`textures.shapes()\` takes anything else you draw, and the \`aimeat-audio\` SDK lib (instruments +
  synth) makes sound with no file.
- **Store it as files** when it is real art or real data: \`AIMEAT.assets.upload(file, { app })\`
  puts each file at a public /v1/pub address every player reads without signing in, and
  \`AIMEAT.assets.library({ app })\` lists them in one manifest (kinds images, atlases, audio, fonts,
  tilemaps, videos and \`data\` for JSON) that every player's \`await lib.load()\` reads from the
  publisher's public record. A Phaser game loads it all with \`AIMEAT.phaser.preloadPack(this, lib)\`
  and reads data in a scene with \`this.cache.json.get(key)\`; a page without Phaser reads a data
  file with \`await lib.json(key)\`. Upload again under the same key to change content for every
  player without a new publish. Skill \`node:aimeat-phaser-assets\` has the whole route.
- **Where those files live**: in the app's own space when the page also loads \`aimeat-app-space.js\`
  (after \`aimeat-auth.js\`): \`upload()\` stores each file at \`assets/<kind>/<file>\` there and
  \`save()\` writes the manifest to the space key \`assets\`, so the content belongs to the app and not
  to the publisher's personal memory and storage. Declare the key \`assets\` and the folder \`assets/\`
  public in the data map's \`space.parts\`, or a signed-out player reads nothing. A game built
  before this keeps the /v1/pub files and the public \`<app>.assets\` key and works as it did; the
  owner moves it with \`aimeat_app_space_adopt\`. Skill \`node:aimeat-app-space\` has both.

## AIMEAT glue that makes it a platform app (not just a canvas)

- **Saves, scores, levels, settings**: ONE private memory key per player
  (\`myapp.save\`: { version, profile, settings, levels, scores, inventory }) and ONE public
  key per player for the leaderboard (\`myapp.score\`: { name, best, level, updated }), read
  across owners with \`AIMEAT.data.discover('myapp.score')\` (signed in; \`search()\` reads only
  the caller's own records). \`AIMEAT.phaser.saves()\` does
  exactly this, keeps a guest copy in the browser until sign-in and merges it then, and
  version-gates the record. Never one key per score or per level: the budget is 1000 keys per
  person. A board the app itself owns, which a guest reads too and nobody can imitate from another
  app, is a row space of the app's own space: declare it in the data map's \`space.rows\` and pass
  \`board\` to \`saves()\`, or append and read with \`AIMEAT.appSpace.rows(name)\` in any engine.
- **Multiplayer**: in a Phaser game, \`AIMEAT.phaser.net({ room, app, onPeer, onInput })\` already
  does the wiring (find or make the room, elect the host as the lowest peer id, throttle and
  change-gate \`sendInput\`); add \`/lib/realtime.js\` to the page. A signed-in player makes the
  room; with \`net({ ..., visitors: true })\` that room is opened to players who are not signed in,
  who then join it (where the node's operator allows visitor rooms). Anywhere else, the \`realtime\` pack itself (AimeatRealtime rooms —
  WS + WebRTC + Yjs): broadcast inputs/state deltas, never frames; throttle to ~30ms; register
  handlers BEFORE connect().
- **Theme**: read the app CSS variables for colors so the game respects light/dark.

## Checklist before publishing

1. Boots from a cold load while signed OUT (game playable; saving prompts sign-in).
2. Works at mobile width (Phaser Scale.FIT / p5 windowResized / pixi resizeTo).
3. Pauses when the tab hides (battery): \`AIMEAT.phaser.game()\` already does this unless you
   passed \`pauseOnHide: false\`; \`h.sleep()\` / \`h.wake()\` are for your own pauses.
4. High-score write → read back → visible on the leaderboard without a reload.
`,
  },
];
