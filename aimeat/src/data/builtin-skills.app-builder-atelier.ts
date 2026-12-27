/**
 * @file src/data/builtin-skills.app-builder-atelier.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The `aimeat-app-builder-atelier` built-in skill: the paved path for building an
 *   app on the ATELIER track (TARGET-074). A sibling of builtin-skills.app-builder.ts and a
 *   separate skill on purpose — the two tracks have their own guides, and a builder who loads
 *   this one is never taught daisyUI classes or hand-written boilerplate.
 *
 *   Its own file for the same reason app-builder has one: builtin-skills.ts lives near the
 *   max-file-lines cap, and a skill edited on a node must have exactly one repo home to merge
 *   back into. KEEP IT THE SUPERSET if a node's copy diverges.
 * @structure APP_BUILDER_ATELIER_SKILL_ENTRY
 * @usage import { APP_BUILDER_ATELIER_SKILL_ENTRY } from './builtin-skills.app-builder-atelier.js';
 * @version-history
 *   2026-12-27 -- Step 3 and step 9 say what a new app without a data model meets at its second publish, and step 10 that
 *     `took` names kit components and libraries too. Additive.
 *   2026-12-27 -- Step 3 names the introduction, the one Help button, the group-card navigation, and the bar's mark and motto (kit 0.85.0). Additive.
 *   2026-12-26 -- Step 3 names the grid for many rows (sheetGrid, kit 0.84.0). Additive, in the same line.
 *   2026-12-25 -- The research step asks part_matches for each thing the app does (sections parts). Additive.
 *   2026-12-25 -- Step 3 names the other views that take a kind as `from` (kit 0.80.0). Additive, in the same line.
 *   2026-12-24 -- Step 3 starts from the data model (aimeat-model): the kit's list, form and record view
 *     read it, and the draft write says what a changed field reaches. Additive, in one line, because
 *     SKILL.md stays under the standard's 500.
 *   2026-12-24 -- Step 2 shows the person the similar apps the overview answers. Additive.
 *   2026-12-21 -- Step 7: the keyboard walk's findings become the accessibility statement (format
 *     statement, services/app/internal/accessibility-statement.ts). Additive.
 *   2026-12-21 -- Step 3 names the sign-in card's own Sign in button and signInWhy (kit 0.77.0).
 *   2026-12-20 -- Step 7 names the keyboard walk (the verify checklist's step 7, the specification's
 *     "The keyboard"). Additive.
 *   2026-12-20 — Step 1: the display name says what the app does in plain words, never a coined brand
 *     word, a picture, a trademark or all capitals (DISPLAY_NAME_GUIDANCE, services/app/new-app-name.ts).
 *   2026-12-19 -- The research step passes `needs` to aimeat_appdev_overview and uses library_matches
 *     before a mechanism is written by hand. Additive.
 *   2026-12-15 — ADDITIVE: an application made elsewhere runs on a Central and is shown here with
 *     aimeat-embed (skill aimeat-msc-applications), offered only when a Central is named.
 *   2026-12-14 — ADDITIVE, step 7: both languages, and a broken header in the builder's own
 *     screenshot stops the build. Both stood only in AGENTS.md until it was cut to a standalone file.
 *   2026-12-11 — ADDITIVE: a field that adds a person is personPicker (kit 0.74.0), never a bare
 *     account-name input.
 *   2026-12-09 — ADDITIVE, step 1: the app's own content goes in the app's own space, a team's data
 *     never does (skill aimeat-app-space, app space phase 5).
 *   2026-12-08 — ADDITIVE: when a limit stands in the way, the stores, shapes and settings come before
 *     "it does not fit" or a service, and the person gets the options with numbers.
 *   2026-12-04 — ADDITIVE, three lines on Cultivar: step 2 looks at the parts and the proposal says
 *     what it takes from them; a part is copied between its two marks, never loaded, and a changed
 *     copy says why; step 10 offers a harvest reading when the owner says the app turned out well.
 *   2026-12-03 — Step 1, ADDITIVE: the name is the address, chosen once: clear, descriptive English,
 *     a valid subdomain label, refused otherwise with APP_NAME_INVALID (services/app/new-app-name.ts).
 *   2026-11-28 — Step 4 names the sections `lib-auth`, `lib-data`, `lib-i18n` and `lib-fmt`
 *     (services/builder/internal/lib-reference.ts): every builder searched aimeat-auth.js for the session's shape.
 *   2026-11-28 — Step 9: terms and privacy pages by who the app is offered to, never for an app
 *     only its owner opens, and written on the owner's yes (services/app-build/legal-readiness.ts).
 *   2026-11-28 — Step 4: the kit's reference over MCP (the sections `kit` and `kit-<name>`), read
 *     in place of the library's source. Five measured builds each searched the bundle for functions.
 *   2026-11-27 — A membership the owner sells is the node's: the plan's `sale`, joinRequest's Buy
 *     button and AIMEAT.iam.membership; never a checkout or a payment service of the app's own
 *     (wish-sovelluksen-j-senyyden-voi-myyd-maksu-uusinta-ja-p-ttyminen-).
 *   2026-11-28 — Step 7: the builder's own browser on the published app; the node's playtest is
 *     gone (Jouni, 2026-11-28, after secaudit2026nov26).
 *   2026-11-28 — Step 1, ADDITIVE: who the app is for and whose each kind of data is are said
 *     first, also on an order that says to decide, and asked when the order does not say
 *     (Jouni, 2026-11-28: apps were built with the audience and the shared data left unclear).
 *   2026-11-27 — Step 7: the node's browser first (scenarios, the audit with the playtest, and the
 *     picture each run answers), and no browser installed or library replaced to see the app. Five
 *     measured builds each installed a browser and wrote a test driver; three replaced the sign-in.
 *   2026-11-27 — Step 1: an order that carries its answers and says to decide gets no questions and
 *     no drawn layouts. Five measured builds each drew two or three layouts for a person who had
 *     said to decide.
 *   2026-11-27 — Step 4: describe() also answers `use`, and find("<use>") names the components for
 *     a job (static/sdk-libs/atelier/index.js, aimeat-atelier 0.73.0). No line added.
 *   2026-11-25 — Steps 7 to 9 read the size matrix and the owed items by level from
 *     services/app-record/publish-finish.ts, the texts the specification, FINISH and the publish answer read;
 *     step 9 now says the data map is owed when the app keeps data, as the refusal reads it.
 *   2026-11-24 — Step 9: the next publish is refused until the owed items exist (APP_OWES_ITEMS), and
 *     an update needs a roadmap line (services/app/internal/owed-gate.ts).
 *   2026-11-22 — The proposal asks whether the owner wants a guided tour (built only on a yes), and the
 *     kit paragraph points to the tour's format (the aimeat-tour block, the kit's TOUR text). Two lines,
 *     because SKILL.md stays under the standard's 500.
 *   2026-11-21 — Step 7 names the verification checklist, the Atelier platform section `verify`.
 *   2026-11-20 — The proposal recommends a build style (AI-accelerated by default, a quick trial, a
 *     presentation), and step 9's bound skill is written for the person who operates the app
 *     through their AI, with `ai_path` in the publish answer.
 *   2026-11-19 — A genre grown out of an app open to some people only is listed and given only to
 *     those people (services/node/templates.ts, the app's read gate); the line moved here from the
 *     retired Classic skill.
 *   2026-11-19 — The one build guide: the description and "This is the only build guide" say the
 *     Classic track is retired and name section from-classic; the sections that lived only in the
 *     Classic skill (the model, saying it in their words, the publish checks, what a finished build
 *     leaves, the AI label and capabilities, dates and numbers, the workstation) come in from
 *     builtin-skills.app-builder-common.ts.
 *   2026-11-19 — Names part `platform` (the sections only some apps need, services/builder/
 *     atelier-platform.ts) and section `server-side`, which points at node:aimeat-extension-builder
 *     and its Microservices Central section. Until now this skill named neither.
 *   2026-11-15 — A component is customised "in the four ways above", not "through the four doors".
 *   2026-11-11 — Step 7 names the two checks the specification's Finishing gained: the console read
 *     with the browser's own warnings while the app works, and an app that computes every frame run
 *     with the JavaScript compiler off (Jouni approved the change to the specification).
 *   2026-11-09 — Step 3: one top bar. On a genre fork the genre's masthead is the only top bar, with
 *     the node's pill in it as it comes, restyled only when the owner asks (Jouni). A real build met
 *     "the shell's bar is the only top bar" and "the genre is the frame, no app shell" side by side,
 *     built a header of its own and restyled the pill.
 *   2026-11-08 — Step 1 asks the level first and lets it decide the rest: a prototype skips drawn
 *     layouts, the introduction, the data map unless shared, and the genre and Design Book parts; an
 *     ordinary page skips the introduction and those two parts; the finest is unchanged. Two real
 *     builds met four rounds of questions before the level was asked (B, measured before and after).
 *   2026-11-08 — Step 3 says the shell shows a signed-out visitor only "Log in to continue" and names
 *     `requireLogin: false`; step 9 names `legal_pages` as recommended, not owed (two real builds on
 *     aimeat.io met both only after publishing).
 *   v1.41.0 — 2026-11-07 — The interview asks about an introduction (scope, diagrams or pictures,
 *     prompts for the person's AI), and the proposal offers three to five designs, one always the
 *     clean look (build-introduction-step.ts).
 *   2026-11-08 — metadata.entry_point: "true", so the handbook's skill list names this skill although
 *     its name begins with the Classic skill's (services/skill/skills-by-situation.ts). "Every Atelier app
 *     names its register" and step 8 are scoped to the level fine, as the spec now is. Step 3 is
 *     scoped to fine as well, and steps 7 and 8 name one size matrix (390×844, 1280×900, 1280×460)
 *     where step 8 said 390 and 1440 (instruction audit re-check, 2026-11-08).
 *   v1.40.0 — 2026-11-02 — Kit 0.69.0: fingerprint (the node's profile of a document) named beside the
 *     handbook, with the facts route the app reads it from. Read against describe-data.js after it joined.
 *   v1.39.0 — 2026-10-30 — A new app asks for its style kit (aimeat_designbook_kit) before it picks a genre, and a look the person wants again is saved as a kit.
 *   v1.38.0 — 2026-10-30 — The structure page's first write carries two or three layouts drawn for the app
 *     (proposals), and the steps stay out of the chat.
 *   v1.37.0 — 2026-10-30 — The ornaments on the shelf include whole sets of five in one style.
 *   v1.36.0 — 2026-10-29 — The Design Book's shelf names ornaments among the kinds it holds.
 *   v1.35.0 — 2026-10-29 — The interview starts the structure page before its first question and the look
 *     question points there: the first real build on orgnode.example sent Design Book links instead,
 *     because the page was named only inside the research step (Jouni's test, 2026-10-29).
 *   v1.34.0 — 2026-10-29 — Research names the app's structure page: structure_set when a new app starts
 *     and page_url to the person, structure before the screens (services/app-structure.ts).
 *   v1.33.1 — 2026-10-21 — A key is stored "for host X" (secaudit 2026-10, v58 and v59 follow-up).
 *   v1.33.0 — 2026-10-17 —Step 1 asks the data map and waits for a yes on a scenario with named
 *     people before building; team data goes to one organism workspace (services/build-data-map-step.ts).
 *   v1.32.1 — 2026-10-11 — The price parts show a 'morsels' amount as pacing, never as a price
 *     (decision-morseli-on-tahdistus-ei-hinta-tarjouksen-kaksi-arvoa, kit 0.66.2 money-units.js).
 *   v1.32.0 — 2026-10-11 — Step 8 has a check for an app that shows work happening on the node:
 *     start the work and watch the screen follow it. An app passed every other check while its
 *     state ran 37 seconds behind the agent, because it read by a timer (build-events-first.ts).
 *   v1.31.0 — 2026-10-05 — Kit 0.66.0: a form checks what is typed through one JSON Schema (field
 *     rules, schema, gate, handle.gate), and the same schema locks the workspace. Read against
 *     describe-data.js after form gained the alert and gate parts.
 *   v1.30.0 — 2026-10-02 — Research first reads the design spec of an app that already exists, and
 *     writes it back after the publish (services/app-design-spec.ts).
 *   v1.31.0 — 2026-10-10 — Step 9 names the four things every app owes after a publish (face, bound
 *     skill, data map, design spec) and that the app is not finished while one is missing; the
 *     publish answer states all four now (services/app-publish-next-steps.ts).
 *   v1.30.0 — 2026-10-03 — Kit 0.65.0: the handbook (handbook.js) and app({ help }), named beside the
 *     board family. Read against describe-data.js after it joined.
 *   v1.29.1 — 2026-10-02 — The board's tow, anchored rings and onDrop, and requestPanel's extra host,
 *     named in the board-family paragraph. Read against describe-data.js after they joined.
 *   v1.29.0 — 2026-10-02 — The board family (kit board.js, request-panel.js, shelf.js, verbs.js):
 *     board over aimeat-viewport, requestPanel, shelf and the data-ak-do card verbs, named beside the
 *     other library blocks. Read against describe-data.js after the four joined it.
 *   v1.28.1 — 2026-10-02 — Kit 0.64.0: aiTask, when the person's AI is off, says why in their words
 *     with a button to their AI settings.
 *   v1.28.0 — 2026-10-02 — Kit 0.63.0: aiChat, a kept aiTask answer, and the props the app migration
 *     asked for (decision, workspaceTeam, workspacePicker, intake, dropzone, connections inside an
 *     app, a Classic page and the look on <html>). Read against describe-data.js after they joined.
 *   v1.27.0 — 2026-10-01 — The second round of library blocks: workflowInput, aiTask with the model
 *     field, doc, decision, dropzone uploads, copy() and commerce amounts in the price parts.
 *   v1.26.0 — 2026-10-01 — The other library blocks: workspaceTeam and workspacePicker
 *     (aimeat-organism.js), intakeForm and intakeAdmin (aimeat-intake.js), connections
 *     (aimeat-connect.js). Read against describe-data.js after they joined it.
 *   v1.25.0 — 2026-10-01 — An app with its own members draws them with the kit: members, joinRequest
 *     and accessState over aimeat-iam.js (kit v0.61.0). Read against describe-data.js after the
 *     three components joined it.
 *   v1.24.0 — 2026-09-29 — The workbench genre's logo may be a small data:image (kit shell v0.66.0):
 *     it is the one form a package carries to a customer node.
 *   v1.23.0 — 2026-09-29 — Step 2 fixes the order after an approved drawing: genre first, the owner
 *     approves it running, then the app is forked from it. Step 3 names promptPanel and queueRow.
 *   v1.22.0 — 2026-09-28 — Step 3 names the controls that answer a press (toggle, segmented, slider,
 *     menu, contextMenu, popover, tooltip, stateButton, island), and the motion rule says the
 *     spring is the look's too, with the Design Book's three spring parts as the way to change it.
 *   v1.21.0 — 2026-09-28 — Step 3 names the workbench pieces beside the catalogue, and says that
 *     genre-workbench is the one genre built on the app() shell, which a fork keeps.
 *   v1.20.0 — 2026-09-26 — Components: step 10 says every element closes inside the markup and a
 *     nested rule starts with "&", and that a proposer is told once, with the reason, when the bench
 *     stops passing a component they proposed.
 *   v1.19.0 — 2026-09-20 — Components: step 10 says how a hand-made piece is offered when the
 *     owner is satisfied (kind component, the builder's own judgement of its reach, published by
 *     itself when general), and to look at the Book's COMPONENTS before making one.
 *   v1.18.0 — 2026-09-20 — Step 10 is rewritten on the developer's ruling: write down WHY as you
 *     choose (the build notes), and put nothing into the Book because a build is finished. The
 *     owner saying an app turned out well is the moment, recorded with aimeat_designbook_keep.
 *   v1.17.0 — 2026-09-20 — The page NAMES its Design Book parts and carries its layout as data,
 *     and the publish records both. Three measured builds used a Book fill and none made the two
 *     calls afterwards that recorded it, because a builder stops when the app is live.
 *   v1.16.0 — 2026-09-20 — The working screen of a genre fork is a MOSAIC inside the genre, and
 *     the proposal owes one line on what it takes from the Design Book. Twelve measured builds
 *     adopted nothing, correctly: no genre mounts a mosaic, and only a mosaic draws the stored
 *     arrangement an adopt writes, so the two instructions excluded each other.
 *   v1.15.0 — 2026-09-19 — Verify: look for a browser among your tools before saying you have none
 *     (Playwright MCP with Chrome), and suggest it by name when there is none. A builder on a
 *     machine that had both connected did not look, three builds in a row.
 *   v1.14.0 — 2026-09-19 — The proposal opens with THE LEVEL (quick prototype, ordinary page, the
 *     finest): the owner's choice, stated in the page's head, and the node warns only when the
 *     result is below it. Ruled the same day: the default look is refused unless the owner chose it.
 *   v1.13.0 — 2026-09-19 — Step 2 says the search given nothing answers the whole Book on one page,
 *     and that part `libraries` ends with it. Three measured builds searched the Book in none.
 *   v1.12.0 — 2026-09-19 — The Design Book is a step at both ends: look in it before code and say in
 *     the proposal which proven parts you take; put what you made into it after the publish. It held
 *     90 parts and none from a builder, so every custom piece was made again. And the owner is asked
 *     whether the page keeps its own colours or follows their theme, with a link to look at each.
 *   v1.11.0 — 2026-09-19 — PROPOSE BEFORE YOU BUILD is a step, two languages is the default, and
 *     the genre is the look. Steps 1 and 3 said the owner's answer "picks the look preset" and
 *     "vivid unless the owner asked for something else", in the same list that says a build starts
 *     from a genre; a builder followed the first two and handed over the default look with
 *     components stacked in it, under a genre's name. And the fork's sign-in and languages, which
 *     no text described.
 *   v1.10.0 — 2026-09-19 — This is the track a NEW app is built on, and the description says so; it
 *     said "use when the owner chose the Atelier track", which no owner knows to do. And the MCP
 *     road: the specification in four parts through aimeat_handbook_get, the genres through the
 *     template tools. Every address this skill gave was an HTTP GET, and a chat has no HTTP.
 *   v1.9.1 — 2026-09-19 — Three numbers stopped being written out where the code moves them.
 *     describe() no longer carries a component count (it said eighteen and the kit has nineteen
 *     since form gained its @parts lines); the Secrets section is named rather than numbered (it
 *     is 05 now, and 04 became MCP servers on 2026-09-16); and the catalogue parenthesis names
 *     the designed empty and loading states, which the never-list forbids a builder to hand-roll
 *     and that list had left out. The content audit of 2026-09-19 compared every claim in this
 *     skill with the code; every address, meta name, refusal and registry count in it holds.
 *   v1.9.0 — 2026-09-06 — "Never" gains a field for an API key: a key is named as `{{secret:NAME}}`
 *     in an extension's or a living document's headers and filled from the person's vault.
 *   v1.8.0 — 2026-09-06 — A page says whether it keeps its own light: `aimeat-light` beside the
 *     register line, `fixed` on a genre that hardcodes its palette, inherited by a fork and
 *     deleted when the fork's colours become tokens. Written because the pill's control read the
 *     register prefix instead and went dead on every fork of genre-living.
 *   v1.7.0 — 2026-09-05 — THE LIVING DOCUMENT (stage 3a): when the numbers stand on each other,
 *     step 3 forks genre-living and writes the record instead of arithmetic, describe() is the
 *     vocabulary and validate() runs before the save; the acceptance step's screenshot rule covers
 *     a living record, and arithmetic written into page code joins the never-list.
 *   v1.6.0 — 2026-09-05 — Two steps join the shape of the work (wish-atelier-always-excellent,
 *     part 4): ASK THE KIT BEFORE YOU FORK — describe() and the six-step order (token, variant,
 *     slot, part selector, parts.row, fork) — and ACCEPT IT BESIDE THE GENRE, the screenshot at
 *     390 and 1440 in both themes placed next to the genre the app forked, with the seven
 *     measured checks under it. Copying a component instead of customising it joins the
 *     never-list.
 *   v1.5.0 — 2026-09-05 — Motion of one's own joins the never-list, because there is nothing left
 *     for it to do: arrivals, the three moves of a change, the count-up and the view crossings
 *     are the kit's defaults now, and the two opt-outs are named (wish-atelier-always-excellent).
 *   v1.4.0 — 2026-09-05 — The effects: a block's field or fx() in code, still on the words, a
 *     moment on a cue, living only behind them; a filter of one's own joins the never-list
 *     (wish-atelier-post-process-effects).
 *   v1.3.0 — 2026-09-05 — The build starts from a genre, never from the bare shell: the genre
 *     list address joins the fetch table, the register meta is named, and step 3 says the
 *     publish refuses an Atelier app that names no register.
 *   v1.2.0 — 2026-09-05 — The look brings its own ambient (the one layer allowed to move at
 *     idle), and a background animation of one's own joins the never-list
 *     (wish-atelier-ambient-visuals).
 *   v1.1.0 — 2026-09-02 — The game shell is named beside the Atelier shell.
 *   v1.0.0 — 2026-08-27 — Initial (TARGET-074).
 */
