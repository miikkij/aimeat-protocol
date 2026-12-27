/**
 * @file src/data/library-packs/guide-sections.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Where each long library guide divides into parts. A guide's text (aiDoc) is not
 *   changed: an entry names the exact characters a part starts at, and ./guide.ts cuts the text
 *   there. The text before the first start is the core, which every user of the library reads.
 *   A start must occur exactly once in its guide and the starts follow the guide's order;
 *   test/unit/library-guide.test.ts fails otherwise, so an edit to a guide that moves a start is
 *   seen at once. A guide under about 7 000 characters has no entry and is served whole.
 * @structure GUIDE_SECTIONS: pack id → [{ at, title, what }]
 * @usage import { GUIDE_SECTIONS } from './guide-sections.js';
 * @version-history
 *   2026-12-26 — aimeat-commerce: the checkout part starts at openCheckout with its idempotencyKey (security review portion U4).
 *   2026-12-26 — aimeat-atelier: a part for importer, composer and lineItems.
 *   2026-12-24 — aimeat-agents: its guide passed 7 000 characters with an app's answer to an agent's question, so it has four parts.
 *   2026-12-24 — aimeat-data: its guide passed 7 000 characters with model(), so it has two parts and a
 *     core; aimeat-atelier has a part for the records of the data model.
 *   2026-12-22 — aimeat-datapackage: its guide passed 7 000 characters with links(), so it has four parts.
 *   2026-12-23 — aimeat-exchange: the contracts part starts at accept(offering, …), as its guide now reads.
 *   2026-12-21 — aimeat-ai: the picture part starts at the prompt limit per model, and its title says so.
 *   v1.0.0 — 2026-12-19 — Initial: the fifteen guides of 7 800 to 32 000 characters.
 */

export interface GuideSection {
  /** The exact characters the part starts at, found once in the guide. */
  at: string;
  /** Two to five words; its slug is the part's address word. */
  title: string;
  /** One sentence that tells an AI whether it needs this part. */
  what: string;
}

