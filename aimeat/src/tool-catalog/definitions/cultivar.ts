/**
 * @file src/tool-catalog/definitions/cultivar.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The Cultivar tools: the registry of parts harvested from apps that settled in real
 *   use. A builder's AI finds a part by the situation it is for, reads its card, takes one version
 *   (the answer is the text to copy into the app between two marks), lists the copies an app holds
 *   and where each stands, offers a part with its card, versions and promises, and holds a text to
 *   a part's promises. A part is always copied into the app that uses it; no tool here answers an
 *   address to load one from.
 * @structure cultivarTools
 * @usage import { cultivarTools } from './cultivar.js';
 * @version-history
 *   2026-12-26 — The status entry says that the operator's "offered" approves the newest version, and the offer
 *     entry names the limit of 50 parts per account (security review U5, decisions 10, 17, 18).
 *   2026-12-25 — Every entry says whether its answer can hold another account's text (othersText).
 *   v1.0.0 — 2026-12-04 — Initial: search, get, take, copies, offer, try, status.
 */
import { agentEverywhere, type AimeatToolDefinition } from './types.js';

const part = { type: 'string' as const, required: true, description: 'The part\'s name, e.g. "zip-read". aimeat_cultivar_search lists the names.' };

export const cultivarTools = [
  {
    name: 'aimeat_cultivar_search',
    description: 'Find a Cultivar part: a piece of working app code that was harvested from an app after it settled in real use, with tests the node runs. LOOK HERE WHEN YOU PLAN AN APP, before you write a job another app already does. Say the situation in plain English words in `situation` ("read the files inside a ZIP a person attached", "show a sales result to an audience with force"): the answer lists the parts whose card says they are for it, nearest first, each with its job, when to use it, WHEN NOT TO USE IT (read that line before you take a part), its entry points, the version to take and how many of its promises held. `use` keeps one kind of use: "general" (many kinds of apps, every day), "domain" (apps of one field) or "showpiece" (a striking part for a named situation, never for daily use). Called with nothing it lists every part you can read: your own, your organisms\' and the node\'s. The cards are written in English, so ask in English. A part is never loaded from an address: you take a version with aimeat_cultivar_take and copy it into the app. With view "queue" it answers something else: your own apps that have a reason for a harvest reading (the app settled in use and its owner said it turned out well; a publish removed a large part), each with its sign, and your copies that are behind a version marked urgent. With view "health" it answers the node operator the whole registry: every part with its promises and the apps that hold it, the queue of every app on the node, and the apps behind an urgent version.',
    caller: 'agent', othersText: 'always',
    visibility: agentEverywhere,
    annotations: { title: 'Cultivar: find a part', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    scope: 'memory:read',
    surfaces: ['appdev', 'agent'],
    input: {
      situation: { type: 'string', description: 'What the app has to do, in plain English words. Leave it out to list every part.' },
      use: { type: 'string', enum: ['general', 'domain', 'showpiece'], description: 'Only parts of this kind of use.' },
      status: { type: 'string', enum: ['proposed', 'offered', 'retired'], description: 'Only parts in this status. Leave it out for every part but the retired ones.' },
      limit: { type: 'number', description: 'Rows to return, 1-200. Default 50.' },
      view: { type: 'string', enum: ['queue', 'health', 'mine'], description: '"queue": your own apps waiting for a harvest reading. "health": the whole registry with every app\'s queue, for the node\'s operator. "mine": the parts you made, each with who may take it, its tests, its versions and the apps that use it. Leave it out to find parts.' },
    },
  },
  {
    name: 'aimeat_cultivar_get',
    description: 'Read one Cultivar part\'s card, whole: its job in one sentence, its kind of use, when to use it and when not to, its entry points with their arguments, what it needs (from the browser, the app, the page, the server, and any node library to load before it), what travels with it, what was cut when it was lifted out of its app, the evidence that it is good, and where it came from. Then every version by its name (12 hex characters of the hash of its text, so a version never changes under its name) with what it is, and what the NODE COMPUTED by running the part\'s promises on it: how many of its own promises held, which failed, and how each earlier version does against the newest promises. `computed` says it in sentences ("Version 2 keeps all 13 promises of version 1"). `take` names the version a builder gets when it asks for none: the newest whose own promises did not fail. `held_by` says how many apps hold a copy, and how many changed theirs.',
    caller: 'agent', othersText: 'always',
    visibility: agentEverywhere,
    annotations: { title: 'Cultivar: one part\'s card', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    scope: 'memory:read',
    surfaces: ['appdev', 'agent'],
    input: { part },
  },
  {
    name: 'aimeat_cultivar_take',
    description: 'Take one version of a Cultivar part. The answer\'s `copy` is the text to paste into the app\'s script, already between its two marks: /* cultivar:begin <part> <version> */ ... /* cultivar:end <part> */. Paste it as the app\'s own code and never load a part from an address: the app then runs exactly this text until it takes another version, whatever happens to the part later. An app that changes its copy adds one line under the first mark, /* cultivar:changed <why this copy differs> */; the next publish records the reason, and one without a reason is named in the publish answer. With no `version` you get the newest whose own promises did not fail on this node. TO TAKE AN UPDATE, name the version the app holds now in `from` (the 12 characters in its opening mark): `update` then says how many of that version\'s promises the newer one keeps, which it breaks, what changed, and whether a version on the way is marked urgent. Put the new text in a draft of the app, run the part\'s promises on your copy (aimeat_cultivar_try) and the app\'s own promises on the app, and publish only when both hold. Read `not_when` before you use the part at all.',
    caller: 'agent', othersText: 'always',
    visibility: agentEverywhere,
    annotations: { title: 'Cultivar: take one version to copy', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    scope: 'memory:read',
    surfaces: ['appdev', 'agent'],
    input: {
      part,
      version: { type: 'string', description: 'The version to take: its 12-character name or its number. Leave it out for the newest whose promises did not fail.' },
      from: { type: 'string', description: 'The version the app holds now (the 12 characters in its opening mark), when you take an update.' },
    },
  },
  {
    name: 'aimeat_cultivar_copies',
    description: 'What one of your apps has to do with Cultivar, read from its live source. `holds`: every part copied into it between the marks, and for each which version was taken, whether the copy is as taken, changed (with the reason the app wrote) or changed without a reason, and whether a newer version is offered (with how many of the taken version\'s promises it keeps, and whether it is marked urgent). `harvested`: the parts that were harvested from this app, each with how many apps hold a copy. `sign`: whether this app has a reason for a harvest reading now. growing: nothing to do. settled: used in at least three of the last four weeks AND its owner said it turned out well (aimeat_designbook_keep), so a reading is offered. part-leaving: a publish removed a large part of the app while it was in use, or its draft is about to; read the version that still holds it. How many versions an app has, and how long it has stood unchanged, are not signs. The app is yours, or you are the node\'s operator.',
    caller: 'agent', othersText: 'shared',
    visibility: agentEverywhere,
    annotations: { title: 'Cultivar: the parts in one app', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    scope: 'memory:read',
    surfaces: ['appdev', 'agent'],
    input: {
      app: { type: 'string', required: true, description: 'The app, e.g. "tenders" (its file name "tenders.html" works too).' },
      owner: { type: 'string', description: 'The app\'s owner. Leave it out for your own app; the operator names another account\'s.' },
    },
  },
  {
    name: 'aimeat_cultivar_offer',
    description: 'Offer a Cultivar part, a new version of one, or new promises for one. A PART IS HARVESTED, never designed up front: it comes out of an app that settled in real use, found by reading the app (the harvest reading, skill aimeat-cultivar), with its tests written as promises. The first offer of a name sends the whole card in `part`: { name, job, use: "general" | "domain" | "showpiece", domain? (the field, for use "domain"), use_when, not_when (when the part must NOT be used; a showpiece without this line is not a card), entry_points: [what the app calls, with its arguments], needs?: [from the browser, the app, the page, the server], libs?: [a node library to load before it, as its served path, e.g. "/lib/three.min.js"], travels_with?, cut? (what became a parameter when it was lifted), evidence?, origin: { app? (your own app it came from), note }, reach?: "own" | "organism" | "node", organism? }; and `text`, the code of the version, with `what` saying what this version is. A later offer sends only `part.name` and what changed. A version is named by its text: the same text is the same version, and a new text is a new version beside the old ones, which stay. `urgent` says why apps on an older version should take this one. `promises` is { script, fixtures? }: BROWSER code that calls promise(since, name, fn) once per promise, where `since` is the number of the version the promise holds from (1 for the first), `fn` may be async, a thrown error is a failed promise and a returned string is its note; `assert` (assert(value, message), .equal, .notEqual, .deepEqual, .throws, .doesNotThrow, .rejects, .doesNotReject) and `fixture(name)` (the bytes of a file you sent in `fixtures` as base64) are given to it, and the part\'s text is loaded before it as a classic script, so its top-level functions are globals. THE NODE RUNS THE PROMISES ITSELF, on every version, in a browser page that has nothing of the node\'s (no origin, no storage, no connection), and the answer says what it computed: how many promises the new version keeps, and whether it keeps every promise of the version before it. Nobody\'s word is taken for that. REACH: "own" is yours alone (the default); "organism" is offered to the organism\'s members once the newest version\'s promises all held on this node; "node" is offered to everyone by the node\'s operator. An account holds at most 50 parts, retired ones included: a new name over that is refused (PART_LIMIT), so offer a new version of a part you have or remove one nobody holds. Helper roles every app rewrites (the extension call and its unwrap, id makers, date words, toasts) are not parts: they belong in the Atelier kit.',
    caller: 'agent', othersText: 'none',
    visibility: agentEverywhere,
    annotations: { title: 'Cultivar: offer a part or a version', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    scope: 'memory:write',
    surfaces: ['appdev', 'agent'],
    input: {
      part: { type: 'object', required: true, description: 'The card: { name, job, use, domain?, use_when, not_when, entry_points, needs?, libs?, travels_with?, cut?, evidence?, origin: { app?, note }, reach?, organism? }. For a part that exists, name and what changed.' },
      text: { type: 'string', description: 'The code of the version offered, at most 256 kB. Leave it out when only the card or the promises change.' },
      what: { type: 'string', description: 'What this version is, in one or two sentences: what it adds to the one before.' },
      urgent: { type: 'string', description: 'Why apps on an older version should take this one, e.g. a fault a person can meet. Leave it out for an ordinary version.' },
      promises: { type: 'object', description: 'The part\'s promises: { script, fixtures?: { "<file name>": "<base64>" } }. The script replaces the one before; every promise says the version it holds from.' },
      run: { type: 'boolean', description: 'false stores without running the promises now. Default true.' },
    },
  },
  {
    name: 'aimeat_cultivar_try',
    description: 'Hold a text to a Cultivar part\'s promises, and store nothing. Two uses. BEFORE AN APP TAKES AN UPDATE: send the text that stands between the marks in the app\'s draft (its copy, changed or not); the answer names every promise it fails. A promise the copy breaks on purpose is the one its reason line (cultivar:changed) names; any other failure is fixed before the app uses the text. BEFORE YOU OFFER A VERSION: send the candidate and see what it keeps. The node runs the promises itself, in a browser page that has nothing of the node\'s; `ran: false` with a reason means it could not run here (no browser on this node, or the node is busy), which is never a pass.',
    caller: 'agent', othersText: 'always',
    visibility: agentEverywhere,
    annotations: { title: 'Cultivar: hold a text to a part\'s promises', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    scope: 'memory:write',
    surfaces: ['appdev', 'agent'],
    input: {
      part,
      text: { type: 'string', required: true, description: 'The code to try: what stands between the marks, without the marks and without the reason line.' },
      taken: { type: 'string', description: 'The version the text was taken from (the 12 characters in the opening mark, or its number). The text is then held to that version\'s promises, and the promises the part gained later are counted apart. Leave it out to hold the text to every promise.' },
    },
  },
  {
    name: 'aimeat_cultivar_status',
    description: 'Move a Cultivar part through its life, mark one of its versions urgent, or remove a part nobody holds. status "offered" lets everyone in the part\'s reach take it, "proposed" takes that back, "retired" ends it: nobody takes it into a new app, and every app that holds a copy keeps running it, because a copy is the app\'s own code. For a part whose reach is the whole node, offering and withdrawing are the node operator\'s, and the operator\'s "offered" approves the newest version: other accounts get no newer version by default until the operator sets "offered" again. The parts waiting for the operator are in aimeat_cultivar_search { status: "proposed" }. The account that offered a part retires it, and offers or withdraws one whose reach is narrower. `urgent` { version, why } marks a version as one that apps on an older version should take, with the reason in words (an empty `why` takes the mark away); the publish answer of every app behind it then says so. `remove: true` deletes a part with its versions and promises, and is refused while any app holds a copy: retire that one.',
    caller: 'agent', othersText: 'none',
    visibility: agentEverywhere,
    annotations: { title: 'Cultivar: offer, retire or mark urgent', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    scope: 'memory:write',
    surfaces: ['appdev', 'agent'],
    input: {
      part,
      status: { type: 'string', enum: ['proposed', 'offered', 'retired'], description: 'The status the part moves to.' },
      urgent: { type: 'object', description: '{ version, why }: the version (its 12-character name or its number) and why apps should take it. An empty why takes the mark away.' },
      remove: { type: 'boolean', description: 'true removes the part with its versions and promises. Refused while an app holds a copy.' },
    },
  },
] as const satisfies readonly AimeatToolDefinition[];