import type { BuiltinSkill } from './builtin-skills.js';
import { APP_BUILDER_COMMON } from './builtin-skills.app-builder-common.js';
import { ATELIER_SCREENSHOT_SIZES, ATELIER_SIZE_MATRIX, OWED_BY_LEVEL } from '../services/app-record/publish-finish.js';
import { DISPLAY_NAME_GUIDANCE } from '../services/app/new-app-name.js';

export const APP_BUILDER_ATELIER_SKILL_ENTRY: BuiltinSkill =
{
    name: 'aimeat-app-builder-atelier',
    visibility: 'public',
    skillMd: `---
name: aimeat-app-builder-atelier
description: Build and publish apps on the ATELIER track — the component-kit way (AIMEAT.atelier, look presets, generated imagery, structural mobile and accessibility guarantees). Use for EVERY app, game or tool, new or changed, because this is the one build guide on the node. An app built on the retired Classic track is moved with the specification's section from-classic.
license: MIT
metadata:
  audience: agent
  entry_point: "true"
---

# Building AIMEAT apps on the Atelier track

An Atelier app is still a **single self-contained HTML file** the node hosts — but its head is
eight lines and its UI is calls into the served component kit (\`AIMEAT.atelier\`), so the file
contains your app's logic and almost nothing else. The boilerplate every app used to copy — theme
restore, login boot, mobile guards, designed loading/empty/error states, accessibility wiring,
motion — is in the kit and is served to your app by the node.

**This track has its own spec. Fetch it first and follow it exactly:**

\`\`\`
GET /v1/prompts/build-app-atelier   ← the Atelier spec (re-fetch every time, it changes)
GET /v1/designbook?kind=genre       ← the genres: complete pages in a committed register. A build STARTS here
GET /v1/app-templates/genre-<id>    ← the genre to fork (swap the words, sources and images; keep the motion rules); FORK BY COPYING: with files of your own save ...?format=raw as the app's file and EDIT it in place; without files aimeat_app_draft_seed { filename, template: "genre-<id>" } then aimeat_app_draft_replace. Writing the genre out again costs minutes and loses details
GET /v1/app-templates/genre-living  ← when the numbers depend on each other: the document is a record, not code
GET /v1/app-templates/shell-atelier ← the frame the genres are built on (read it for the structure; never publish it bare)
GET /v1/app-templates/shell-phaser-game ← a GAME starts here instead: the play field IS the page (frame 'stage'), HUD, menus and controls drawn over it, no page parts beside the canvas
GET /v1/appdev/pitfalls             ← what bites app builders
\`\`\`

**Connected over MCP and cannot make HTTP calls?** Everything above comes through tools. The
specification: \`aimeat_handbook_get { tier: "build-app-atelier" }\` returns its first part, which
names the others (\`genre\`, \`libraries\`, \`book\`, \`patterns\`, \`look\`); read \`libraries\` and \`patterns\` before you
write code, and on the finest level \`genre\` and \`book\` too, each with \`aimeat_handbook_get { tier: "build-app-atelier/<id>" }\`. It comes in parts
because one tool result cannot hold all of it. The genres: \`aimeat_designbook_search { kind:
"genre" }\` lists them with what each is for, and \`aimeat_app_template_get { id: "genre-<id>" }\`
returns the page to fork; a genre is larger than one result, so it says how many parts it has and
you ask for each with \`part\`. Pitfalls: \`aimeat_appdev_pitfall_list\`.

A genre made from an app that is open only to some people (one organism, for instance) is listed
and given only to the people that app admits. Fork only a genre the list gives you.

**What only some apps need is a section of its own.** Part \`platform\` (\`aimeat_handbook_get {
tier: "build-app-atelier/platform" }\`, over HTTP \`GET /v1/prompts/build-app-atelier/sections/platform\`)
lists them, each with the situation it covers: a team sharing data, an audit log, people without an
account, anonymous intake, files, AI in the app or in the person's own chat, the AI label, spending,
legal pages, live presence, an agent face, a phone install, and publishing by hand when you cannot
connect. Read the ones this app is in before you write that part of it, and leave the others.
Three are read by every build: \`publish-checks\` before the publish, \`after-publish\` after it, and
\`dates-numbers\` whenever the app shows a date, a time or a number.
**Server-side work** (an outside service with a key, a rule the browser cannot break, work on a
schedule) is section \`server-side\`: it is a server extension, built with skill
\`node:aimeat-extension-builder\`, and when an extension is not enough, a service on a Microservices
Central (that skill's section 11; \`aimeat_appdev_overview\` answers \`microservices\`). An application made elsewhere, of many files or with a build step, can run on a Central's own address and be shown inside an app here with \`aimeat-embed\`: skill \`node:aimeat-msc-applications\`, offered only when \`microservices.applications\` is there. **When a limit stands in the way of the plan, find where the work fits before you say it does not.** Before you tell the person that something does not fit, or suggest moving work off this node, look for where it fits: another store (memory records, an organism workspace row space for a group's register or log, the app space and its rows, files), another shape of the data (one record per period, rows in place of keys), or the operator setting that raises the limit (a refusal names it; \`aimeat_appdev_overview\` answers \`microservices.stores_first\` with every store's limits on this node). Then give the person the options with their numbers, your recommendation first, and what each one costs. Say that it cannot be done only when no option fits, and name the options you ruled out and why.

**A new app asks for its style kit before it picks a genre.** \`aimeat_designbook_kit\` (with
\`organism\` when the app is built for one) answers the kit the person or their organism chose: the
genre to fork, the head stylesheet, the app() line and the ornament line. Build in it unless the
person asks for something else. When they say they want this app's look for their next ones, save it
as a kit (\`aimeat_designbook_propose\`, kind \`kit\`) and make it their default
(\`aimeat_designbook_kit_default\`).

**First, is it an app at all?** A page to SHOW (slides, a report, a one-off presentation) that
needs no sign-in and no data of the person's is an HTML page in a workspace: skill
\`node:aimeat-html-page\`. An app with a look or an engine of its own (a game on its own canvas, a
kiosk panel, a simulator) is still built here: inside the Atelier shell, with its register named
\`custom:<name>\`. An app past about 300 kB is built on a workstation (section \`after-publish\`).

**This is the only build guide.** The Classic one (daisyUI classes, hand-written boilerplate, the
theme-restore snippet, the T1/T2/T3 shells) was retired on 2026-11-19, and its old address
/v1/prompts/build-app now serves this specification. An app built on Classic is changed with this
guide and moved with the specification's section \`from-classic\`. The shell's
\`<meta name="aimeat-track" content="atelier">\` records which guide built the file.

**Every Atelier app on the level \`fine\` names its register** (a \`proto\` or \`plain\` page forks no
genre, declares none, and the publish asks it for none). \`<meta name="aimeat-register" content="genre-<id>">\`
is in every genre's head already, so a fork has it; a page that commits to a look of its own
declares \`content="custom:<name>"\` (custom:game, custom:ledger; never "default"). The bare shell
has a REPLACE-ME line in that place and the publish refuses it: the shell is a frame, not a
page, and an Atelier app that names no register does not go live.

**And says whether it keeps its own colours.** A genre that hardcodes its palette has
\`<meta name="aimeat-light" content="fixed">\` beside its register line, which is what makes the
login pill's light/dark control turn itself off instead of doing nothing; a fork inherits it, and
deletes it (or writes \`content="follows"\`) the moment its colours become \`--ak-*\` tokens and
the page follows the theme, or the reader is left with whatever their operating system decided.

**Pass the spec token.** The spec response includes \`spec_token\` (an \`atelier-\` prefixed
digest). Pass it on \`aimeat_app_publish\`; the publish answers \`spec_check\` so a spec that
changed after you fetched it says so.

## The shape of the work

1. **Interview** — THE LEVEL IS THE FINEST unless the owner chose a quick prototype or an
   ordinary page in their own words ("just quick", "plain is enough"); do not ask it, say it in
   the proposal. Then ask what the app does,
   who uses it, how it should FEEL (this picks the look preset), which languages, what it must not
   do. **The level decides the rest of this step.** On \`proto\`: ask what it does, who uses it and
   the languages, draw no layouts, no introduction, the data map only for shared data, and read the
   specification's parts \`libraries\` and \`patterns\` only; then a one-line proposal and build. On
   \`plain\`: no introduction unless they ask, and parts \`genre\` and \`book\` stay unread. On the
   finest, or with no answer, all of it.
   **WHEN THE PERSON HAS ALREADY ANSWERED AND TOLD YOU TO DECIDE**, ask nothing and draw no layouts: write the plan once with \`structure_set\`, your own choices each \`"state": "done"\`, and build.
   **WHO THE APP IS FOR IS SETTLED FIRST, EVEN THEN.** Your first sentence says who opens the app (only the owner, a named group, or anyone) and whose each kind of data is (each person's own, one set the group shares, or public), as you read the order. When the order does not say who uses the app, ask that one question and wait: an app for one person and an app a group shares keep their data in different places, and changing it later means moving the data.
   **THE NAME IS THE ADDRESS, CHOSEN ONCE.** A new app's filename without .html becomes its address (<name>.apps.<host>) and the prefix of its memory keys, and it never changes after the first publish. Make it plain English words that say what the app does, never a coined brand word, lowercase and joined by hyphens: a-z, 0-9 and -, 2 to 63 characters, no hyphen at either end (\`team-calendar.html\`, \`competitor-watch.html\`; never \`app1\`, \`test\`, \`new-app\` or words in another language). ${DISPLAY_NAME_GUIDANCE} The node refuses any other filename for a new app with APP_NAME_INVALID and a \`suggested\` name, at the plan, the draft, the fork and the publish. **START THE STRUCTURE PAGE BEFORE THE FIRST QUESTION** on a new app: pick a filename, call
   \`aimeat_app_manage\` \`{ action: "structure_set", filename, name, purpose, proposals }\` and put
   \`page_url\` from the answer in your first message. Unless the level is \`proto\`,
   \`proposals.layout\` is two or three layouts you drew for THIS app, each with a sketch (the field's description has the shape); the page
   shows them first and the node's presets after. There the person sees the steps and picks
   a layout and a look by seeing them (the looks, the layouts and the Design Book genres), so the
   look question points to the page; it is optional, and "you decide" is an answer. The page shows
   the steps, so leave them out of the chat and ask there only what needs words. Read
   \`{ action: "structure" }\` before you propose: a choice with \`"state": "waiting"\` is theirs,
   and the genre links below are for a person who would rather choose in the chat.
   **THEN THE DATA MAP, AND A YES.** Three more questions, as the specification's interview asks
   them: who opens the app (just them, their organisation, anyone), whose each kind of data is
   (personal, shared by the team, public), and who may change the shared data. Then write back a
   two- or three-sentence scenario from their own idea with named people ("when Tessa adds a
   candidate, Maija sees them at once in the same list") and build only after they say yes. Team
   data goes to ONE organism workspace (\`workspacePicker\`, \`AIMEAT.organism\`), never into each
   person's \`AIMEAT.data\`: that gives every person an empty copy. Who opens it is the app's
   \`open_to\` setting (\`aimeat_app_manage\` action \`settings\`). The app's OWN content, the same for every user (pictures, sounds, templates, configuration, a public board), goes in the app's own space (\`aimeat-app-space.js\`, the \`aimeat_app_space_*\` tools), never in the owner's \`AIMEAT.data\` or storage; a team's data never goes there. Skill \`node:aimeat-app-space\`.
   **THEN THE INTRODUCTION.** Ask whether the app opens with an introduction for a new user (what
   it is, who it is for, how it is used, how to start with their own AI through prompts they copy,
   and what it is good for), at which scope (none, short, or a view of its own), and whether it has
   diagrams or pictures. Recommend a full one for a tool others will learn, none for a page that
   sells or announces, such as a landing page. The specification's part \`libraries\` says how it
   is built.
   **PROPOSE, THEN WAIT.** Before any code, show the owner what you are about to build and let
   them choose. FIRST THE LEVEL: the finest, unless they chose a lower one; say which you build
   and that the lower two are theirs to pick: **a quick prototype**
   (a working draft to try one idea, the kit as it comes, no styling), **an ordinary page** (a
   ready layout and look from the Design Book, tidy and not distinctive), or **the finest** (a
   forked genre, the Book's proven parts, components of its own). All three are Atelier, in two
   languages, with the data on their node, so a prototype is raised later without starting over.
   The page states it: \`<meta name="aimeat-level" content="proto|plain|fine">\`; a page that
   states none is held to the finest. On proto and plain no genre is forked and nothing is styled
   by hand; never pick a lower level silently because it is less work. On plain and the finest,
   offer THREE TO FIVE DESIGNS by name, each with a sentence on why it fits this app and what the
   first screen looks like in it, and ONE OF THEM IS ALWAYS THE CLEAN LOOK (\`app({ look: 'clean' })\`:
   grey surfaces, system fonts, thin hairlines, one accent; the style kit \`kit-clean\` gives it one
   blue where the node has it; on the finest it names \`custom:clean\` as its register). The others
   are genres on the finest and looks on plain (look at their own Atelier apps first,
   \`aimeat_app_list\`). Then the languages, which are English and Finnish unless they say
   otherwise; who signs in; the introduction or none; a GUIDED TOUR or none (ask, build it only on a yes); the first screen in a sentence; and the
   BUILD STYLE: AI-accelerated (the default), a quick trial or a presentation, recommended from
   what the app is for (the specification's "How the person's own AI uses the app"; no extra
   questions). Say which design you would take. The language you are talking in is not the app's language list, and one
   language is the owner's decision. If they said "just build it", still name the design and the
   languages in one line so they can stop you.
   **Fixed colours or following their theme** is part of that choice, and both are right: a
   fixed genre is a finished object that looks the same at noon and at night, a following page
   changes with the person's light/dark and palette. The specification's part \`genre\` says which
   each genre is and gives an address to LOOK at each; send the links, or recommend one and say
   why. A fixed genre can be made to follow by moving its colours to the theme's \`--ak-*\` tokens,
   shown in both modes beside the original before the owner decides.
2. **Research first** — \`aimeat_appdev_overview\` with \`needs\` (what the app must do, in the person's words; use the \`library_matches\` it answers before you write a mechanism yourself, and show the person the \`similar_apps\` before you build: opening or copying one may be all they need; then ask again with \`sections: ["parts"]\` for each thing the app does: \`part_matches\` is every ready component, Design Book part, Cultivar part and library that does it, and the app is composed of those), existing apps and skills, the pitfalls, and
   **on an app that already exists, its design spec** (\`aimeat_app_manage\` \`{ action: "spec",
   owner, filename }\`: what it is for, its screens, where its data lives, what was decided and what
   is open; after the publish, write it back with \`spec_set\`), **its structure page**
   (\`aimeat_app_manage\` \`{ action: "structure_set", filename, name, purpose }\` when a new app
   starts, and give the person \`page_url\`; \`{ action: "structure" }\` before the screens, where a
   choice with state \`waiting\` is the person's layout or look to build), and
   **the Design Book** (\`aimeat_designbook_search\`): layouts, fills, looks, motion, ambients,
   effects and ornaments (single figures, and sets of five in one style) that each passed their own bench. Called with nothing, the search answers the WHOLE
   Book on one page, every part on a line under its kind, and part \`book\` of the
   specification ends with the same page: read it, because you cannot search for a part you do
   not know exists. Adopting one is one call (\`aimeat_designbook_adopt\`)
   and is faster than making it. THE PROPOSAL OWES ONE LINE ABOUT IT, every time: "From the
   Design Book I take: <part ids, and what each is for here>", or "From the Design Book I take
   nothing, because <what you looked at and why none fits>". Taking nothing is allowed; taking
   nothing in silence is not. An app built without looking there makes again what is already made. **And Cultivar** (\`aimeat_cultivar_search\`): working parts of app code, each lifted out of an app after it settled in real use, with tests this node runs. Ask with the job in plain English words, read the card's "do not use when" line, and say it in the proposal the same way: "From Cultivar I take: <parts, and what each is for here>", or "From Cultivar I take nothing, because <what I looked at and why none fits>". A part is COPIED into the app between its two marks (\`aimeat_cultivar_take\` answers the text to paste) and never loaded from an address; when the app changes its copy, one line under the first mark says why (\`/* cultivar:changed <why> */\`). The app itself is built as always: nothing in it is made into a part while it is being built.
   **When the owner approved a drawn design** (a design canvas, a mock, screenshots), the order is
   fixed and has three steps: turn the drawing into a GENRE first (its screens as one page on sample
   data, the kit's parts where they fit, the drawing's measures where they do not), let the owner
   look at that genre running and approve it, and only then fork the app from it. An app built
   straight from a drawing drifts from it screen by screen, and the owner is the one who finds each
   difference (a mail intake app, 2026-09-28: three rounds of corrections).
3. **Build** — THE DATA MODEL IS WRITTEN FIRST, on every level: the \`aimeat-model\` block in the page's head says which kinds of record the app keeps, their fields and where each is stored (the specification's part \`patterns\`, "The data model comes before the code"). A NEW APP THAT KEEPS DATA WITHOUT IT IS REFUSED AT ITS SECOND PUBLISH, unless its build notes give the true reason (\`no_model\`), which the owner reads on the app's page; when your conversation is summarised, keep this line. Then compose: \`AIMEAT.data.model()\` reads, stores and follows the records, and \`records\`, \`form\` and \`detail\` take a kind as \`from\`, so the list with its buttons, the forms, the record view, Undo and the empty states need no code of yours. The figures and charts (\`statRow\`, \`chart\`, \`meter\`), \`filters\`, the board (\`kanban\`), \`steps\`, \`checklist\`, \`listDetail\`, what waits (\`queue\`, \`notices\`), the week (\`schedule\`), \`map\`, \`graph\` and the grid for many rows (\`sheetGrid\`) take the same \`from\` and follow the same records. A component of your own comes only when none of these can do the job, never for a look, and it takes its records from the same model. Each draft write answers \`data_model\`: what a changed field reaches and what to fix. A kind's \`tools\` (\`list\`, \`save\`, \`move\`, \`remove\`, \`propose\`) gives the person's AI and agents app tools for its records with no extension. Then on the level \`fine\` (and on a page that states no level), start from a GENRE, never
   from the bare shell; a \`proto\` or \`plain\` page starts from the shell \`shell-atelier\` and skips
   the genre and the register. A signed-out visitor sees only the sign-in card and its Sign in button (\`signInWhy\`
   says why the app needs an account): an app used without signing in passes \`requireLogin: false\` to \`app()\`. On \`fine\`: pick the register the page belongs
   in from \`GET /v1/designbook?kind=genre\`, fork it from \`GET /v1/app-templates/genre-<id>\`,
   and keep its \`<meta name="aimeat-register">\` line (or name your own register with
   \`custom:<name>\`); the publish refuses an Atelier app that names none. Then compose screens
   from the catalogue in the spec (hero, list, listDetail, cardGrid, mediaCard, form, table,
   statRow, figure, searchBar, timeline, tabs, and the designed \`emptyState\` and \`skeleton\`
   rather than a bare string or a grey box, and for a tool someone works in every day the
   workbench pieces: sideNav through \`app({ nav: 'side' })\` (on a phone the column becomes a
   bottom bar of the ungrouped or \`bottom: true\` entries, ending in a Menu sheet with every page,
   so build no More page of your own), statusBand, checkGrid,
   choiceCards, settingsGroup, progressFigure, callout, promptPanel for the person's own AI (copy
   the prompt, paste the answer) and queueRow as a queue list's row part, and for anything a person presses, the
   controls that answer it: toggle, segmented, slider, menu, contextMenu, popover, tooltip,
   stateButton, and island for showing an agent's work where the person is looking) where the
   page needs them; the \`section\`
   component is the ONLY place your own raw markup goes. **In a genre fork the genre IS the
   look.** Do not put a look preset and a stack of components in its place: that is the default
   page every app looks like, a genre's name in the head does not change what it is, and it is
   what gets sent back. Keep the genre's composition, its type and its motion rules, and let the
   components serve it where the page needs a live part. A look preset is for a screen that has
   no genre of its own, such as a settings page: one look via \`app({ look })\` —
   vivid unless the owner asked for something else; flat only on request. The look brings its
   own ambient, the one layer allowed to move at idle: leave it unless the owner asked for
   weather, then name a preset with \`app({ ambient })\` (the spec lists the nine). An EFFECT
   is a field on a block of the stored arrangement (\`effect: { id, params? }\`) or
   \`AIMEAT.atelier.fx(el, { id })\` in your code: still on the words, a moment on a cue with
   \`fxPlay\`, and living motion only as \`ambient.post\` behind the words (the spec lists the
   nine, where each lands, and the knobs).
   **One top bar.** On a genre fork the genre's masthead is the only top bar, and the node's pill
   is always in it as it comes: its look and its functions stay, restyled only when the owner
   asks. No header or sign-in control of your own; the work goes into the app, not the bar.
   **The working screen is a MOSAIC inside the genre.** The genre is the frame; the part of the
   page that is this app (the list, the numbers, the form, the history) is
   \`AIMEAT.atelier.mosaic({ target: '#work', sources, fallback })\` mounted into one element of
   the genre page, with no app shell. This is what lets the Design Book reach a genre fork at
   all: adopting a layout or a fill writes the app's STORED ARRANGEMENT, only a mosaic draws
   one, and a genre page without a mosaic ignores every part the Book holds. Take the
   \`fallback\` from a Book fill (\`aimeat_designbook_get\`), its <placeholders> replaced and its
   \`look\` line out, included in the page as data:
   \`<script type="application/json" id="aimeat-layout">\`, with the parts it came from named in
   \`<meta name="aimeat-book-parts" content="leiska-work-queue">\`. THE PUBLISH DOES THE REST,
   with nothing to call afterwards: it counts each named part as used, and on the first publish
   it stores that layout as the app's arrangement, so the owner's AI rearranges the screen later
   without a republish. The specification's part \`patterns\` has the pattern. Hand-made stays what the genre itself is made of: its masthead, a figure only
   this page has, a game board.
   **One genre is built on the shell: \`genre-workbench\`.** An intake, review or admin tool is
   pages rather than one poster, so that genre IS \`app({ look: 'workbench', nav: 'side', logo })\`
   with the workbench pieces in \`a.main\`; keep its shell, its side column and its look, and swap
   the pages, the sources and the logo (a square mark: a small data:image of at most 8192 characters,
   such as a 64px WebP, which is copied with the app to every node it is installed on, or a storage URL).
   **The fork signs people in and speaks two languages, and a genre does neither.** Mount the
   node's own bar (\`AIMEAT.auth.mountLoginButton('#pill', …)\`); never write a header control or a
   language switch of your own. Declare \`aimeat-locales\` "en fi" and every scope you use, put
   every string in \`AIMEAT.atelier.i18n.use({ en: {…}, fi: {…} })\`, paint from \`i18n.t()\`
   and repaint on \`i18n.onChange\`. The specification's part \`genre\` has the whole pattern.
   **An app with its own members draws them with the kit.** Load \`aimeat-iam.js\` beside
   \`aimeat-auth.js\` and use \`AIMEAT.atelier.members({ target, app, roles })\` for the owner's
   screen, \`joinRequest({ target, app })\` for the visitor's ask and
   \`accessState({ target, app, cap, render })\` around a members-only area; never write a member
   list, a role select or a join form of your own; a paid role is the plan's \`sale\`, never a checkout of yours; a field that adds a person anywhere else is \`personPicker({ target, org, onPick })\` (the organism's members and the owner's address book by name before anything is typed), never a bare account-name input. The same holds for the other libraries: a
   workspace's people are \`workspaceTeam({ target, org, ws })\` and the first-run choice of where the
   app keeps its data is \`workspacePicker({ target, app, onReady })\` (both over
   \`aimeat-organism.js\`), a public form is \`intakeForm({ target, org, ws, formId })\` and the
   owner's list of forms \`intakeAdmin({ target, org, ws })\` (over \`aimeat-intake.js\`), and the
   owner's outside accounts are \`connections({ target, need })\` (over \`aimeat-connect.js\`).
   The same goes for a workflow step waiting for the person (\`workflowInput\`, over
   \`aimeat-workflows.js\`), one question to the person's own AI with its answer, AI label, model and
   cost, and when their AI is off the reason in their words with a button to their AI settings
   (\`aiTask\`, over \`aimeat-ai.js\`; a model choice is the form field type \`model\`), one
   markdown document (\`doc\`, over \`aimeat-markdown.js\`), one decision rule with its review
   (\`decision\`, over \`aimeat-decide.js\`), uploads (\`dropzone({ upload })\`, over
   \`aimeat-storage.js\`), copying text (\`AIMEAT.atelier.copy(text)\`), and prices from
   \`AIMEAT.commerce\` (\`unit: 'micros'\` on priceTable, cart and checkout; an amount with
   \`currency: 'morsels'\` shows as pacing, "pacing 5 morsels", because a morsel is never a price). A follow-up conversation about one document is \`aiChat({ target, appId, context,
   history, onTurn })\`; an AI answer you kept is drawn again with \`aiTask(...).show(result)\`.
   A spatial surface, frames a person arranges on an infinite plane, is the board family:
   \`board({ target, frames, rings, actions, render, onMove, onAction, tow, onDrop })\` draws keyed
   frames with a head and a grip that stay one size at every zoom, rings around a request panel's
   frames (a ring with an \`anchor\` is centred on that frame, \`tow\` names the frames that move with
   a dragged one, and \`onDrop\` is asked once when a frame enters a ring it was not in) and the
   Move/Use switch, over the camera of \`aimeat-viewport\` (the cortex library the page loads from
   \`/v1/cortex/aimeat-viewport/libs/aimeat-viewport.js\`); \`requestPanel\` is the prompt line, the
   plan with its states and gate, the console of a sentence being worked, and an \`extra\` host for
   the app's own question (set({ extra: node })); \`shelf\` is the
   pieces to use on two tabs with a search; and \`verbs({ root, adapters })\` runs a card's
   \`data-ak-do\` controls (submit with no session, read on sight, save, ai, copy, now, count, and
   offer and tool through the app's adapters). The app plans, routes and runs; these draw.
   An app's own manual is \`handbook({ title, chapters, mode: 'side'|'dialog' })\`: a table of
   contents, one chapter at a time, a search, every word as a string or \`{ en, fi, es }\`, and on a
   chapter with a \`target\` a "Show on screen" that marks that place in the app (\`onGo\` lets the app bring
   it on screen first). It also collects every element with \`data-ak-help="<id>"\` with
   \`data-ak-help-title\` and \`data-ak-help-text\`, so help written on the control is a chapter that
   points at it. \`app({ help: book })\` puts its button in the header. A guided tour (on a yes) is the
   page's \`#aimeat-tour\` block, 3–5 steps over the same help ids: its format is in the kit's TOUR text. \`app({ introduction })\` draws the introduction page and a first-visit card, and gathers it, the tour, the guide, \`news\` and feedback behind one Help button. \`app({ nav: 'side', navStyle: 'cards' })\` draws grouped pages as cards, with an \`icon\` name per entry and icons in the phone's bar. Give every app its \`mark\` (what it is about: 'calendar', 'people', 'money' and so on) and its \`motto\` (two to five words under the name): \`app({ title, mark, motto })\` draws the bar in the app's own colour with that mark and a pattern, so write no rules for the bar's ground or the title's colour.
   What kind of material a document is, the node's fingerprint of it, is \`fingerprint({ target,
   view: 'panel'|'row'|'seal'|'barcode', data: { profile, sections }, onSection })\`: coloured
   stripes per section with the marks + ~ ? x, the seal, the trust bar and three quadrants. The app
   fetches the data itself, \`GET /v1/content/facts?kind=memory&key=<key>&with_profile=true\` on its
   own session (storage:read and memory:read), and passes \`facts.profile\` and \`profile_sections\`;
   \`view: 'row'\` is the list row.
   **A form checks what is typed with the kit, never with checks of your own.** Declare the rules
   on the fields of \`form()\` (\`required\`, \`format\` such as \`email\`, \`fi-business-id\`, \`iban\`,
   \`fi-postal-code\`, \`phone\`, \`pattern\`, \`minLength\`, \`min\`, \`max\`, \`sameAs\`, \`messages\`), or
   pass \`schema\`, a JSON Schema in draft-07, for a rule between fields (\`if\`/\`then\`,
   \`dependencies\`, an \`anyOf\` of \`required\`). The form shows a format's example under its field,
   says next to the field what to do in the person's language, and checks a field when it is left.
   \`gate: true\` holds Send until the form is right; \`handle.gate(nextButton, names)\` holds a step's
   Next. Lock the workspace space the form writes to with the same schema, so the node refuses what
   the form refuses (\`aimeat-validate.js\` is the same check without the kit).
   Before you write your own version of one of these because "it does not quite fit", read its
   \`describe(id)\`: they take questions per run and a verdict (\`decision\`), invitations into
   several workspaces (\`workspaceTeam\` \`inviteInto\`), schemas, a private choice and a list
   (\`workspacePicker\`), labels per language, \`create(name)\` and row actions (\`intakeForm\`,
   \`intakeAdmin\`), and \`image/*\` (\`dropzone\`). Inside an app, \`connections\` opens the node's own
   accounts page, because an app is never granted \`connections:write\`, and \`decision\` sends
   Confirm and Override to the owner's AI settings, because the node refuses a review by the app
   that asked for the decision. A Classic page may load the
   kit for these blocks alone; a page without the app frame sets their look with \`data-ak-look\` on
   \`<html>\` or \`<body>\`.
4. **Ask the kit before you call it, and before you fork.** WITH NO BROWSER, the kit answers over MCP: \`aimeat_handbook_get { tier: "build-app-atelier/kit" }\` lists every function of \`AIMEAT.atelier\`, and \`.../kit-<name>\` (\`kit-form\`, \`kit-list\`, \`kit-mosaic\`, \`kit-app\`) answers one whole, with every option it takes and what it returns. The libraries beside the kit answer the same way: \`.../lib-auth\` (the login button's options, the session and its \`displayName\`), \`.../lib-data\`, \`.../lib-i18n\` and \`.../lib-fmt\`. Read those; never download a library and search its source for a function.
   In a browser, \`AIMEAT.atelier.describe("<component>")\` returns
   \`{ parts, slots, variants, tokens, use, fork }\` for the components that have the model,
   \`describe()\` lists them and \`find("<use>")\` names the ones for a job; the answer is generated from each component's source and held to
   it by \`pnpm check:atelier-parts\`. The order, stopping at the first that works: a token
   (\`--ak-list-aside-size\` on your own element); a variant (\`variant: "dense"\`); a slot
   (\`extra\`, \`aside\`, \`before\`, \`after\` — the four the kit renders empty); a part selector
   inside your own scope (\`.myapp [data-ak-part="aside"] { … }\`); \`parts.row\`, which replaces
   the whole row and keeps it keyed, entered and picked; and a fork, with \`describe(id).fork\`
   read first so you know what that one costs. Two rules survive all six: the \`.ak-*\` selectors
   stay the kit's, and the motion stays the kit's.
5. **When the numbers depend on each other, write the record instead of the arithmetic.** A
   calculation sheet, a survey, a dosing record, a reading log, a spec that recomputes — anything
   where moving one number should move the rest — is a LIVING DOCUMENT: fork
   \`GET /v1/app-templates/genre-living\` and write one JSON record on \`aimeat-living\`
   (\`{ v: 1, register, look, layout, model }\`, where \`layout\` is an ordinary mosaic arrangement
   and \`model.nodes\` is one dependency graph of values, formulas with units, controls, bindings,
   sentences and a statechart). \`AIMEAT.living.mount(host, record)\` is the only line of code on
   the page, so the person changes what the sheet works out by asking their own AI to edit the
   record. \`AIMEAT.living.describe()\` is the vocabulary — it names every node type and
   \`describe("formula")\` gives its inputs, options and a worked example, read out of the
   library's own source — and \`AIMEAT.living.validate(record)\` reads a document without running
   it and answers with every refusal in words: call it before you save. The spec's living section
   contains the whole shape and a sheet you can copy.
6. **Imagery** — generate at most ONE hero and ONE empty-state image without asking
   (\`aimeat_image_generate\` → storage URL; the spec contains the style-word tables). Check the
   \`atelier.img.*\` cache first; never inline a data: URI. Zero images still looks finished.
7. **Verify** — ${ATELIER_SIZE_MATRIX}, both themes and both languages, and the phone and the
   desktop each as the layout the specification's part \`screens\` asks for (the desktop is never
   the phone column stretched), no horizontal scroll, every state reachable, no console errors, a keyboard walk (checklist step 7) whose findings become the accessibility statement of an app listed for everyone or selling (\`aimeat_app_manage\` action \`legal\`, format \`statement\`). A
   broken header in your own screenshot stops you until it is fixed, whatever else passed. Read the console with the browser's own warnings as well, for
   several seconds while the app works, and run an app that computes every frame once with the
   JavaScript compiler off (\`--js-flags=--jitless\`): the specification's "Finishing" says how
   and what passes. The checklist to go through is the platform section \`verify\`
   (\`aimeat_handbook_get { tier: "build-app-atelier/verify" }\`). Check the PUBLISHED app, signed in as the owner, in a browser among your own tools
   (search them for \`playwright\`, \`browser\` and \`chrome\`; a Playwright MCP
   server driving the machine's own Chrome is the usual one). The node opens no app in a browser of its own.
   NEVER install a browser to see the app, and never replace the sign-in or data libraries with stand-ins to get past a sign-in: that page is not the app the owner gets. If there is no browser among your tools, say in one line what was not checked and ask the owner to open the app and tell you what they see.
   A MISSING BROWSER NEVER HOLDS A PUBLISH BACK: the published page
   is what gets verified, by you if you have a browser and by the owner if you do not. Publish,
   give the address, and say in one line what you could not check yourself (a microphone, a
   camera, a screen you cannot see). An app that stays unpublished waiting for a browser is an app
   the owner asked for and did not get.
8. **Accept it beside the genre it forked.** (A \`proto\` or \`plain\` page forked no genre: the
   seven measured checks below are its acceptance.) ONE SIZE MATRIX holds for every check here and
   in step 7, the specification's "Finishing" included:
   ${ATELIER_SIZE_MATRIX}, in both themes. An Atelier app is finished when its screenshots at ${ATELIER_SCREENSHOT_SIZES}, in both themes,
   hold up NEXT TO the genre page it came from (open the genre at
   \`GET /v1/app-templates/genre-<id>\`, or the Design Book's genre list at
   \`GET /v1/designbook?kind=genre\`). Put the two pictures side by side and ask one question
   while looking: **would this pass beside the genre?** Element counts and a green matrix passed
   on pages the owner then rejected, so the picture is the evidence. Alongside it, seven measured
   checks, at every size of the matrix: page width equal to the viewport; no element past the viewport edge,
   including inside a box with \`overflow-x: clip\` or \`hidden\`; no visible text under 11 px; no
   control under 40 px at 390; contrast 4.5 for body text and 3.0 for large; no animation whose
   duration is over 1 ms under reduced motion (a collapsed one stays in
   \`document.getAnimations()\` for a frame, so count the duration rather than the objects); zero
   console errors. A LIVING DOCUMENT is accepted the same way, beside \`genre-living\`, and it
   has one more measured check: move the control the sheet is built around and watch the
   figure, the printed maths, the sentence and the state all follow it in the same paint.
   AN APP THAT SHOWS WORK HAPPENING ON THE NODE (a task one of the owner's agents runs, a record
   another device writes) has one more as well: start that work and watch the screen follow
   each stage within a few seconds. The specification's EVENTS FIRST, A TIMER LAST, in the mosaic
   section, says how; a state that waits for a timer to come round has not met it.
9. **Publish** — \`aimeat_app_publish\` with \`spec_token\`; report the live URL in the owner's
   words. Read \`next_steps\` in the answer: it is the node's list of what this app still owes.
   Read the WHOLE answer and keep it whole. Four of its lines are owed, by level ${OWED_BY_LEVEL}, and THE NEXT PUBLISH IS REFUSED until they exist (\`APP_OWES_ITEMS\` names each; an update also needs a \`roadmap\` line, a draft's notice counts, and a new app that keeps data its data model or the reason it has none, \`data_model\`): the **agent face** (\`agent_face_present\`: \`aimeat_app_manage { action: "face_set", filename, markdown }\`), the **bound
   skill** (\`bound_skills_count\` above zero; written for the person who operates the app through
   their AI, and \`ai_path\` says what it holds and when an app tool is owed), the **data map** (\`data_map_present\`: the publish wrote it when the page has a data model, so check it says the truth; without one, write it
   with \`aimeat_datamap_set\` \`{ app: "{owner}/{filename}", data_map }\`, what the app is for and,
   for each family of keys or files, where it is stored, who owns and reads it and one sentence on why
   there) and the **design spec** (\`design_spec_present\`: \`aimeat_app_manage\`
   \`{ action: "spec_set" }\`). Write the two documents after the first publish and again after
   any publish that changed the screens, the decisions or where data is stored. The terms and privacy
   pages belong to an app that is OFFERED TO OTHER PEOPLE, by how far: none for an app only its owner or one organism opens, and never one nobody asked for. \`legal_pages\` appears only when the app's reach calls for a page, with the reason; the words are the owner's, so propose them and write the page on their yes.
10. **Write down why, and put nothing into the Design Book because the build is finished.** As
   you choose, the page holds your reasons, one true sentence each, in
   \`<script type="application/json" id="aimeat-build-notes">\`: \`took\` (a Book part in this
   page, and what made it fit), \`passed\` (a part you looked at and left, and what made it NOT
   fit: the only place a part's weakness is ever written down), \`made\` (what you built by hand,
   and why the Book had nothing for it). "The name matched and I did not look further" is a true
   reason; a good-sounding one that is not why you chose teaches the Book the wrong thing. \`took\` also names the kit components (\`listDetail\`) and libraries the page uses; only the Book's own parts are counted. The
   publish keeps them with the version. A count says an AI favoured a part, never that it is
   good, and an app is often rebuilt twice before its owner likes it, so a thrown-away version
   must teach the Book nothing. Tell the owner in one line, when you deliver the app, that
   when they are happy with it they can say so. WHEN THE OWNER SAYS AN APP TURNED OUT WELL, in
   whatever words and in whichever conversation, record it: \`aimeat_designbook_keep { filename }\`.
   That is the moment what the app took and made starts to count, and its answer tells you to
   offer what was made, THEN AND THERE: each hand-made piece as a \`component\`
   (\`aimeat_designbook_propose\`: markup and a stylesheet under one class prefix, every colour a
   \`var(--ak-…)\` token, NO script, and YOUR honest judgement of it, \`reach: "general"\` when
   another kind of app would use it or \`"special"\` when it is this app's own, with why), and an
   arrangement you composed as a \`fill\`. A general component from an app its owner was
   satisfied with is published by itself, with no person in between; a special one stays listed
   and yours. So make hand-made pieces in that shape from the start: one prefix, tokens for
   colours, behaviour in your script, every element closed inside the markup, and a nested rule
   starting with \`&\`. When the bench this node runs stops passing a component you proposed, you
   are told once, with the reason: fix it as the reason says and propose it again under the
   same id. And before you make one, look at the COMPONENTS group of
   the Book's list: \`aimeat_designbook_adopt\` on a component answers its two texts to build in.
   \`aimeat_designbook_propose\` with what it is for, when to choose it and its body, NOW, while you
   know how it works; the publish answer's \`design_book\` line names the styles this app made for
   itself. Improve a part that is already there as a new version of it, never as a copy beside it. AND OFFER A HARVEST READING when the owner says the app turned out well, in their own words: other apps could use pieces of this one; you read the app and lift those pieces out as copies, with tests; nothing in their app changes. It starts on their yes, and skill \`aimeat-cultivar\` (\`aimeat_skill_get\`) is how it is done. \`aimeat_cultivar_copies { app }\` answers the app's sign: an app only days old is worth reading after some weeks of use, so say that and leave the choice to them.

${APP_BUILDER_COMMON}## Never, on this track

- daisyUI/Tailwind classes outside a \`section\` body.
- A field for an API key. A key for an outside service is NAMED, in an extension's header or in
  a living document's trigger or source \`headers\`, as \`{{secret:NAME}}\`; the node fills it
  from the signed-in person's stored secrets when the request is sent and a missing name fails by name. The page
  tells the person the name and the host to store it for ("store NAME for host api.example.com",
  in the Secrets section of their Access page, or through their own AI with
  \`aimeat_secret_set { name, value, host }\`), and the living document's gear dialogs pick from
  the stored names.
- Hand-written ARIA, focus management or animation code — the components include them, and a
  hand-rolled control is an accessibility regression, not a shortcut.
- A copied component. When one is nearly what you need, customise it in the four ways above
  (a token, a variant, a slot, a part selector) and it keeps the keyed reconcile, the designed
  empty state, the accessibility wiring and every later fix. A fork gives all four away, and the
  dialog family is never forked at all — the focus trap, Escape and focus return are the
  browser's through native \`<dialog>\`, so your own markup goes in its \`body(host)\`.
- **Any motion of your own, anywhere.** It is already there: a block and a row arrive with a fade
  and a rise, a \`set()\` makes the rows that arrived rise in, the rows that left fade out where
  they stood and the rows that moved glide there, a changed figure counts to it, a tab or a
  bottom-bar pick crosses into the next view while the tab's marker travels, and a dialog, drawer
  or toast enters and leaves. You call none of it. The pace, the distance and the spring are the
  look's, so a still register stays still from the same code; to change how springs feel, adopt
  one of the Design Book's motion parts (\`motion-spring-snappy\`, \`-soft\`, \`-heavy\`). \`app({ motion: false })\` is the only switch, and one block stands still
  with \`motion: false\` in its props.
- **Arithmetic written into the page** when the person's numbers depend on each other. A number
  worked out by code you wrote is a number they cannot change without you, so the calculation goes
  in a \`formula\` node of a living record and the page mounts it with one line. That also keeps
  the units honest: the library carries them through multiplication and checks them on addition,
  and a sum of two things that are not the same kind of thing is refused in words.
- A theme, palette or language control — the login pill owns all three.
- Colours in JavaScript or CSS — the \`--ak-*\` tokens are the entire look, and every preset ×
  palette × mode combination is verified arithmetically on this node.
- A background animation of your own — the ambient layer is the kit's, chosen by preset, and it
  pauses on a hidden tab, stills under Less motion and yields to the viewer's weather switch
  without a line from you.
- A filter of your own — the effects are the kit's nine (scanlines, vignette, duotone, recolour,
  distort, glitch, vhs, ripple, kaleidoscope), declared with bounds, refused where they would
  bend or recolour words, proven by the contrast matrix where they sit under them, and never
  applied to content: a loop belongs behind the words, on the ambient layer.
- The retired Classic build spec or its T1/T2/T3 shells. An app built on Classic is moved with the
  specification's section \`from-classic\`.

When something will not complete or a decision needs a human, say so to the owner in their
words, or send it to \`support@operators\` with what you were doing and what happened instead.
`,
};
