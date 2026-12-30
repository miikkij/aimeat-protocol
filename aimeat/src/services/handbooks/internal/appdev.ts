/**
 * @file appdev.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Operating handbook for the v2 `appdev` surface (/v2/mcp/appdev · `aimeat connect serve
 *   --surface appdev`). Self-contained; tool list mirrors MCP_SURFACES.appdev.
 * @version-history
 *   2026-12-30 -- AI first: the text says when an agent acts without a new question (Jouni, 2026-12-30).
 *   2026-12-26 — The withdrawal line: only an operator puts back a version an operator withdrew (security
 *     review portion 63, U4-3).
 *   2026-12-25 — The research paragraph names the search for ready parts (needs with sections parts).
 *   2026-12-24 — The visitors action without a filename: the statistics of all the owner's apps.
 *   2026-12-24 — The research paragraph names similar_apps.
 *   2026-12-20 — The design spec paragraph: a replacing spec_set names expected_revision, removed_lines,
 *     spec_history.
 *   2026-12-20 — The structure-page paragraph names the display name rule (DISPLAY_NAME_GUIDANCE): plain
 *     words that say what the app does, never a coined brand word, a picture, a trademark or all capitals.
 *   2026-12-20 — A person's roles in a Central service the app calls: aimeat_app_msc_roles.
 *   2026-12-20 — The member gate names ctx.caller.app: an action only the app's own page may take
 *     refuses another app of the same owner (audit finding F-ba3dfaa0e2).
 *   2026-12-20 — The Cortex line says new code ships with aimeat_cortex_install update: true (PUT
 *     /v1/cortex/:name) and that activate on an active cortex is a no-op, as the pitfall
 *     cortex-register-reactivate says; it offered deactivate then activate, which brings no new code.
 *   2026-12-17 — Somebody else builds it too: `full` names what it changes, and the data map, the
 *     app's skill and its description for AIs stay the owner's (decision a of security review portion 23).
 *   2026-12-15 — An app's controls come from the Atelier kit (AIMEAT.atelier, its words through
 *     AIMEAT.atelier.i18n); the interface component tools are the node's own pages (ninth walk, 15.12).
 *   2026-12-14 — The package line: a skill component may ask that its set's organism's members read it (meta.skill.visibility "organism").
 *   2026-12-13 — The workspace box an agent's writes appear in is named "Participants" (it was "Who works here").
 *   2026-12-12 — The app's feedback: the switch, the Feedback section and the tools that read and handle it.
 *   2026-12-12 — The uploaded icon is the installed icon on every device and the tab's icon, and a
 *     maskable icon keeps its subject inside the middle 80 %.
 *   2026-12-11 — "AI allowance", the decided term, for the owner's AI budget (was "AI credit").
 *   2026-12-10 — App config: a key every user shares can stay in the installer's vault (shared_vault_secrets).
 *   2026-12-09 — aimeat_app_space_adopt: an older app's files and asset manifest moved into its space.
 *   2026-12-09 — AIMEAT.appSpace.onChange: an app hears a key or a file of its space change.
 *   2026-12-08 — The space part by part (aimeat_app_space_usage by_part) and every organism's apps (aimeat_app_organism list).
 *   2026-12-08 — An app that belongs to an organism: aimeat_app_organism.
 *   2026-12-08 — When a limit stands in the way: the stores, shapes and settings come before "it does
 *     not fit" or a service, and the person gets the options with numbers.
 *   2026-12-08 — Giving an app to another owner: aimeat_app_transfer and aimeat_owner_erasure_plan.
 *   2026-12-08 — The app space's row spaces: space.rows, AIMEAT.appSpace.rows and the three row tools.
 *   2026-12-08 — The app's own space: the seven aimeat_app_space_* tools, aimeat-app-space.js and the data map's `space` field.
 *   2026-12-05 — A package on sale is bought on its page in Get apps (the Packages page redesign).
 *   2026-12-05 — The package line names the copy choice (dependency_instances) and a set's second install (new_install_name).
 *   2026-12-05 — The package line says how the packages of one product share one extension (expects.packages).
 *   2026-12-04 — aimeat_package_distribution: AIMEAT groups that private packages are distributed to.
 *   2026-12-04 — Cultivar: the seven tools for working parts of app code, under "Your tools".
 *   2026-12-03 — The app catalogue: aimeat_package_repository without node_id, a pull with repository true, `catalog` at publish.
 *   2026-12-03 — The structure-page paragraph states the new-app name rule: clear, descriptive English,
 *     a valid subdomain label, refused otherwise with APP_NAME_INVALID (services/app/new-app-name.ts).
 *   2026-11-28 — The package repository line says a grant is bound to the node's key and names action
 *     `rebind` (secaudit2026nov26).
 *   2026-11-28 — The criteria line names `still_hold`, for a line checked again after an update.
 *   2026-12-01 — The member actions' line says how an app sells one thing once (products_set, purchases,
 *     sale_check).
 *   2026-11-27 — The member actions' line says how a role is sold (`sale` in member_plan_set).
 *   2026-11-28 — The criteria paragraph says a line is proven in the builder's own browser: the
 *     node's playtest, its scenarios and its pictures are gone (Jouni, 2026-11-28, after secaudit2026nov26).
 *   2026-11-27 — The scenarios line: the node's browser is the first one to use, and a run at the
 *     phone and the desktop size answers a picture address (services/app/scenario-pictures.ts).
 *   2026-11-27 — The scenarios line says what a run gets: an account of its own per size and theme,
 *     an answer in the same call when it is short, and otherwise `running` and the same call again.
 *   2026-11-27 — The template tools' line names the `recipe` a template can carry
 *     (models/template-recipe.ts).
 *   2026-11-26 — Playtest scenarios: scenarios_set and audit with playtest (services/app/playtest-scenarios.ts).
 *   2026-11-26 — The app's acceptance criteria: criteria_set, the check kinds and statuses, and the
 *     refusal at the finest level (services/app/acceptance-criteria.ts).
 *   2026-11-25 — FINISH says which owed items an app owes at its level, the refusal from the second
 *     version, and the size matrix, from app-record/publish-finish.ts (the texts the specification, the skill
 *     and the publish answer read), and names face_set for the agent face.
 *   2026-11-24 — Names the app tools (get before publish, invoke to try) and the component catalogue,
 *     now on the appdev surface.
 *   2026-11-21 — The aimeat-ai example names prefer.* only and says what local.<capability>=yes does:
 *     it turned the owner's cloud provider off for builders who copied it.
 *   2026-11-20 — An extension's `config.app` is named `owner/name`, without `.html` (services/extension-access/members-only.ts resolves it).
 *   2026-11-20 — FINISH names the publish answer's `ai_path` line and the sections ai-path and app-tools.
 *   2026-11-19 — The research-first flow names one guide, the Atelier specification, its part
 *     `platform` and section `from-classic`; the Classic spec, skill and tiers are gone from it.
 *   2026-11-15 — "Installing the app, and its icon": who can install, action icon_upload, and that an
 *     upload never becomes the icon by its key (wish-kirjautumista-vaativa-sovellus-asentuu-puhelimeen-ja-agentti).
 *   2026-11-11 — "An agent that comes with the app": the aimeat-crews block, the approval, and the
 *     skill aimeat-app-agents.
 *   2026-11-08 — Step 0 says the model rule by quality (MODEL_QUALITY_ADVICE), never by name, and
 *     step 2 scopes the genre fork to `fine` (Jouni's ruling and the MCP re-check).
 *   2026-11-08 — FINISH names the four owed items (it named two), and "just build it the usual way"
 *     skips the proposal, never the research (instruction re-check over MCP).
 *   2026-11-08 — Step 0 says the genre fork is for the level `fine`, and a `proto` or `plain` app
 *     starts from `shell-atelier` (instruction audit re-check, round 2).
 *   2026-11-06 — Search engines: the switch needs 150 words of the app's own text, written first as
 *     settings `about` + `about_lang` (TARGET-093).
 *   (2026-11-04) A new app is sent to the Atelier track; Classic stays for an app already on it.
 *   2026-11-01 — AIMEAT.iam for every member, aimeat-parties for the signup and sign-in only; party_stop and party_resume (WP9d).
 *   2026-11-01 — Users with no AIMEAT account: aimeat-parties.js and the party actions of aimeat_app_manage (plan D4).
 *   2026-10-17 — A package install renames its apps: link a sibling from your own name and the app
 *     host's path form, which keeps the query (pitfall-list round).
 *   2026-10-30 — structure_set carries two or three layouts drawn for the app (proposals).
 *   2026-10-29 — The app's structure page: structure_set when an app starts, structure before the
 *     screens, the person's waiting choices, plans (services/app-structure.ts).
 *   2026-10-11 — The workspace-contracts guide is the skill aimeat-workspace-contracts; the handbook
 *     named docs/agent-workspace-contracts.md, which no route serves.
 *   2026-10-09 — aimeat_extension_config_set in the extension tools.
 *   2026-10-08 — aimeat_visibility_behaviour, _behaviour_fix and _behaviour_set: what people do on the owner's apps.
 *   2026-10-08 — aimeat_visibility_report: how people and AIs find the owner's apps.
 *   2026-10-04 — The design spec is shown on the app's own page in the App Catalog.
 *   2026-10-02 — The app's design spec: read it with aimeat_app_manage spec before changing a shared
 *     app, write it back with spec_set after a publish (services/app-design-spec.ts).
 *   2026-10-02 — Somebody else builds it too: builder_set, builders and builder_remove, the page to
 *     hand the owner, and what the invited person's AI does.
 *   2026-10-02 — An AI that is off: the app shows the person `fix` and a link to `settingsUrl`, never
 *     `message` or `agentFix`.
 *   2026-10-01 — Build flow step 0: on any model but Claude Opus or Fable, tell the person once
 *     before building that those build the better app (cold-agent build-app, Sonnet 5.5 1/3).
 *   2026-10-01 — The roster from a chat, round 2: email on member_set, search and paging on members,
 *     managers through manage_roles, member_audit and member_invite_cancel.
 *   2026-10-01 — The roster from a chat: the member actions of aimeat_app_manage, with the permission
 *     each one needs, and member_me and member_request on somebody else's app.
 *   2026-10-01 — The IAM split names the role map in init({ app, roles }), the one-click role, that
 *     nothing on the node refuses a stranger without an extension, and aimeat_iam_define for the gate.
 *   2026-09-30 — Classified content in an app: one paragraph pointing at aimeat-labels.js (TARGET-082).
 *   2026-09-30 — The package line says a composed package carries your skills bound to its apps.
 *   2026-10-31 — Selling your own package to people on this node: aimeat_package_price_set and aimeat_package_sales.
 *   2026-10-02 — aimeat_package_withdraw, and a shop's review of a version that can do more.
 *   2026-10-02 — aimeat_package_compose_set and the aimeat-workspace block with AIMEAT.data.appWorkspace().
 *   2026-10-02 — aimeat_package_offer: the terms a seller sells your private package on.
 *   2026-09-29 — aimeat_package_sellers: a shop's node sells your packages with no token.
 *   2026-09-28 — aimeat_package_config_needs: the settings a shop asks before the sale.
 *   2026-09-28 — A grant with `node` registers an unknown customer node (install packages, phase 5).
 *   2026-09-28 — The package line names the package repository tools.
 *   2026-09-28 — The package line names install config; App config: the aimeat-config block,
 *     AIMEAT.data.appConfig(), config_get and config_set.
 *   2026-09-28 — The package line names managed installs, aimeat_package_instances and aimeat_package_fork.
 *   2026-09-28 — AI roles: declare a role per kind of AI work; it runs once the owner connects it (aimeat_ai_roles).
 *   2026-09-28 — Embeddings: never proposed, only for a collection far larger than one prompt, the person decides.
 *   2026-09-28 — AI capabilities: aimeat_ai_capabilities first, prefer.* and local.*, aimeat_ai_models (V5).
 *   2026-09-28 — AI providers: the owner's routing picks the provider; AI_CAPABILITY_UNAVAILABLE; route.
 *   2026-09-28 — AI models in an app: the owner's model policy and the app's own models= list.
 *   2026-09-25 — A contributor's change to a workspace: aimeat_workspace_space_add,
 *     aimeat_workspace_sections_set and aimeat_workspace_suggestions, under the workspace's rule.
 *   2026-09-25 — The package line says what an install without the memory words answers, and names
 *     aimeat_package_install_requests.
 *   2026-09-19 — The build flow names the track first: a new app goes on Atelier, from a genre, and
 *     the flow sent every builder straight to the Classic specification.
 *   2026-09-19 — Decisions in an app: aimeat-decide.js, the data map row, English, the app's
 *     responsibility for what it sends (TARGET-080).
 *   2026-09-18 — Names only tools this surface carries: the package line listed versions, publish
 *     and delete, which stay on the connector by design, and the contract paragraph named
 *     aimeat_agent_tags_set, which lives on the agent surface. Instruction review.
 *   2026-07-19 — Research-first flow (AppDev KB Phase 7): Step 0 + tier decision tree + finish checklist / appdev-flow prompt / handbook module
 *   v1.0.0 -- 2026-05-30 -- Initial appdev-surface handbook
 *   v1.1.0 -- 2026-06-09 -- Add the Organism workspaces & agent-contracts section (points to
 *     docs/agent-workspace-contracts.md) so workspace-processing agents are built to the convention.
 */