export const GUIDE_SECTIONS: Record<string, GuideSection[]> = {
  'aimeat-auth': [
    { at: 'pendingConsent() → { app, appName, added', title: 'Session state and events', what: 'Pending consent, offline identity, grant changes, embedded frames, palette, properties and events.' },
    { at: 'Show the app from mountLoginButton(sel, { onSession', title: 'How an app signs in', what: 'Read first in an app: the one handler a page needs, your own sign-in button, session.fetch.' },
    { at: 'On an app origin session.roles is', title: 'App origin and its limits', what: 'What an app\'s own grant can and cannot reach, and how to learn whether the person is an operator.' },
    { at: 'Dates, times and numbers that the AIMEAT libraries', title: 'Regional formats and AI pill', what: 'The person\'s date and number format, and the AI status the signed-in pill shows.' },
    { at: 'Markup built as a string escapes every value with', title: 'Escaping markup and language', what: 'Escape values in markup built as a string, and how the page language is chosen.' },
  ],
  'aimeat-intake': [
    { at: 'THE VISITOR (no session): const form = await', title: 'Reading and drawing a form', what: 'Read a public form, draw its fields in the form\'s order and add the hidden honeypot input.' },
    { at: 'SUBMIT: await AIMEAT.intake.submit(org, ws, formId', title: 'Submitting and refusals', what: 'Send a visitor\'s values, read the answer and handle each refusal code.' },
    { at: 'THE OWNER (signed in, the workspace creator', title: 'Defining a form', what: 'The owner creates, updates, lists and deletes forms, with defaults, schema rules and a daily limit.' },
    { at: 'A CONVERSATION (a visitor writes, the owner', title: 'Conversation forms', what: 'A form where a visitor writes and reads answers: its setup, the visitor calls and their refusals.' },
    { at: 'THE OWNER\'S SIDE writes ONE ordinary record', title: 'Answering a conversation', what: 'How the owner\'s app or agent writes replies, takes a conversation over or closes it.' },
  ],
  'aimeat-agents': [
    { at: 'pendingPrompts(name, { taskId? }) →', title: 'Questions the agent asks', what: 'Show what an agent asks about a task and send the person\'s answer, with each refusal.' },
    { at: 'run(name, task, { onProgress?(task, events)', title: 'Run, cancel and refresh', what: 'Commission and wait in one call, cancel a task or a whole run, and drop the caches.' },
    { at: 'TAG WHAT YOU COMMISSION: createTask(agent', title: 'Finding results again', what: 'Tag the tasks an app gives, show a schedule, and read a deliverable that names no key.' },
    { at: 'AIMEAT.spend (attached by this bundle, shared', title: 'Confirming a cost', what: 'Ask the person before a paid call, and keep one press from sending it twice.' },
  ],
  'aimeat-data': [
    { at: 'THE DATA MODEL (1.11.0)', title: 'The data model', what: 'Declare the kinds of record the app keeps, and read, check, save and follow each as a live collection.' },
    { at: 'APP CONFIG: an app that needs values', title: 'App config and app workspace', what: 'Values the app\'s owner sets, and the organism workspace an install made for the app.' },
  ],
  'aimeat-datapackage': [
    { at: 'THE SHAPE OF A PUBLISH:', title: 'Publishing step by step', what: 'A whole publish in code, and the four answers that surprise: required changes, the quality gate, unchanged, inference.' },
    { at: 'READING ONE BACK: open(', title: 'Reading a package', what: 'Open the newest or a pinned version, preview rows, and keep zero-padded identifiers as text in pandas.' },
    { at: 'THE ADDRESS IS THE PRODUCT, NOT THIS LIBRARY.', title: 'Addresses and downloads', what: 'Which permanent address to give a person or a program, and what exportAs() returns.' },
    { at: 'FOR EXCEL AND POWER BI, give the OData feed', title: 'Excel and Power BI', what: 'The OData feed addresses a spreadsheet program connects to and refreshes from.' },
  ],
  'aimeat-connect': [
    { at: 'PROVIDERS: await AIMEAT.connect.providers() answers', title: 'Providers and capabilities', what: 'Which outside services the node offers, what each can do, and registering the person\'s own app.' },
    { at: 'ACCOUNTS: await AIMEAT.connect.list() answers', title: 'Connecting accounts', what: 'List the person\'s accounts, connect one from a click, reconnect and disconnect.' },
    { at: 'PUBLISH: await AIMEAT.connect.publish({ connectionId', title: 'Publishing to an account', what: 'Post a caption or a stored file to an account and read the status of the attempt.' },
    { at: 'HISTORY: AIMEAT.connect.history({ limit }) is what', title: 'History, metrics and replies', what: 'What was published, its measured numbers and the replies to it, and what each read costs.' },
    { at: 'AIMEAT.connect.on(fn) tells of a change to the set', title: 'Accounts panel and refusals', what: 'The ready-made accounts panel, the change listener, and which refusals a retry cannot fix.' },
    { at: 'MAIL: this library neither reads nor sends mail.', title: 'Mail, files, calendar, scopes', what: 'The REST routes for mail, SharePoint and OneDrive files and the calendar, and the scope per call.' },
  ],
  'aimeat-organism': [
    { at: 'THE CALLS, WITH THEIR ARGUMENTS AND ANSWERS (every refusal', title: 'Listing, creating and reading', what: 'List and create organisms and workspaces, and read a workspace with its spaces and items.' },
    { at: 'writeDraft(orgId, wsId, namespace, id, value, { embedId', title: 'Writing and publishing records', what: 'Write a draft, publish one or many records, delete, reopen, save the README and search.' },
    { at: 'Who may open a workspace (its creator or an organism', title: 'Workspace access', what: 'Read and change who may open a workspace: members, requests, grants and email invitations.' },
    { at: 'First run, so the app asks once: organisms()', title: 'First run and joining', what: 'Find or create the app\'s workspace, remember the choice, and join or leave an organism.' },
    { at: 'nameExtensions(orgId, wsId, space, [\'installer/name\'])', title: 'Extensions on a space', what: 'Name the extensions whose actions may write to one space, which closes it to agents.' },
    { at: 'AIMEAT.organism.util holds the helpers the library', title: 'Helper functions', what: 'Helpers for titles, body fields, timestamps, memory keys and stripping metadata fields.' },
  ],
  'aimeat-labels': [
    { at: 'Labels come from the policy (AIMEAT.labels.policy(', title: 'Reading and setting labels', what: 'What a label holds, the AI default, get, set and review, and what an app may do in the person\'s name.' },
    { at: 'EXCEPTIONS: AIMEAT.labels.except({ key, action:', title: 'Exceptions to a label', what: 'Make, list and withdraw a person\'s exception that lets one item leave or go out through an AI.' },
    { at: 'When the app relays an instruction the person gave', title: 'Relayed words and AI credentials', what: 'Passing a person\'s own words in humanSaid, and what waits for them when an AI credential acts.' },
    { at: 'WARNINGS: an item with a warning classification', title: 'Warnings and hidden content', what: 'Show a warning on an item, and handle content an AI may not read (the CLASSIFIED refusal).' },
    { at: 'AIMEAT.labels.scan({ keys } | { prefix }) asks', title: 'Scan, list and audit', what: 'Ask the classifier to judge keys, page classified items and waiting suggestions, read the log.' },
    { at: 'A CLASSIFICATION CAN LIMIT HOW WIDELY ITS CONTENT', title: 'Audience limits and error codes', what: 'The refusal when content would reach more people than its label allows, and every error code.' },
  ],
  'aimeat-ai': [
    { at: 'job.start({ result_key (required), prompt or prompt_key', title: 'Background jobs', what: 'Start, read, list, cancel and wait for AI work that takes minutes.' },
    { at: 'A missing required option throws a plain Error', title: 'Errors and capability check', what: 'How a refused call reports itself, and how to check a capability and show the person its fix before a call.' },
    { at: 'ASK FOR THE CAPABILITY, NOT A MODEL:', title: 'Calls by capability', what: 'The short form of each call, what a picture and speech answer hold, and naming models in the app\'s meta.' },
    { at: 'TELL THE PRICE BEFORE AN EXPENSIVE CALL:', title: 'Price confirmation and routing', what: 'Confirm a paid call, read which provider answered, pin a call to one provider, and the error codes.' },
    { at: 'complete() details: images: [dataUrlOrHttpsUrl]', title: 'Text calls in detail', what: 'Pictures and files in a prompt, cut-off answers, max_tokens, the JSON retry and temperature.' },
    { at: 'image() details: THE PROMPT LIMIT IS THE MODEL', title: 'Picture prompts, references and masks', what: 'Fit a prompt to the model\'s limit, keep a character or style the same, and redraw part of a picture.' },
    { at: 'EMBEDDINGS rarely, and only when the person decided', title: 'Using embeddings', what: 'When embeddings are the right choice, and how to store the vectors.' },
    { at: 'AI ROLES: a capability says what a model does', title: 'AI roles', what: 'Declare a named role per job in the app\'s meta, pass it on calls, and handle a role the owner has not bound.' },
    { at: 'GENERATION RULES: the owner and the node may switch on', title: 'Generation rules', what: 'Rules the owner sets for AI pictures and videos, and the directive to add to a prompt sent outside the node.' },
    { at: 'AI FUNCTIONS: AIMEAT.ai.fn(id, input, { version })', title: 'AI functions', what: 'Run a named, versioned AI function with fn(), the scopes and meta it needs, and its quota error.' },
    { at: 'models({ capability, type, status, allowed }) reads', title: 'Model catalogue and AI labels', what: 'Read the model catalogue with models(), and attach or draw the AI label with declare() and disclose().' },
  ],
  'aimeat-decide': [
    { at: 'run.start(questions, { items: [{ subject, state }]', title: 'Batch runs and error codes', what: 'Signatures of the run calls for many records, and the code every refused call carries.' },
    { at: 'Typed decisions, not text: AIMEAT.decide.ask(state', title: 'Asking and reading answers', what: 'Build questions, read each answer type, and the rules for one call, English and field names.' },
    { at: 'WHAT THE APP SENDS IS THE APP\'S RESPONSIBILITY:', title: 'Privacy and the data map', what: 'What the node removes before sending, what the app must leave out, and the required data map row.' },
    { at: 'gate(state, questions, thresholds) returns passed', title: 'Gates and decision rules', what: 'Thresholds in code or in a rule the owner owns, plus decision history, review and many records.' },
    { at: 'PROVIDERS: TypeSafe Jev is the default decision', title: 'Providers and living documents', what: 'Choose a hosted or local decision provider and its limits; the decide node of a living document.' },
  ],
  'aimeat-iam': [
    { at: 'membership (node roster only; before init({ app })', title: 'Membership call signatures', what: 'Arguments and answers of the membership calls: joinUrl, status, buy, finish and cancel.' },
    { at: 'SCOPES: init({ ext }) puts the gate in an extension', title: 'Scopes, roles and panels', what: 'Read first: the scope a gate needs, how roles map to capabilities, the owner and applicant panels.' },
    { at: 'SELLING A MEMBERSHIP: the owner prices a role', title: 'Selling a membership', what: 'Price a role, sell it through Stripe with or without an account, renew, cancel and refund.' },
    { at: 'On the node roster the owner, and members whose role', title: 'Invitations, audit and plan', what: 'Invite by email, read who decided what, suggest people, and set what each role gets.' },
    { at: 'All of this is a HINT: the node does not refuse', title: 'Enforcing roles on the server', what: 'Refuse a change on the server with a generated gate extension that reads the caller\'s role.' },
    { at: 'EVERY MEMBER, ONE LIBRARY: when the app lets people', title: 'Members without an account', what: 'People who register without an account: their standing, the gate, and the owner\'s controls.' },
  ],
  'aimeat-workflows': [
    { at: 'list({includeHealth}), get/save/remove(id): save', title: 'Running and step states', what: 'Save validation, the graph for a canvas, run modes, the sandbox and what each step state means.' },
    { at: 'BRANCHING: a step field `when` (a signal, the same', title: 'Branching and human input', what: 'Steps that run on a condition, and a step that waits for a person\'s answer.' },
    { at: 'WORKSPACE WORKFLOWS: a workflow may belong to', title: 'Workspace workflows', what: 'Workflows that belong to an organism\'s workspace, which this library does not reach.' },
    { at: 'watchRun(id, runId, cb) re-fetches on the aimeat-live', title: 'Scopes per step', what: 'The scope each kind of step costs on an app grant, and how watchRun follows a run.' },
    { at: 'COST: maxCostUsd on the definition caps what one run', title: 'Cost cap', what: 'How a dollar cap on a run holds AI steps back and ends the run with status stopped.' },
    { at: 'TRIGGERS: a save records its principal as def.savedBy', title: 'Triggers and refused runs', what: 'Whose permissions a run answers to, and why a run is refused or stops before a step.' },
  ],
  'aimeat-commerce': [
    { at: 'CHECKOUT: openCheckout(items, { note?, currency?, idempotencyKey? })', title: 'Checkout sessions', what: 'Open, change, complete and list checkout sessions, buy an offer, and buy and run a priced app tool.' },
    { at: 'CARD: payByCard(id, { returnUrl? (default this page)', title: 'Card and subscription calls', what: 'Arguments and answers of the card page, subscription and pacing pack calls.' },
    { at: 'PRODUCTS (no sign-in; app defaults to this page\'s app', title: 'Product calls', what: 'Arguments and answers of every call that sells one product to a buyer with no account.' },
    { at: 'A PERSON PAYS BY CARD with payByCard(sessionId', title: 'Card payment in practice', what: 'The card page flow and return, the adult check a card payment records, and subscription renewal.' },
    { at: 'Buy and sell agent offers through checkout sessions:', title: 'Money price and pacing', what: 'The two values of an item and how to show each, a 402 error, and buying the pacing pack.' },
    { at: 'READING AN AMOUNT a person typed, a grid cell', title: 'Reading typed amounts', what: 'Parse an amount a person typed or an AI wrote, and ask again when the decimal mark is ambiguous.' },
    { at: 'SCOPE: an app that opens, pays or completes a checkout', title: 'Scopes per call', what: 'Which scope each call needs, and how an app sells its own subscription with no spend scope.' },
    { at: 'SELL ONE THING ONCE, TO A BUYER WITH NO ACCOUNT', title: 'Selling a product once', what: 'The three-call recipe for a one-time product: finish, check, buy; packs, gift links and server gating.' },
  ],
  'aimeat-exchange': [
    { at: 'SELL: publish(spec) → the offering, where spec is', title: 'Listing calls', what: 'Arguments and refusals of publish, update, delist, stats, consumers, reconcile and the guest grants.' },
    { at: 'BUY: accept(offering, { capUnits?, appId?, planId?', title: 'Contracts and proposals', what: 'Accept an offering, list, pause or revoke contracts, read your spend, and renegotiate terms.' },
    { at: 'AGENT WORK: startWork({ offeringId, input?, note? })', title: 'Agent work and earnings', what: 'Start and deliver a piece of agent work, and read the money your listings earned.' },
    { at: 'SHARE REVENUE (the second rake: the pool comes out', title: 'Revenue sharing', what: 'Declare a split of your cut, read what you owe, verify a beneficiary, and release or pay out a share.' },
    { at: 'DEMAND: needs({ open?, mine?, limit?, offset? }) → { needs (each with', title: 'Needs, bids and helpers', what: 'Post a need, bid on one and accept a bid; the signatures of the formatting and ODPS helpers.' },
    { at: 'BROWSE (public, works signed out): list({ ext, action', title: 'Listing rules', what: 'The schema and usage terms a listing needs, where its price is read from, and how delist and update behave.' },
    { at: 'BUY: accept(offeringId, { capUnits, appId, planId }) mints', title: 'Budget, spend and earnings notes', what: 'Notes on the budget you set at accept, the derived spend figure, and what earnings() does not do.' },
    { at: 'HELPERS: fmtUnit(amount, unit, currency) delegates money', title: 'Formatting units', what: 'How fmtUnit shows money and pacing, when it throws, and what odpsCompleteness counts.' },
  ],
  'aimeat-assets': [
    { at: 'A REFUSED CALL THROWS an Error whose message', title: 'Refused calls', what: 'What makes a call throw, and which app space refusals send the write to the old places.' },
    { at: 'WHERE THEY GO: in the app\'s own space when the page', title: 'Where assets are stored', what: 'The app space or the old public places, moving an older app, and declaring the parts public.' },
    { at: 'Declare: const m = AIMEAT.assets.manifest({ app:', title: 'Declaring and loading', what: 'Read first: a worked manifest, loading it in the page, and the order of sources a player reads.' },
    { at: 'Game data: dialogue, levels, a campaign or item', title: 'Game data and Phaser', what: 'Keep levels and dialogue as data files, read them, and preload the library in Phaser.' },
    { at: 'Upload: const put = await AIMEAT.assets.upload(file', title: 'Uploads, atlases, sound, preview', what: 'Upload a file and add it, pack an atlas, record a sound, preview the library, and the load order.' },
  ],
  'aimeat-phaser': [
    { at: 'Saves: const store = AIMEAT.phaser.saves(', title: 'Saves and leaderboard', what: 'One save record per player, guest saves, level bests, settings and a public score board.' },
    { at: 'Controls: const c = AIMEAT.phaser.controls(', title: 'Controls, menus and levels', what: 'Keyboard and touch controls, title and pause menus, a platformer level, the HUD, the settings panel and physics.' },
    { at: 'Effects: const fx = AIMEAT.phaser.fx(this);', title: 'Effects, backdrop and weather', what: 'Particle effects, generated parallax backdrops, and a day and night clock with weather.' },
    { at: 'Sprites with no art: AIMEAT.phaser.spriteSheet(', title: 'Sprites and the actor', what: 'Generated sprite sheets and animations, and the player sprite with its state machine.' },
    { at: 'Enemies that think: AIMEAT.phaser.brain(', title: 'Enemies and the boss', what: 'Enemy behaviour rules, sight and pathfinding, and a boss with attack patterns and phases.' },
    { at: 'The overworld: AIMEAT.phaser.worldMap(', title: 'World map and tile world', what: 'A level-select map with paths and locks, and a large top-down tile world with a minimap.' },
    { at: 'Talk: const talk = AIMEAT.phaser.dialogue(', title: 'Dialogue, status and trophies', what: 'Speech and choices, cutscenes, health bars, inventory and quests, and achievements.' },
    { at: 'Music with no files: const tune =', title: 'Music and sound rules', what: 'Generated chiptune music, the sounds every game has, and which recorded audio may be published.' },
    { at: 'Tuning panels (DOM): AIMEAT.phaser.fxDesigner(', title: 'Tuning panels and content files', what: 'Live tuning panels for effects and backdrops, and shipping art, sounds and game data as uploaded files.' },
    { at: 'Multiplayer: const link = AIMEAT.phaser.net(', title: 'Multiplayer, juice and phones', what: 'Rooms for several players, shake and hit effects, and phone orientation, wake lock, install and vibration.' },
    { at: 'Level editor (DOM): const ed =', title: 'Level editor and other calls', what: 'The level editor, ensurePhaser, fromLibrary, parseMap, and the checklist to pass before publishing.' },
  ],
  'aimeat-atelier': [
    { at: 'RECORDS OF THE DATA MODEL (0.78.0', title: 'Records of the data model', what: 'Rows, cards, a timeline or a table of the app\'s own records, the record view and the form, bound to the data model.' },
    { at: 'FILES, MESSAGES AND THE ROWS OF ONE RECORD (0.83.0)', title: 'Files, messages, line items', what: 'Import records from a file, write a message with merge fields, and edit the rows inside one record.' },
    { at: 'FIELDS WITH PARTS (0.84.0)', title: 'Fields with parts', what: 'Forms for several choices, several languages, months, time zones and lines inside a record.' },
    { at: 'THE FULL CHART (0.84.0)', title: 'A chart for budgets and forecasts', what: 'Costs and income side by side, a balance line with its range, numbered events, a legend that hides a series and the figures as a table.' },
    { at: 'MANY ROWS AS IN A SPREADSHEET (0.84.0)', title: 'An editable grid', what: 'Edit many rows as in a spreadsheet, with paste from Excel, sums and Undo, stored as the person types.' },
    { at: 'EVENTS WITH HOURS AND REPEATS (0.84.0)', title: 'Events on a week and a month', what: 'Draw repeating events in a time zone, several kinds together, drag them, and show a list on a phone.' },
    { at: 'MOTION IS THE KIT\'S, AND IT IS ALREADY ON', title: 'Motion and ambient layer', what: 'What the kit animates by itself, how to switch motion off, and the moving background behind the frame.' },
    { at: 'I18N: the kit ships EN + FI + ES', title: 'App strings and helpers', what: 'Add the app\'s own words in several languages, and the small DOM and button helpers.' },
    { at: 'THEMING: never write a colour in JavaScript', title: 'Theming and effects', what: 'Choose a look, set colours and type with the --ak-* variables, name fonts, and apply picture filters.' },
    { at: 'NEARLY RIGHT IS RIGHT ENOUGH (0.51.0)', title: 'Customising a component', what: 'Change a component with named parts, slots, variants and tokens before you copy it; describe() lists them.' },
    { at: 'CONTROLS THAT RESPOND TO TOUCH AND POINTER (0.55.0)', title: 'Touch and pointer controls', what: 'Toggle, segmented, slider, menu, popover, tooltip, island, state button and palette, and their springs.' },
    { at: 'THE APP\'S OWN MEMBERS (load aimeat-auth.js', title: 'Members and library screens', what: 'Ready screens for app members, workspace people, picking a person or workspace, intake forms and accounts.' },
    { at: 'MORE LIBRARY BLOCKS (0.62.0), each also a mosaic block', title: 'AI, workflow and document blocks', what: 'Blocks for waiting workflow steps, one AI task, a markdown document and a decision; file upload and amounts.' },
    { at: 'MORE IN 0.63.0: aiTask also draws a result', title: 'Additions to library blocks', what: 'Later options of aiTask, aiChat, doc, decision, workspaceTeam, workspacePicker, intake, connections and dropzone.' },
    { at: 'FORM VALIDATION (0.66.0): form() checks', title: 'Form validation', what: 'Field rules, formats, a JSON Schema, messages, and holding the submit button until a form is right.' },
    { at: 'ORNAMENTS (0.67.0): ornament(el, id, opts)', title: 'Ornaments and fingerprint', what: 'Animated SVG ornaments and ornament sets round an element, and the fingerprint drawing of a content profile.' },
    { at: 'THE MOMENTS (0.73.0, all additions', title: 'Stops, proposals and handoffs', what: 'Designed states for a missing sign-in, permission or setting, a proposal to approve, and a sentence for an AI.' },
    { at: 'TWO FRAMES for app(): frame:', title: 'Page frames and finding parts', what: 'The stage frame for one working surface, the reading frame, and find(use) to pick a component by its use.' },
    { at: 'THE BAR (0.85.0)', title: 'The bar with the app\'s colour, mark and pattern', what: 'What every app\'s bar shows, and the mark, motto and pattern an app chooses for it.' },
    { at: 'EXPLAINING THE APP (0.85.0)', title: 'An introduction and one Help button', what: 'A page on what the app is and who it is for, a first-visit card, and one Help button for the tour, guide, news and feedback.' },
  ],
  'aimeat-living': [
    { at: 'FORMULAS ARE SPREADSHEET FORMULAS.', title: 'Formulas and units', what: 'Formula syntax and functions, and how units are carried, checked and converted.' },
    { at: 'WHERE A NODE APPEARS ON THE SCREEN, two ways', title: 'Showing nodes and mounting', what: 'How a node reaches the screen through a binding or a section, mounting, validate() and refused circles.' },
    { at: 'THREE WORKED EXAMPLES.', title: 'Worked examples', what: 'Three complete models: a converted reading, a law with units, and a statechart.' },
    { at: 'A LABEL IS A LANGUAGE MAP.', title: 'Labels in several languages', what: 'Write any human-facing string as a language map, and the rules validate() holds a map to.' },
    { at: 'ROWS ARE ARRAYS, and this is the half', title: 'Rows and lists', what: 'List values, element-wise arithmetic, range, map, fold, scan, index, at and the trigonometry functions.' },
    { at: 'A DOCUMENT CAN SEND, AND RECEIVE.', title: 'Triggers, sources and secrets', what: 'Send a message when a machine moves, read a live value from a URL, name a secret key, and the gear dialogs.' },
    { at: 'A JUDGEMENT ABOUT TEXT CAN MOVE THE MACHINE.', title: 'Decide nodes', what: 'Let the decision model answer closed questions about a text and move a machine, with thresholds and a person\'s say.' },
    { at: 'TEMPLATES: {{ node }} prints the NUMBER', title: 'Text templates', what: 'The {{ }} syntax of a text node, and the loops and parsers you must not write yourself.' },
  ],
};