import { MODEL_QUALITY_ADVICE } from '../../ai/model-recommendation.js';
import { ATELIER_SIZE_MATRIX, OWED_BY_LEVEL } from '../../app-record/publish-finish.js';
import { DISPLAY_NAME_GUIDANCE } from '../../app/new-app-name.js';

export const APPDEV_HANDBOOK = `# AIMEAT — App-Dev Surface Handbook

You are connected to the **appdev** surface: you build and publish components FOR an AIMEAT node —
HTML apps, sandboxed extensions, and browser cortex bundles. This is a focused builder toolkit. It is
intentionally minimal: no memory/task/board/marketplace tools. Do data/marketplace work on the
\`agent\`/\`service\` surfaces, or just call the REST API directly with curl when you only need a
one-off query.

## Your tools

**Apps (HTML apps, versioned).** \`aimeat_app_publish\` (presigned upload for files > ~1 KB: omit
content, PUT the file to the returned URL; inline for tiny files) · \`aimeat_app_list\` ·
\`aimeat_app_get\` · \`aimeat_app_delete\`. All four take the app's OWNER and FILENAME, on every
surface — MCP, the connector, and \`/local/call\`. Everything else about one app is
\`aimeat_app_manage\` with an \`action\`: settings (hide it, forking, access code, copy protection,
name), seo, marks, legal, audit, versions, lineage, screenshot, icon_upload, visitors, ui_get/ui_set, cost,
preview_link, bundled agents, members and backup_export. A call with a missing or foreign field is refused
with every problem named at once.

**The app's own space (what every user of the app shares).** Art, sounds, levels, templates and
configuration go in the app space, never in the publisher's personal memory: \`aimeat_app_space_write\`
(a key, one JSON value), \`aimeat_app_space_upload\` (a file: \`content\` for text up to 1 kB, else PUT
the bytes to the \`upload_url\` it answers), \`aimeat_app_space_list\`, \`_read\`, \`_delete\`, \`_usage\`,
all with the app's \`app_id\` (\`stable_id\` of \`aimeat_app_get\`). The app reads it with
\`aimeat-app-space.js\` (\`AIMEAT.appSpace\`), and hears a key or a file change with
\`AIMEAT.appSpace.onChange\` (through \`AIMEAT.live\`, never a timer). Nothing in it is read by players until the app's data
map names the part in its \`space\` field (\`public\`, \`signed-in\`, \`members\`); the default is the
builders only. Write to side "draft" to change what the preview shows, then
\`aimeat_app_space_promote\`. A person's own save stays in their memory (\`AIMEAT.data\`), and a team's
records in its organism. What the app's users add in their own name (a leaderboard, a guest book,
ratings) goes in a row space the data map declares in \`space.rows\`: its \`audience\`, who may
\`append\` (users, members or builders), \`onePerUser\` with \`rankBy\` and \`keep\` for a board that keeps
each player's best, \`indexOn\`, \`schema\` and limits. The app appends and reads with
\`AIMEAT.appSpace.rows(name)\` (\`append\`, \`top\`, \`list\`, \`remove\`, \`onChange\`); you read, append and
moderate with \`aimeat_app_space_rows_read\`, \`_rows_append\` and \`_rows_delete\`. A Phaser game passes
\`board\` to \`saves()\`. To tell the person what the space holds and who reads each part,
\`aimeat_app_space_usage\` with \`by_part: true\` (and \`side\`) groups the keys by first segment, the
files by folder and the row spaces, with the last read; a space nobody read in a year is marked
\`unused_at\`, and its owner is told once. An app built before the space keeps its files in the
owner's storage (\`/v1/pub/...\` addresses in its page) and its aimeat-assets manifest in the owner's
memory: \`aimeat_app_space_adopt\` moves them in. \`plan\` writes nothing, so show it to the person
first; \`copy\` fills the live side, declares the folders in \`space.parts\` and writes a page draft
that it never publishes; after the person has seen the preview and published, \`release\` deletes the
originals, only on their word. Skill \`aimeat-app-space\` has the whole flow.

**When a limit stands in the way of the plan, find where the work fits before you say it does not.**
A limit is a fact to plan with. Before you tell the person that something does not fit, or suggest
moving work off this node, look for where it fits: another store (memory records, an organism
workspace row space for a group's register or log, the app space and its rows, files), another shape
of the data (one record per period, rows in place of keys), or the operator setting that raises the
limit (a refusal names it; \`aimeat_appdev_overview\` answers \`microservices.stores_first\` with every
store's limits on this node). Then give the person the options with their numbers, your
recommendation first, and what each one costs. Say that it cannot be done only when no option fits,
and name the options you ruled out and why.

**Giving an app to another owner.** \`aimeat_app_transfer\` with \`preview\` says what moves, stays and
stops; \`offer\` names the recipient (\`to\`) and three choices (own domains, internet opening, the
former owner as a collaborator); the recipient's \`accept\` moves the app with its stable id, so its
own space and its records come along, and every grant people gave it is revoked with a notice.

**An app that belongs to a company or a team.** \`aimeat_app_organism\` with \`bind\` asks to bind the
app to an organism; an owner or admin of the organism accepts (or they ask and the app's owner
accepts). The owner stays its responsible person; the organism's owners and admins build it, name one
of its groups to build at a level (\`builders\`), and alone give it away, unbind it or delete it. When
the responsible person leaves, the app waits in the organism's custody until it is given to a member.
\`list\` without \`organism_id\` answers the apps and open requests of every organism the person is in.

**What each person may do in a Central service the app calls.** \`aimeat_app_msc_roles\` links the
service (\`link\`, with the extension that calls it), lists the roles the service declares and who holds
them (\`status\`), and gives or takes a role (\`grant\`, \`revoke\`) to a member of the app's organism,
one of its groups or their agent. The node signs the person's roles into the claim its extension sends
with \`attest: true\`, and Central lets each call through by them.

**Cultivar (working parts of app code, harvested from apps that settled in use).** Before you
write a job another app already does, \`aimeat_cultivar_search { situation }\` with the job in
plain English words, and read the card's "do not use when" line. \`aimeat_cultivar_get\` reads one
card; \`aimeat_cultivar_take\` answers one version as the text to paste into the app between its
two marks. A part is always copied into the app and never loaded from an address.
\`aimeat_cultivar_copies { app }\` says which parts an app holds, where each copy stands, whether a
newer version is offered, and the app's sign for a harvest reading; \`aimeat_cultivar_try\` holds a
text to a part's tests; \`aimeat_cultivar_offer\` offers a part found by reading a settled app, and
\`aimeat_cultivar_status\` offers, retires or marks a version urgent. Skill \`aimeat-cultivar\` is how.

**Installing the app, and its icon.** The node serves every app's web-app manifest, so a browser
offers to install it; an app that opens only for some people can be installed only by them. Action
\`marks\` answers who can install it and whether it has its own PNG icon. Set the icon with action
\`icon_upload\` (\`icon\` as base64, or \`storage_key\` of a PNG you stored with
\`aimeat_storage_upload\`). A file you upload stays in your own storage and never becomes the icon by
its key alone. The uploaded picture becomes the installed icon on a phone and on a computer, and the
icon in the browser tab. Android also uses it as a maskable icon and crops it to a circle, so keep
the subject inside the middle 80 % of a square picture, 512 x 512 at best.

**An agent that comes with the app.** An app whose work continues while nobody has it open brings
its own agent: one \`aimeat-crews\` block in the page declares what the agent is for, the permissions
its job needs, its crew and its tasks. A person adds it from the app's page or through their AI
(\`aimeat_app_manage\` action \`agent_deploy\`), and it exists only after they approve it. Read the skill
**\`aimeat-app-agents\`** (\`aimeat_skill_get\`) before you write the block.

**Search engines.** A published app stays out of search until its owner switches it on
(\`aimeat_app_manage\` action \`seo\`, \`index: true\`). The node refuses that switch while the app's page
has fewer than 150 words of its own text (its name, its description and the text about the app), and
it tells search engines only about an app that has them. So write the text about the app first:
action \`settings\` with \`about\` (markdown, 150 to 400 words for people: what the app does, for whom
and how it is used, only facts you can check, no instructions to an AI) and \`about_lang\` (the
language it is written in). The app's page and its App Catalog page show it under the description,
and the \`seo\` answer gives \`own_words\`.

**How people and AIs find the owner's apps.** \`aimeat_visibility_report\` covers everything, every
app at once, with no setup: people by channel (an AI answer, search, social, another site, direct), which
AI fetched which app because someone asked it or to build its index, who read the llms.txt, AGENTS.md
and MCP card, and purchases by channel. One app's own opens and places are \`aimeat_app_manage\` visitors with its filename;
without a filename it answers every app of the owner's beside the whole, which apps grew or fell this week,
and the apps nobody opened in 30 days.

**What people do on the owner's apps.** \`aimeat_visibility_behaviour\` (with \`app\` for one app and its
click grid): views by screen size, scroll depth, dead clicks (a click on a button after which nothing
changed) and rage clicks by element, and \`findings\`, one line each, to say to the owner. Read it before
you change an app that people use. \`aimeat_visibility_behaviour_fix\` asks the owner's own AI for a
corrected app from those findings and writes it as the DRAFT; it never publishes, and it leaves the
owner's own draft alone. It spends the owner's AI allowance: run it when their request or your task covers that, otherwise ask first. \`aimeat_visibility_behaviour_set\`
switches the script off per app, or the weekly fixing agent on.

**What a visitor's AI can use on the app.** When the app has public app tools (\`aimeat_app_tools_publish\`)
or a public skill bound to it, the served app shows a round "Use with your AI" mark that links to
\`/v1/use-with-ai/{owner}/{filename}\`: the tools, each skill's text, and how a person's own AI, an agent or
a program uses them. Write the tool descriptions and the skill for that reader. The owner takes the
mark off with \`aimeat_app_manage\` action \`marks\`, \`aiUse: false\`. \`aimeat_app_tools_publish\` replaces
the whole list, so read it first with \`aimeat_app_tools_get\`, and try a published tool with
\`aimeat_app_tool_invoke\`. Before you draw a control of your own in an app, look in the Atelier kit
(\`AIMEAT.atelier\`; \`aimeat_handbook_get { tier: "build-app-atelier" }\`, part \`libraries\`), which also
carries the app's words in two languages (\`AIMEAT.atelier.i18n\`). \`aimeat_ui_component_list\` and
\`aimeat_ui_component_get\` are the parts of this node's own pages, which an app does not load.

**Component packages are a different thing** and have their own tools: \`aimeat_package_list\` ·
\`aimeat_package_get\` · \`aimeat_package_compose\` · \`aimeat_package_status_set\` ·
\`aimeat_package_install\`, addressed by \`group_id\` (authoring a package by hand and pruning its
history are done from the connector at a keyboard, not here). If you want the thing a person opens in a
browser, you want the app tools above. A package that writes entries into the owner's memory needs
memory:write and memory:write-as-owner; without them the install answers \`status: awaiting_owner\` and
a \`request_id\`, and it happens once the owner approves. \`aimeat_package_install_requests\` lists
those requests, and lets you approve one you did not file when you hold the scopes.
\`aimeat_package_install\` with \`mode: "managed"\` gives the package the code and layout: every
change to them answers \`MANAGED_BY_PACKAGE\`, an update replaces them, and the owner keeps the settings
(name, description, access code, listing, search visibility, legal texts). \`aimeat_package_instances\`
lists the installed copies and their mode; \`aimeat_package_fork\` makes a managed copy the owner's own to
edit, at the same addresses with the same records, and ends its updates. Fork only when the owner asks.
An install takes \`config\`, each part's values: run it with \`dry_run\` first, and the answer lists every
field and which required ones are empty, so you ask your owner for them before installing.
\`aimeat_package_compose\` also includes your own skills bound to the chosen apps. Installing publishes each
in the installer's skills, bound to their copy of the app; a skill of that name they already have stays
theirs, and the answer names it in \`warnings\`. An installed skill is the installer's alone; a skill
component whose \`meta.skill\` says \`visibility: "organism"\` and \`organism: "<organism key of the bundle>"\`
is opened by the set install to the members of that organism, once, and never wider; the set's plan names it.
Composing again under the same name publishes the next version. \`aimeat_package_compose_set\` makes a set to sell: one package per app and an install bundle
with the workspaces the apps declare, their crews and your default config. Run it with \`dry_run\` first
and tell your owner the \`questions\` a buyer will be asked and every \`problem\`. A buyer's AI installs
the set with \`aimeat_package_install\`, which makes its organism and workspaces for the buyer.
Every install gets its own copy of each extension and cortex, so several packages that each carry the
same extension split its data. When the packages of one product share a service, put it in a package of
its own and name that package's group id in the others' manifest (\`expects.packages\`, POST
/v1/packages): an install then uses the copy the owner already has, brings that package first when they
have none, and lists it in \`dependencies\`. With more than one copy it answers DEPENDENCY_CHOICE_NEEDED
naming each copy, and \`dependency_instances\` picks one; a set installs its own copies, and
\`new_install_name\` installs a set a second time, separately. The shared package cannot be removed while one that uses it
is installed.
The app catalogue: \`aimeat_package_repository\` without \`node_id\` lists what the repository this node's
settings name offers your owner (default AIMEAT's own), with \`group_id\` one package in full; take a free
one with \`aimeat_package_pull\` (\`group_id\`, \`repository: true\`) and install the \`local_group_id\` it
answers with \`aimeat_package_install\`. Give a package you publish its catalogue fields with \`catalog\`
(POST /v1/packages, name, summary and about per language, demo, audience, requires, screenshots).
A package repository is a peer node that serves private packages to the nodes entitled to them:
\`aimeat_package_repository\` lists what it serves this node, \`aimeat_package_pull\` takes one, and the
node's daily check (\`aimeat_package_check_updates\` runs it now) pulls newer versions and updates the
installs whose \`auto_update\` is on (\`aimeat_package_instance_set\`). On the repository itself,
\`aimeat_package_distribution\` keeps your AIMEAT groups: name a group, add AIMEATs by id (and address
and public key for one that is not a peer yet), and distribute a private package to it with the end of
its updates. Every person on such an AIMEAT who installs apps sees the package in Get apps; the AIMEAT
never sees the group or its other members. Removing an AIMEAT ends what only that group gave it, and its
installs stay. \`aimeat_package_entitlements\` grants and revokes the nodes and sets when their updates end, and
\`channel\` beta gives a node the versions you set to \`beta\` with \`aimeat_package_status_set\`. A grant
with \`node\` ({ url, public_key }) registers a node this repository does not know yet, which can then
pull only what it is entitled to. Every grant is bound to the node's key and serves only that key; a
grant for a node that is not a peer yet needs \`node\`. When a rebuilt node has a new key, action
\`rebind\` with \`node\` ({ public_key }) binds its grants to that key in one call. \`aimeat_package_config_needs\` lists the settings a package or bundle
of yours needs the customer to give, so a shop asks them before the sale. \`aimeat_package_sellers\` names
a shop's own AIMEAT a seller of your packages: it then sells them with requests signed by its own key,
and nobody copies a token. \`aimeat_package_offer\` sets the terms they sell a private package on: paid,
approved one request at a time, or granted at once; the days of updates included and the renewal; the
licence, tax and support (a paid offer names a security contact). A new price is new terms, and a buyer
keeps the terms they accepted. A version that turns out bad is taken back with \`aimeat_package_withdraw\`
and a reason: nothing serves it again, and every copy's extensions are switched off and its owner told.
Publish a fixed version after it. A version an operator withdrew goes back only by an operator. A shop sells a new version that can do more only after its operator
reviews it again.

**Selling your own package to people on this node.** \`aimeat_package_price_set\` puts a price on a
private package of yours (EUR or USD in micro-units; null ends the sale); your owner needs their own
Stripe account connected first. Name up to three memory parts as \`preview\` (screenshots, a description):
those and the name, description and price are what everyone sees, and only buyers read and install the
rest, including every later version. Keep the app the package was made from out of public view, or
its address gives the template away. \`aimeat_package_sales\` lists the sales and refunds one. A buyer
buys it from their own AI or with Buy on its page in Get apps (\`/v1/appcat?view=get&entry=<group id>\`,
which is where an app sends its person to buy; the older \`/v1/profile?tab=packages&package=<group id>\` leads there).

**App config.** An app that needs values to work declares them as a JSON Schema in
\`<script type="application/json" id="aimeat-config">\` (string, number, integer and boolean fields, never a
secret: everyone who opens the app can read them) and reads them with \`AIMEAT.data.appConfig()\`. The owner
changes them with \`aimeat_app_manage\` action \`config_set\`; \`config_get\` reads them with what is still
missing. An API key belongs in an extension's \`type: secret\` config, which a package install fills too.
A key every user of the app shares (a company key) can instead stay in the installer's own vault: stored
once with its host, and named with \`aimeat_extension_config_set { name, shared_vault_secrets: ["NAME"] }\`,
so \`{{secret:NAME}}\` takes it for every caller, only to that host, and no script holds the value.
An app that keeps its records in an organism workspace declares it in
\`<script type="application/json" id="aimeat-workspace">\` ({ "workspaces": [{ contract, name, manifest,
schemas }] }); publish refuses one that provisioning would not take. Installed from a set, the app reads
where its workspace was made with \`AIMEAT.data.appWorkspace(contract)\`. A package install renames every
app it installs to \`<package>-<owner>-<id>-<component id>.html\`: build a link to a sibling app from your
own name in the #aimeat-app-ref block, and use the app host's path form \`apps.<node>/<owner>/<file>?<query>\`,
which keeps the query.

**Extensions (server-side sandboxed WASM; can store ext: memory + ctx.fetch external APIs).**
\`aimeat_extension_install\` (UPLOAD mode recommended: no manifest → get an upload_url, PUT a ZIP with
manifest.yaml at root + scripts/) · \`aimeat_extension_invoke\` · \`aimeat_extension_get\` ·
\`aimeat_extension_list\` · \`aimeat_extension_activate\` · \`aimeat_extension_deactivate\` ·
\`aimeat_extension_delete\` · \`aimeat_extension_config_set\` (change an installed extension's config
in place, e.g. a host field from \`network.host_fields\` when the owner's server moved).

**Cortex (browser-side IIFE: rich UI over ext data + user data).** \`aimeat_cortex_install\` (ZIP with
manifest.yaml + libs/) · \`aimeat_cortex_activate\` · \`aimeat_cortex_deactivate\` ·
\`aimeat_cortex_list\` · \`aimeat_cortex_delete\`. Ship new code with \`aimeat_cortex_install\` \`update: true\`
(inline manifest and libs; PUT /v1/cortex/:name over REST): it replaces the cortex in place and re-runs its
init when it is active. \`aimeat_cortex_activate\` on an active cortex is a no-op, and deactivate then activate
re-runs init on the code already installed, so neither ships new code.

**Storage.** \`aimeat_storage_upload\` / \`aimeat_storage_download\` for build artifacts/assets.

**Decisions in an app (\`aimeat-decide.js\`, the decision model).** For classify / screen / route /
gate steps, not text. Before the first call: request \`ai:use\`, and add a data map \`leaves\` row naming
TypeSafe (\`PUT /v1/datamap/apps/:owner/:filename\`), or the node refuses with DATAMAP_REQUIRED. Questions in ENGLISH, all
in one \`AIMEAT.decide.ask(state, questions, { subject, gates, thresholds, names, app_id })\`. What the
app sends is the app's responsibility: send only the fields each question needs and pass the people
the record mentions as \`names\`. The publish response lists departures as \`ai_hints\` starting
\`DECIDE:\`. Never call TypeSafe or put its key in an app. Skill: typesafe-jev.

**Classified content in an app (\`aimeat-labels.js\`, \`AIMEAT.labels\`).** Read a record's
classification, set or review one only from the person's own choice on the screen (never lower one
on an AI's judgement; a person's words go in \`humanSaid\`), show \`renderWarning(item)\` on an item
that has a warning, and on \`err.code === "CLASSIFIED"\` from an AI call tell the person instead
of retrying. Requires aimeat-auth; \`GET /v1/library-packs/aimeat-labels\` has the full usage.

**AI models in an app.** Ask for the work, not a model: \`AIMEAT.ai.complete\` without \`model\` uses
what the owner allows. The owner's model policy may refuse a named model with 403
\`AI_MODEL_NOT_ALLOWED\` and an \`allowed\` list: show that to the person, never an empty result. When
the app truly needs certain models, declare them in the head,
\`<meta name="aimeat-ai" content="generates=text; discloses=yes; models=openrouter:anthropic/claude-opus-5.5">\`
(each \`<type>:<model id>\`); the app then uses only those, and a malformed entry comes back in
\`ai_hints\`. Skill: aimeat-ai-model-policy. The owner's providers and routing decide which provider
answers; an app never names a provider id (it cannot know the owner's), and a refusal
\`AI_CAPABILITY_UNAVAILABLE\` means the owner has no working provider for that capability: show the
person \`err.fix\` (their sentence, in their language) and a link to \`err.settingsUrl\`, which opens
their AI settings where it is fixed. Every answer has \`route\` (who answered).

**AI capabilities.** Before you plan an AI feature, call \`aimeat_ai_capabilities\`: per capability
(text, vision, files, image, speech, transcription, embed) whether it is on, the model, the price, and
for one that is off the \`fix\`. In the app, check the same with \`AIMEAT.ai.capabilities()\` and show
the person the \`fix\` with an "Open AI settings" link to \`settingsUrl\`; never hide a button in
silence, and never show \`message\` or \`agentFix\`, which are written for an AI. Name what the app prefers in the meta,
\`prefer.image=openrouter\` (it orders the owner's providers and adds none). \`local.<capability>=yes\` is
a different thing: only a provider on this machine may serve that capability, so an owner with only
cloud providers gets that capability refused; write it only when the data must not leave the machine.
\`aimeat_ai_models\` lists the catalogue with the \`ref\` to use. Never propose embeddings: they are for a
collection far larger than one prompt, only when the person decides, and a vector collection does not
fit one memory value. More than one kind of AI work: declare a role for each in the meta
(\`role.summarizer=text; role.summarizer.purpose=...\`) and call with \`role\`; it runs only once the owner
connects it, and \`aimeat_ai_roles\` shows which app roles wait. Skill: aimeat-ai-capabilities.

**Reference.** \`aimeat_handbook_get\` — read the appdev / generator directives.

**Research & knowledge (the research-first flow).** \`aimeat_appdev_overview\` — ONE call before
framing any build: the owner's apps + template proposals, library packs with per-model proofs,
the Atelier shells and genres, curated + learned pitfalls (pass your model id); with \`needs\` also
\`similar_apps\`, the apps your owner can open that already do something like it: show them first. Then ask it once for each thing the app does,
\`{ needs: "<it, in the person's words>", sections: ["parts"] }\`: \`part_matches\` lists the ready
components, Design Book parts, Cultivar parts and libraries that do it · \`aimeat_appdev_pitfall_list\`
(scope own/platform/all, paginated) · \`aimeat_appdev_pitfall_report\` (record what bit you — model
required, upserts by slug, share:true publishes platform-wide) · \`aimeat_app_template_propose\`/
\`_list\`/\`_get\` (distill a reusable template after a publish; the next build starts from it, and
with \`recipe\` it carries the look, frame, screens, moments, data and checks as fields).

## Research-first build flow (research → frame → propose → build → finish)
0. THE GUIDE, by what the app is. **A NEW APP THAT KEEPS RECORDS** (tasks, projects, bookings, customers, a
   team's shared work) is made with **Atelier 2**: load \`node:aimeat-app-builder-atelier-2\`, read
   \`aimeat_handbook_get { tier: "build-app-atelier-2" }\` and follow its five steps in place of the steps
   below; it starts from a working app, and the research in 1 is a look at \`similar_apps\`.
   **Every other app** (a game, a page that keeps nothing), and an app already made with the first Atelier, is
   built and changed with the **Atelier specification**, on the finest
   level (\`fine\`) forked from a genre and on \`proto\` or \`plain\` started from the shell
   \`shell-atelier\`, with the served component kit providing the header, the sign-in and the states.
   Load \`node:aimeat-app-builder-atelier\` and read the specification, \`aimeat_handbook_get { tier:
   "build-app-atelier" }\` (in parts; over HTTP \`GET /v1/prompts/build-app-atelier\`). Its part
   \`platform\` lists what only some apps need (a team, files, AI, intake, server-side work). An app
   built on the retired Classic track is moved with its section \`from-classic\`. ${MODEL_QUALITY_ADVICE}
1. RESEARCH (steps 1 to 5 are the first Atelier's): load the \`node:aimeat-app-builder-atelier\` skill (\`aimeat_skill_get\`), call
   \`aimeat_appdev_overview\`, and read the specification's parts (follow them exactly).
2. FRAME: the level first; on \`fine\` a genre to fork, on \`proto\` or \`plain\` \`shell-atelier\`. The
   platform sections the app needs, packs, start point (fork a prior app / template proposal / genre),
   own-users → aimeat-iam pack (gate) + AIMEAT.iam (panel), decided NOW. A role belongs to the
   PERSON: a member's agents inherit it.
3. PROPOSE the frame to the user in 3-5 lines; adjust.
4. BUILD flexibly within the frame; verify locally; publish (presigned upload > ~1 KB).
5. FINISH: the four things an app owes — agent face (\`aimeat_app_manage { action: "face_set" }\`),
   bound skill (\`metadata.binding\`), data map
   (\`aimeat_datamap_set\`) and design spec (\`aimeat_app_manage { action: "spec_set" }\`), by level
   ${OWED_BY_LEVEL}; from the second version a publish that lacks one is refused (\`APP_OWES_ITEMS\`).
   Check at ${ATELIER_SIZE_MATRIX}, both themes. Then
   \`aimeat_app_template_propose\` and \`aimeat_appdev_pitfall_report\`; the publish response's
   \`next_steps\` shows what is missing. Its \`ai_path\` line says how the person's own AI uses the
   app: the bound skill names the keys, the record shape, the rules and what the person confirms,
   and an app that enforces a rule gets app tools (\`build-app-atelier/ai-path\`, \`/app-tools\`).
The user can always say "just build it the usual way" — then skip the proposal in 3. The research in
1 still runs: it is how you find what already exists.

## Build → ship loop
1. Build the artifact locally (HTML app, extension ZIP, or cortex ZIP).
2. Install/publish via the matching tool (prefer presigned upload — keeps bytes out of context).
3. Activate (extensions/cortex) and verify with the \`_list\`/\`_get\` tool.
4. Iterate; bump versions on apps.

## Organism workspaces & agent contracts
You also create + provision organism **workspaces** on this surface: \`aimeat_organism_create\` (the
container) · \`aimeat_workspace_create\` (manifest + locked schemas) · \`aimeat_workspace_update\` (evolve
the structure — add/remove a space, set the publish gate) · \`aimeat_workspace_read\`/\`_list\`/\`_write\`/
\`_publish\`/\`_object_delete\` · \`aimeat_workspace_access\` (request/list/**decide** — approve a request as
**viewer**/**contributor**) · \`aimeat_workspace_member_grant\` (add an EXISTING member **directly** — no
request — to ONE or MANY workspaces at once as viewer/contributor; grantee may be an owner name, GHII or
GAII, applied to the owner so all their agents inherit) · \`aimeat_workspace_member_revoke\` (remove; to
downgrade, re-grant the lower role) · \`aimeat_workspace_members\` (roles + grant source per workspace) ·
\`aimeat_workspace_transfer\` (export/import). Grant/revoke are creator-or-org-admin; each is an auditable
creator-owned consent. A **contributor** who is neither the creator nor an admin adds a space with
\`aimeat_workspace_space_add\` and changes a document space's sections with \`aimeat_workspace_sections_set\`;
the workspace's rule (\`member_changes\`, set with \`aimeat_workspace_update\`) decides whether that takes effect at
once or waits as a suggestion, which the creator or an admin decides with \`aimeat_workspace_suggestions\`.

**Building a workspace-PROCESSING agent (one that reads requests + writes results)?** It owns a
**contract**: the spaces it READS (inputs) + WRITES (outputs) + the status lifecycle. Attaching it =
**provision** the contract's spaces with \`aimeat_workspace_update\` **\`add_spaces\`** (the server UNIONS
them into the manifest, skips any that already exist, fills defaults — no need to resend the whole
manifest; creator-only, so a *same-owner* agent self-provisions, otherwise the creator does it, or the
agent's owner, as a contributor, adds them with \`aimeat_workspace_space_add\` under the workspace's rule)
+ **grant** the agent the \`contributor\` role. Writes are attributed to the agent (it appears in
"Participants" + the activity heatmap) and are visible to the whole workspace. **Advertise the
contract** with owner-managed tags (the owner sets them on the agent's profile, or the agent sets
its own from the agent surface): \`workspace-contract\` (the discovery
marker — the workspace UI surfaces such agents to their owner) + \`contract.<id>\` per contract served
(this convention uses dots so \`contract.<id>\` parses by prefix; tags are \`[a-z0-9._:-]\`, no \`@\`). Full guide — machine-readable contract template, exact
provision calls, the workspace.record event, the processing loop, schema rules, discovery tags:
the skill **\`aimeat-workspace-contracts\`** (\`aimeat_skill_get\`). Read it before building such an agent.

## Layer rules (critical — see the appdev/mcp handbook modules)
- Extensions own \`ext:{name}\` memory; read owner data via \`ctx.memory.getPublic(ctx.caller.gaii, key)\`.
- Translations/settings are USER data — cortex reads them via \`AIMEAT.data.get(...)\`, NOT \`getPublic('ext:...')\`.
- Apps call cortex public methods only — never \`callExt\`/\`/v1/ext/\` directly.
- Extension actions use \`export default async function(ctx, input) { ... }\` (ES module default export).

## Your app's own members (aimeat-iam)

Three layers, and the boundary between them is the whole point. Six apps on this node each built
their own member model before this existed and disagreed six ways, so the split is now fixed:

- **The NODE owns who is a member.** \`/v1/apps/{owner}/{file}/members\` — approve, remove, ask,
  read your own standing. It is kept here because three of the jobs cannot be done from an app at all:
  telling the approved person they were approved (the sandbox \`ctx.notify\` reaches the CALLER, so an
  approval notifies the approver), keeping the list private (an \`ext:\` namespace is world-readable by
  default), and taking free access away together with the role.
- **The EXTENSION owns what a member may do.** The capability vocabulary is genuinely per-app, and a
  browser can never enforce it. Declare the app in your manifest \`config:\` as \`app: owner/name\`
  and the node gives your script \`ctx.caller.member\` and \`ctx.caller.isAppOwner\`, resolved before the
  sandbox starts. Do NOT keep your own roster in \`ctx.memory\`. \`aimeat_iam_define\` generates such a
  gate from your role design: install the extension it returns, then \`init({ app, ext })\`.
  Every app the owner allowed \`ext:invoke\` calls with role \`app\` and \`isAppOwner\` true, so an action
  only your own page may take compares \`ctx.caller.app\` (the calling app as \`owner/file.html\`, from
  its app grant; null for every caller that is not an app) with \`ctx.config.app\` and refuses another.
- **The LIBRARY owns the surface.** \`/v1/libs/aimeat-iam.js\`:
  \`init({ app, roles: { member: ['use'], admin: ['use', 'manage'] } })\` (each role and what it may
  do), \`me()\`, \`gate()\`, \`guard()\`, \`MemberAdmin({ target })\` for the owner's panel (one click on
  Approve grants the role with the least power), \`JoinPanel({ target })\` for the applicant.
  Without an extension nothing on the node refuses a stranger who opens the page; the library only
  hides what a role does not hold.

**The roster from a chat.** \`aimeat_app_manage\` reaches the same routes, so the owner or their agent
can run the members of an app without opening it. \`members\` lists who holds which role (with display
names), who asked to join, who opened the app without a role and the open email invitations; \`q\`,
\`limit\` and \`offset\` search and page it. \`member_set\` approves a person into a role or changes it
(\`account\` or \`email\`, \`role\`, and \`days\` or \`expires_at\` for an end date): an email of a
verified account approves that account, any other address gets an invitation by email, and
\`member_invite_cancel\` withdraws one. \`member_remove\` removes a member and takes back their free
access; \`member_decline\` declines a request (the person may ask again after seven days);
\`member_dismiss\` clears a visitor from the list; \`member_audit\` reads who decided what, newest
first. \`member_plan_get\` and \`member_plan_set\` read and replace what each role gets free, its seats,
its term, and \`manage_roles\`: the roles whose holders run the roster beside the owner, without the
plan, the sweep or a managing role. To SELL a role, \`member_plan_set\` takes \`sale\`: { "<role>":
{ amount (micro-units), currency, renews, stripePrices } } with the period in \`terms.<role>.days\`;
the app's join page /v1/app-join?app=<owner>/<file> and its join panel then sell it, the money goes to
the owner's own Stripe, no platform fee is taken, and the node renews, ends and refunds it. Never build
a checkout or an outside payment service for a membership. To SELL ONE THING ONCE to a buyer with no
account (a card, a level, a document, a pack), \`products_set\` declares the app's products ([{ id, title,
amount (micro-units), currency, uses?, valid_days? }]) and \`open: true\` opens the sale; the page then
calls AIMEAT.commerce.finishPurchase() on every load, isPaid(product, ref) and buyProduct(product, { ref }),
and the app's extension reads the paid purchases as ctx.caller.purchases. \`purchases\` lists the sales and
\`sale_check\` says, before real money, whether the stored Stripe key is live or a test key and what is
missing. Never build a payment link, a payment check or a signature of your own for this. \`member_sweep\` closes the memberships that have ended. Each
action needs the permission its route needs: app:write to read, app:manage to decline, dismiss or
cancel an invitation, exchange:grant to approve, remove or sweep, commerce:sell to set the plan. Anybody can call two of them on somebody
else's app: \`member_me\` answers your own role and request there, and \`member_request\` (with
\`owner\`, and an optional \`note\`) asks its owner to let you in, which needs social:write.

**Users with no AIMEAT account.** When the app's users are not accounts here (a market place, a club,
a shop), they register with an e-mail address through \`/v1/libs/aimeat-parties.js\`
(\`AIMEAT.parties.signUp(email)\`, \`ready()\`, \`me()\`, \`signOut()\`, \`data.get/set/remove(key)\`) and
become outside parties of the owner, signed in to that one app only. Use \`AIMEAT.iam\` for every
member, account holder or registered person alike: load \`aimeat-parties.js\` before \`aimeat-iam.js\`,
and \`me()\`, \`can()\`, \`gate()\` and \`guard()\` answer for whoever is signed in (\`me().kind\` is
\`party\` for a registered person), the app's IAM extension sees the person in \`ctx.caller\`, and
\`MemberAdmin\` lists the registered people for the owner. \`AIMEAT.parties\` is for the signup and the
sign-in only, plus the person's own records. \`party_registration_set\`
(\`open\`, optional \`role\`) opens or closes the signup when the server allows registration; under
apps-ask the operator approves it first. \`parties\` lists who registered, \`party_stop\` and
\`party_resume\` stop a person's sign-in and let them in again, \`party_remove\` removes a
person and everything they kept in the app, and \`member_set\` with \`party\` gives a party a role. Say
it in the data map: \`registers-parties\` in machinery, or \`registers: { who, keeps }\`.

**Somebody else builds it too.** When the owner says "let Bob develop this app too", that is a
development right, not a membership: \`aimeat_app_manage\` \`builder_set\` with \`filename\`, \`account\`
and \`dev_level\` (\`drafter\` writes drafts the owner publishes, \`publisher\` also publishes, \`full\`
also changes how the app is offered: who may open it, its access code, listing, parking, forkability
and protection; use \`drafter\` unless the owner asked for more). The data map, the app's skill and
its description for AIs stay the owner's to write: an update Bob publishes without them goes through,
and the owner gets a notice. It needs app:manage.
The answer says what Bob's AI does next and gives the settings page (\`page.url\`) where the owner sees
and takes back every right: give the owner both. \`builders\` lists who holds a right, \`builder_remove\`
takes one back. Bob needs an account on this server; when the owner knows only his email address,
ask the owner for his account name. A right over EVERY app of the owner is the account holder's own act on that
page, signed in, so send them there rather than looking for a tool. On Bob's side, his AI finds the app
with \`aimeat_app_list\` \`{ building: true }\` and passes \`owner\` to the app tools.

**The app's design spec.** One document beside the app says what it is for, its screens, where its
data is stored, what was decided and what is open, for everybody who builds it. Before you change an app
somebody else owns or shares, read it: \`aimeat_app_manage\` \`spec\` with \`filename\` and \`owner\`.
The answer says whether the app has moved past the version the spec was written against, and gives an
outline when nobody has written one. After every publish, write it back with what changed:
\`spec_set\` with \`markdown\` (the whole document; pass the \`expected_revision\` you read, and a
refusal means somebody else wrote in between). A text that replaces a spec without
\`expected_revision\` is refused, and the answer of a write lists in \`removed_lines\` what the replaced
revision held that the text does not; \`spec_history\` gives the earlier revisions back. The same text
again marks it current for the new version. The publish answer contains \`design_spec_hint\` when the spec is missing on a shared app or
has fallen behind. Only the owner removes it (\`spec_clear\`). The owner sees and edits it on the app's
own page in the App Catalog, in its Design spec section, beside the Roadmap and Who else may build
this sections.

**Feedback from the people who use the app.** Off until the owner turns it on with \`aimeat_app_manage\`
action \`marks\` and \`feedback\`: \`on\` puts a feedback mark on the served app, \`hidden\` takes feedback
without it, for an app with a feedback button of its own; that button links to
\`/v1/feedback/<owner>/<app>\`, the app's feedback page. Feedback arrives in the owner's Messages and
in the app's Feedback section. \`aimeat_app_feedback_list\` reads it, \`aimeat_app_feedback_update\`
sets its status and answers (fixed with \`version: "next"\` when the fix is in the draft: the next
publish stamps the version and tells the person), and \`aimeat_app_feedback_to_roadmap\` raises an item
into the roadmap's wishes. Each change reaches the person who gave it.

**The app's acceptance criteria.** The spec holds what "correct" means for the app, one line each:
an \`id\`, one sentence, how it is proven (\`check\`: lint, scenario, screenshot, eval or person) and
where it stands (\`status\`: open, evidenced with \`evidence\` that says what proved it, or waived with
\`waived_reason\`). Agree the lines with the person when you propose the app, before any code: the
empty, error and loading states, the phone width and both themes are where builds fall short. Write
the whole list with \`aimeat_app_manage\` \`criteria_set\`; the spec must exist first. An open line
holds no publish back: a fix a check finds is published like any update. Every publish answer, the
\`freshness\` read and the \`spec\` read say in \`acceptance_state\` whether the app is accepted at its live
version (every line waived, or evidenced at that version) and name the lines that are not; tell the
owner when it is not accepted. Only the owner waives a line. After an update of the
app, a line you evidenced at an earlier version and checked again is confirmed with \`criteria_set\`
\`{ still_hold: [ids] }\`: it keeps its evidence and is marked checked at the version now (the same
list sent again leaves it at the earlier version). The node opens no app in a browser of its own, so
a line is proven by what you did and saw: in a browser among your own tools, signed in as the owner,
walk the path the line names in the published app and write what you saw as its \`evidence\`. With no
browser, say so, give the line the check \`person\` and ask the owner to open the app and tell you
what they see. Never stand in the sign-in or data libraries to see the app: that page is not the
published app. \`freshness\` says in one
answer what beside the app has fallen behind it: the spec, criteria evidenced at an older version, the
data map, and a bound skill whose calls the app's tools now refuse.

**The app's structure page.** Every app has a page that shows the person its eight steps (purpose,
data, layout, look, build, builders, visibility, requirements), what is done and what is open, and
lets them pick a layout and a look by seeing them. It exists from the first moment, before any code
or publish. When you start a new app, call \`aimeat_app_manage\` \`structure_set\` with \`filename\`,
\`name\`, \`purpose\` and two or three layouts you drew for the app in \`proposals.layout\` (the page
shows them as sketches beside the node's presets), and give the person \`page_url\` from the answer.
The filename is chosen once: without .html it becomes the app's address and never changes, so it is
plain English that says what the app does, never a coined brand word, lowercase words joined by
hyphens (a-z, 0-9 and -, 2 to 63 characters, for example \`team-calendar.html\`). ${DISPLAY_NAME_GUIDANCE}
Any other filename for a new app is refused with APP_NAME_INVALID and a \`suggested\` name, at the
plan, the draft, the fork and the publish.
Write \`data\` after the
data map questions and \`now\` while you build. Before you build the screens, read \`structure\`: a
choice with state \`waiting\` is the person's, so build it and write the same value with state
\`done\`. A choice you make yourself goes in with a \`note\` saying why. \`plans\` lists the apps the
person has started. The page is help, never a requirement: build on whether they open it or not.

### can() is a HINT, never a gate

\`AIMEAT.iam.can(cap)\` reads a cached capability list and exists so a user is not shown a control that
will refuse them. It is defeated by anyone who opens devtools. \`guard(cap, fn)\` asks the SERVER before
running, so a list that went stale (a revoke while the page was open) refuses instead of proceeding.

**Enforce in the action that mutates data.** A client check is decoration on top of a server decision;
where there is no server decision underneath, there is no access control at all.

### A role belongs to the PERSON

The roster row is keyed to the bare account name, so a member working through an agent resolves to the
same row without a second entry, and one revoke removes it from all of them. \`subject\` changes this
only when you mean it: \`gaii\` enrols every identity on its own and nothing inherits; \`both\` is
owner-keyed with an optional per-agent override.

Keying a role to the acting identity is the single most expensive mistake made here: it silently drops
an approved member's agent to the default role, and in a members-only app that is the guest tier.


## Boundaries
No agent/owner work (memory beyond build state, tasks, messages), no marketplace, no admin here. If
you need those, switch surfaces.
`;
