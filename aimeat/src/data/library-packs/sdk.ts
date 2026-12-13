/**
 * @file sdk.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description SDK library packs — the AIMEAT-authored `/v1/libs/*.js` API wrappers, one
 *   LibraryPack entry per served lib. The `description` texts mirror the (pre-registry)
 *   GET /v1/libs catalogue and the `promptLine` texts mirror the hand-tuned build-app-prompt
 *   lines, so deriving those surfaces from this registry is text-stable. `aiDoc` carries the
 *   richer per-lib usage doc (previously the llms.txt Client SDK Libraries table cell).
 * @structure SDK_PACKS: LibraryPack[]
 * @usage Imported by ../library-packs.ts (registry assembly). Do not import directly.
 * @version-history
 *   2026-12-14 - The aiDocs of aimeat-organism, aimeat-data and aimeat-storage give every call its
 *     arguments and its answer, read from the library source, and aimeat-auth's the calls it did not
 *     name (getSession, logout, on, off). No library changed.
 *   2026-12-11 - aimeat-audio 1.3.0: the aiDoc says how to tap the final mix (output()) and record it
 *     (record({ mime, timeslice }) and its stop() Blob).
 *   2026-12-11 — aimeat-organism 1.7.0: people(orgId) in the aiDoc and the changelog; aimeat-iam 1.5.1:
 *     people() keeps the address book's people without an account.
 *   2026-12-09 — aimeat-data's aiDoc points the app's own content to the app space; aimeat-assets'
 *     aiDoc moves an older app with aimeat_app_space_adopt.
 *   2026-12-09 — aimeat-assets 1.4.0: the manifest and the files in the app's own space when the page
 *     has one; the aiDoc says how the data map declares the space parts public.
 *   2026-12-08 — aimeat-app-space (APP_SPACE_PACKS, sdk-app-space.ts): an app's own space.
 *   2026-12-08 — aimeat-assets 1.3.0: every player reads the publisher's manifest, and JSON game
 *     data is a kind of its own.
 *   2026-12-07 — aimeat-agentface is titled "Description for AIs" in the library list, not the project's own name.
 *   2026-12-02 — aimeat-voice's aiDoc: an OpenRouter speech model OpenRouter lists with no voices is
 *     asked with none instead of NO_TTS_VOICE (services/ai/voice-audio.ts speechTakesNoVoice).
 *   2026-11-27 — aimeat-iam 1.5.0: membership (status, buy, finish, cancel, joinUrl) and the JoinPanel's
 *     buy button, for a role the owner sells (commerce/membership-sale.ts).
 *   2026-11-26 — aimeat-agentface 1.3.0: the aiDoc and the changelog say that publish() writes for
 *     the app's owner only.
 *   2026-11-25 — aimeat-commerce's aiDoc and promptLine: an app sells its own subscription with no
 *     spend scope when its extension names the app in config.app (commerce/app-checkout-reach.ts).
 *   2026-11-21 — aimeat-auth's aiDoc names the language order and meta aimeat-default-lang.
 *   2026-11-21 — aimeat-data 1.9.0: patch(), set's expectedVersion and getPublic with a bare name in
 *     the aiDoc and changelog.
 *   2026-11-21 — aimeat-auth's aiDoc names AIMEAT.escapeHtml, the escape every library puts on the page.
 *   2026-11-21 — aimeat-commerce's promptLine leaves the 402 err.paymentRequired detail to its aiDoc,
 *     which already carries it, so the Atelier spec's libraries part stays inside its size limit.
 *   2026-11-21 — aimeat-commerce's aiDoc and promptLine name contract:spend, the word an app declares
 *     to open and complete a checkout (routes/commerce.ts takes it beside commerce:buy).
 *   v1.40.1 — 2026-11-15 — aimeat-work's aiDoc names request() and deliver() and says input and output
 *     are JSON objects.
 *   v1.40.0 — 2026-11-15 — Changelog: aimeat-voice 1.2.0, tts.voice defaults to empty and is sent only
 *     when the app sets one; the aiDoc says which default voice applies and that NO_TTS_VOICE comes back
 *     when none is set.
 *   v1.39.3 — 2026-11-15 — Changelog: aimeat-voice 1.1.2, node speech takes no tts.model; the aiDoc says
 *     the model is optional for node and which default applies.
 *   v1.39.2 — 2026-11-15 — The boards aiDoc says a sign-in button, not a sign-in door.
 *   v1.39.1 — 2026-11-15 — Changelog: aimeat-social 1.3.1, post(boardId, text) makes the title from the text.
 *   v1.39.0 — 2026-11-10 — aimeat-offline joins, from library-packs/sdk-offline.ts.
 *   v1.38.1 — 2026-11-08 — aimeat-agentface has a promptLine, so both build specifications' library
 *     lists name it: the publish answer asked for it and the list said it did not exist.
 *   v1.38.0 — 2026-11-07 — aimeat-auth's aiDoc: the pill's AI light and bolt, an app's needs beside them,
 *     and the ai:use scope that shows them.
 *   v1.37.1 — 2026-11-05 — aimeat-auth's aiDoc: the libraries' dates and numbers follow the person's
 *     own region and clock, AIMEAT.auth.displayPrefs() and 'aimeat-prefs-change' (codebase analysis
 *     2026-11-03, decision 10b of 2026-11-05).
 *   v1.37.0 — 2026-11-01 — aimeat-iam 1.4.0: one library for every member, a person registered without an
 *     account included; the promptLine says so (WP9d).
 *   v1.36.0 — 2026-11-01 — aimeat-parties (sdk-parties.ts): an app's users without an account (plan D4.2).
 *   v1.35.1 — 2026-10-30 — aimeat-commerce's aiDoc adds that a buyer who paid a seller who does not run
 *     the node confirms the card once before the adult check is recorded (secaudit2026oct26 round 8c,
 *     commerce-07; Jouni, 2026-10-30).
 *   v1.35.0 — 2026-10-22 — aimeat-audio 1.2.0: the aiDoc says how to place a note at an exact time and
 *     into a bus (play(..., { when, destination }), now(), timeAt(), bus()) and that the master has a
 *     limiter; how a jam app pairs it with SharedClock.schedule().
 *   v1.34.2 — 2026-10-19 — aimeat-auth's aiDoc names what the isolated frame also lacks (push, install,
 *     Web Locks) and isAppOrigin() there; aimeat-organism's names the applied and pending_approval
 *     answers to adding a space. Both facts were only in curated pitfalls that are removed now.
 *   2026-11-09 — aimeat-live's aiDoc names an extension's own domain, 'ext:<installer>/<name>'.
 *   v1.34.1 — 2026-10-18 — aimeat-live's aiDoc names a workspace's own domain,
 *     'workspace:<organismId>/<workspaceId>', for a view of one workspace.
 *   v1.34.0 — 2026-10-18 — Changelogs: aimeat-assets 1.2.0, aimeat-storage 1.5.0 and aimeat-social 1.3.0 leave the visibility to the node when the app names none (plan doc-mvcn6c7e4e5q, V5).
 *   v1.33.0 — 2026-10-18 — aimeat-data: action() and adultStatus(); aimeat-commerce: payByCard,
 *     finishCardPayment, subscribe, subscriptions, cancelSubscription (Comicland v3).
 *   v1.32.0 — 2026-10-17 — Pitfall-list round, aiDocs only: aimeat-auth drops "Ed25519 auth" (removed
 *     in 4.0.0) and adds the password sign-in ban, the package app in the isolated frame and the
 *     operator check through GET /v1/owners; aimeat-organism adds what an app grant can and cannot
 *     change, reading the manifest through read(), the strict schema lock and publishRecords' failed;
 *     aimeat-data adds reading a shared record with the session; aimeat-agents adds how to show a
 *     schedule; aimeat-live names the agent-tasks domain and task:read.
 *   v1.31.0 — 2026-10-16 — aimeat-data 1.7.0: the aiDoc and changelog say a failed read throws with
 *     err.code and get() resolves null only for a missing key (QA audit F6-03).
 *   v1.30.0 — 2026-10-14 — aimeat-organism 1.6.0: nameExtensions in the aiDoc and changelog (an app
 *     names its own extension on a space of an existing workspace; Jouni, 2026-10-13).
 *   v1.29.0 — 2026-10-13 — aimeat-agents, aimeat-iam and aimeat-organism name the scope words their calls
 *     need on node 4.0 (agent:read, task:write, ext:invoke with an extension gate, organism:read,
 *     organism:invite), each at the start of the aiDoc. Additive.
 *   v1.28.0 — 2026-10-11 — A morsel is pacing, never a price (decision-morseli-on-tahdistus-ei-hinta-
 *     tarjouksen-kaksi-arvoa): aimeat-commerce's description, aiDoc, promptLine and changelog name the
 *     two values (priceOf = money, pacingOf = pacing), fmtPacing, fmtSession and the pacing pack;
 *     aimeat-exchange's aiDoc and changelog say fmtUnit shows morsels as pacing and agent-work takes
 *     tollMorsels; aimeat-wallet says the balance is pacing.
 *   v1.27.3 — 2026-10-11 — aimeat-voice's aiDoc names the voice contract by its GitHub address and
 *     drops /dev/voice/index.html; neither docs/voice-library.md nor that page is served by a node.
 *   v1.27.2 — 2026-10-11 — aimeat-live's aiDoc says whose writes make `memory` fire, now that a
 *     private record's change goes to its owner's streams only (event-bus.ts emitRecordChange).
 *   v1.27.1 — 2026-10-11 — aimeat-live's aiDoc: a delete emits its domain as a write does. It said
 *     "Deletes do not emit a change event". Of 148 DELETE routes 79 emit in the handler and most of
 *     the rest emit in the service they call; the text names five of the seven read that emit nothing (an open item and a crew draft are the other two).
 *   v1.27.0 — 2026-10-09 — aimeat-tunnel: aiDoc and changelog for the single-use socket ticket (secrets
 *     audit 2026-10-09, d3).
 *   v1.26.0 — 2026-10-08 — aimeat-voice's aiDoc: the session follows the start frame's audio.sample_rate
 *     and channels for PCM (aiprov plan, A4).
 *   v1.25.0 — 2026-10-05 — aimeat-validate joins after aimeat-labels, from library-packs/sdk-validate.ts;
 *     aimeat-datapackage moves to library-packs/sdk-datapackage.ts unchanged (the file crossed 800 lines).
 *   v1.24.0 — 2026-10-01 — aimeat-iam 1.3.0: invitations by email, the address book picker, the
 *     roster history, the plan and the members who manage the roster, in the aiDoc and changelog.
 *   v1.23.0 — 2026-10-01 — aimeat-organism 1.4.0: workspace members and the first run in the aiDoc, prompt line and changelog.
 *   v1.22.0 — 2026-10-01 — aimeat-intake and aimeat-connect join after aimeat-webhook, from library-packs/sdk-intake-connect.ts.
 *   v1.21.0 — 2026-10-01 — The aimeat-iam aiDoc names the Atelier members components.
 *   v1.20.0 — 2026-10-01 — aimeat-iam 1.1.0: the aiDoc and prompt line describe the node roster, the
 *     role map, the panels and the generated gate; the size is measured (28 kB minified).
 *   v1.19.0 — 2026-09-29 — aimeat-storage 1.3.0: the aiDoc says how a team (workspace) or group file is stored.
 *   v1.18.0 — 2026-09-29 — aimeat-labels joins after aimeat-organism, from library-packs/sdk-labels.ts (TARGET-082 V5).
 *   v1.17.0 — 2026-09-29 — aimeat-refinery joins after aimeat-decide, from library-packs/sdk-refinery.ts.
 *   v1.16.4 — 2026-10-02 — aimeat-data's aiDoc names the aimeat-workspace block and AIMEAT.data.appWorkspace().
 *   v1.16.3 — 2026-09-28 — aimeat-data's aiDoc names the aimeat-config block and AIMEAT.data.appConfig().
 *   v1.16.2 — 2026-09-28 — aimeat-ai moved to library-packs/sdk-ai.ts (max-file-lines) and is spread
 *     back in at the same place; its aiDoc gained the AI roles paragraph there.
 *   v1.16.1 — 2026-09-28 — System 2 plan, V5: aimeat-ai's aiDoc and promptLine teach the user's own
 *     AI providers: capabilities() first and the `fix` shown, the capability rather than a model,
 *     the meta's models=, prefer. and local., the price before a paid call, route.fellBack and
 *     policy_chose_model, embeddings and the 1024 kB value, models() on GET /v1/ai/models.
 *   v1.16.0 — 2026-09-28 — aimeat-webhook joins SDK_PACKS from its own file, library-packs/sdk-webhook.ts.
 *   v1.15.8 — 2026-09-26 — aimeat-workflows moved unchanged to library-packs/sdk-workflows.ts and is
 *     spread back in at the same place (max-file-lines).
 *   v1.15.7 — 2026-09-26 — aimeat-workflows' aiDoc: costCapMorsels is removed in 4.0.0.
 *   v1.15.6 — 2026-09-25 — aimeat-workflows' aiDoc names work:request, the word an agent step costs.
 *   v1.15.5 — 2026-09-25 — aimeat-workflows' aiDoc says a trigger's run answers to the workflow's saver.
 *   v1.15.4 — 2026-09-25 — aimeat-workflows' aiDoc names maxCostUsd, the per-run cap in US dollars.
 *   v1.15.3 — 2026-09-25 — aimeat-auth's aiDoc says where an app runs and what it has there: its own grant, and in the isolated frame localStorage but not the node's cookies, IndexedDB or service workers.
 *   v1.15.2 — 2026-09-24 — aimeat-workflows' aiDoc says a workflow reading the owner's records costs memory:read.
 *   v1.15.1 — 2026-09-24 — aimeat-workflows' aiDoc names the scope each kind of step costs.
 *   v1.15.0 — 2026-09-19 — aimeat-decide joins after aimeat-ai, from library-packs/sdk-decide.ts.
 *   v1.14.0 — 2026-09-18 — aimeat-prompt joins, from library-packs/sdk-prompt.ts.
 *   v1.13.1 — 2026-09-18 — aimeat-social is `stable`. v1.3.1 renamed it back to "Boards" and rewrote
 *     its aiDoc when boards were reinstated, and left `status: 'deprecated'`, so the pack index
 *     still told a builder the library was deprecated. Confirmed current by the developer.
 *   v1.13.0 - 2026-09-18 - Add calendar and print discovery and usage guides.
 *   v1.12.5 — 2026-09-13 — Four facts appdev pitfalls carried and the aiDocs did not: getSession() is null
 *     for a visitor (aimeat-auth), RESERVED_KEY (aimeat-data), declare() stores the bare record and
 *     disclose() replaces its target (aimeat-ai).
 *   v1.12.4 — 2026-09-13 — aimeat-auth's aiDoc tells a page to show itself from onSession, which runs for
 *     a restore and a sign-in alike; onLogin stays sign-in only.
 *   v1.12.3 — 2026-09-13 — aimeat-auth's aiDoc names AIMEAT.auth.signIn(), the compact default and
 *     res.ok; aimeat-storage's names viewUrl() with a "<gaii>/<key>" reference and versioned_url.
 *   v1.12.2 — 2026-09-13 — Four appdev pitfalls answered in the libs, and said where a builder reads:
 *     aimeat-data's aiDoc names discover() as the cross-user read (search() and list() read only your
 *     own namespaces); aimeat-commerce's names parseAmount and its refusal of an ambiguous "1,000";
 *     aimeat-audio's names the six sample-only instruments, loadSamples and the stand-in voice;
 *     aimeat-live's says minIntervalMs delivers the last change with a trailing call.
 *   v1.12.1 — 2026-09-13 — aimeat-ai's aiDoc says how a picture reaches the model (`images`), now that
 *     complete() sends it.
 *   v1.12.0 — 2026-09-05 — aimeat-living 0.1.0: the living document, one JSON record wired to
 *     itself through formulas in one dependency graph. Its aiDoc teaches the whole record format
 *     (the seven node types, the units rule, the two roads onto the screen, three worked examples)
 *     and lives in ./sdk-living.ts, which replaces the sdk-science.ts placeholder the revert of
 *     c932f2f17 left behind. Its own track, like aimeat-atelier: no promptGroup and no interview
 *     triggers, because a living document is written as a RECORD.
 *   v1.11.0 — 2026-09-05 — aimeat-atelier 0.51.0: NEARLY RIGHT IS CUSTOMISED, NOT FORKED. The
 *     aiDoc gains the whole model in the order a builder needs it (named parts, the parts:
 *     slots with `extra`/`aside`/`before`/`after` left empty, variant, the per-component tokens,
 *     describe() and the fork recipe), the description says a component is changed rather than
 *     copied, and the entry's changelog carries the version
 *     (wish-atelier-always-excellent, part 3).
 *   v1.10.0 — 2026-09-05 — aimeat-atelier 0.50.0: MOTION IS THE DEFAULT, in the aiDoc where a
 *     builder actually reads it (what arrives, what a change looks like, which components are
 *     keyed, the two opt-outs and who wins), in the description, and in the entry's changelog
 *     (wish-atelier-always-excellent, part 2).
 *   v1.9.0 — 2026-09-05 — aimeat-atelier 0.48.0: the effects in the description, the aiDoc (fx,
 *     fxPlay, the three motions and where each may run, the hosts, the matrix numbers) and the
 *     entry's changelog (wish-atelier-post-process-effects).
 *   v1.8.0 — 2026-09-05 — aimeat-atelier 0.47.0: the ambient layer in the description, the aiDoc
 *     (the six presets, the look decides, the stops, the stage, the switch, attract mode) and the
 *     entry's own changelog (wish-atelier-ambient-visuals).
 *   v1.7.0 — 2026-09-03 — showcaseUrl on aimeat-phaser, aimeat-assets and aimeat-atelier: the Design Book shows them working.
 *   v1.6.0 — 2026-09-03 — aimeat-phaser wave two in the aiDoc: effects, parallax, day and night,
 *     sprites and the actor, enemy brains and pathfinding, the boss, the overworld, the tile
 *     world, dialogue and cutscenes, status, trophies, chiptune, the two designer panels
 *     (wish-phaser-fx-sprites-parallax-worldmap).
 *   v1.5.0 — 2026-09-02 — aimeat-assets: the asset manager (one manifest per app, files in storage,
 *     atlas packer, sound export, texts, preview) with its paved-path aiDoc.
 *   v1.4.0 — 2026-09-02 — aimeat-phaser: the Phaser 4 base (boot, packs, textures, audio, saves,
 *     controls, hud, menus, transitions, platformer, settings), with the paved-path aiDoc
 *     (wish-phaser4-design-book-page).
 *   v1.3.1 — 2026-08-30 — aimeat-social is "Boards" again, not "Boards (deprecated)": RFC v4.0 §27
 *     reinstated boards, and the aiDoc says which calls work for an anonymous visitor.
 *   v1.3.0 — 2026-08-27 — Add aimeat-atelier (the Atelier track's UI kit, TARGET-074). Requires
 *     nothing; deliberately carries NO promptGroup/promptLine and NO interview triggers, because
 *     Atelier is its own build track and the Classic prompt must not teach it.
 *   v1.2.0 — 2026-07-28 — Add aimeat-game (the general-purpose gamification UI kit). It requires
 *     nothing: it makes no network calls and its look is a CSS-variable contract, not a dependency.
 *   v1.1.0 — 2026-07-28 — Add aimeat-exchange (the EXCHANGE marketplace browser client). It
 *     requires aimeat-commerce as well as aimeat-auth: money formatting is commerce's, not its own.
 *   v1.0.0 — 2026-07-16 — initial: 20 SDK packs migrated from libs.ts catalogue +
 *     build-app-prompt lines + llms-template table (Library Acceleration Program, Phase 1).
 */
import type { LibraryPack } from '../library-packs.js';
import { CALENDAR_PRINT_PACKS } from './sdk-calendar-print.js';
// The three UI packs live in their own file: their aiDoc texts are the longest in the registry
// and this file crossed the 800-line ceiling carrying them. Pure extraction, spread back in below.
import { SDK_UI_PACKS } from './sdk-ui.js';
// The living document's aiDoc teaches a whole record format and is the longest text in the
// registry, so it lives in its own file for the same reason. Pure list, spread back in below.
import { LIVING_PACKS } from './sdk-living.js';
import { PROMPT_PACKS } from './sdk-prompt.js';
import { OFFLINE_PACKS } from './sdk-offline.js';
import { DECIDE_PACKS } from './sdk-decide.js';
import { REFINERY_PACKS } from './sdk-refinery.js';
import { WORKFLOWS_PACKS } from './sdk-workflows.js';
import { WEBHOOK_PACKS } from './sdk-webhook.js';
import { APP_SPACE_PACKS } from './sdk-app-space.js';
import { INTAKE_CONNECT_PACKS } from './sdk-intake-connect.js';
import { AI_PACKS } from './sdk-ai.js';
import { LABELS_PACKS } from './sdk-labels.js';
import { VALIDATE_PACKS } from './sdk-validate.js';
import { DATAPACKAGE_PACKS } from './sdk-datapackage.js';
import { PARTIES_PACKS } from './sdk-parties.js';

export const SDK_PACKS: LibraryPack[] = [
  ...CALENDAR_PRINT_PACKS,
  {
    id: 'aimeat-auth',
    kind: 'sdk',
    category: 'core',
    title: 'Auth & session',
    description: 'Identity & session: registration, sign-in, JWT lifecycle, login UI',
    url: '/v1/libs/aimeat-auth.js',
    include: ['<script src="{{BASE_URL}}/v1/libs/aimeat-auth.js"></script>'],
    requires: [],
    license: 'MIT',
    apiSurface: 'AIMEAT.auth',
    aiDoc: 'Login UI, sign-in, JWT lifecycle, session management. THE OTHER CALLS: getSession() → { owner, ghii, gaii, jwt, roles, displayName } with the session.fetch method below, or null; logout() ends the session, and its \'logout\' listeners run at once; on(\'login\' | \'logout\', fn) and off(event, fn); getLang(), setLang(lang), displayPrefs() and isAppOrigin(), described below. Show the app from mountLoginButton(sel, { onSession(session, { restored }) }): it runs once for every session that becomes available, the restore on page load (restored: true) and a sign-in (false), so it is the one handler a page needs. onLogin still fires ONLY on a fresh sign-in; never reload the page from either. For a sign-in button of your own, call AIMEAT.auth.signIn() from its click handler: the consent popup on an app origin, the sign-in modal elsewhere; it resolves to the session or null. login() only restores and never opens anything. Never sign a person in inside an app with loginWithPassword() or register(..., { password }): on an app origin that session is gone after a reload, and a node with app-origin sign-in refusal on answers 403 APP_ORIGIN_SIGN_IN. mountLoginButton is compact on phones by default; pass compact:false to keep the full row. session.fetch() returns already-parsed JSON: check res.ok before res.data, because a refusal resolves as a value. getSession() is null for a signed-out visitor: check it before every data call a visitor can reach. On an app origin session.roles is ["app"] and never shows the person\'s roles on the node: to learn whether the signed-in person is an operator, read GET /v1/owners/{session.owner} with session.fetch(), which returns the roles to that person only. The app never gets the node\'s own sign-in, only its own grant: on its own address (app origin), and on a node several people share with no app addresses, in an isolated frame whose origin is opaque (and also, on a node one person uses, for an app a package installed), where these same calls work unchanged and localStorage works, but the node\'s cookies, IndexedDB and service workers do not, nor do push notifications, installing the app or Web Locks. AIMEAT.auth.isAppOrigin() is true in that frame. Dates, times and numbers that the AIMEAT libraries write follow the signed-in person\'s own regional format and time zone, and the browser when they set none or nobody is signed in: AIMEAT.auth.displayPrefs() returns { region, timezone } (null = the browser\'s), read from their profile at the first date or number, and window gets an \'aimeat-prefs-change\' event when that read changes them, so re-render your dates on it. AIMEAT.fmt, when the app has it, decides instead. The signed-in pill shows the person\'s AI: a light before the name (green when their own AI is connected) and a bolt after it (yellow when there is AI power, red when today\'s limit is reached, grey when there is none), and beside the bolt each capability the app\'s AI roles (aimeat-ai meta, role.<name>=…) need, green when it works and red with a slash when it does not; a hover or a press opens the detail. It reads GET /v1/ai/capabilities with the app\'s own grant, so an app that wants it declares ai:use in aimeat-scopes; without ai:use the pill shows neither. Nothing to code: mountLoginButton does it, and the bolt follows every AIMEAT.ai call. Markup built as a string escapes every value with AIMEAT.escapeHtml(value), which every AIMEAT library puts on the page: it escapes & < > " and \', so it is safe in text and inside a quoted attribute (href, data-id, value). Do not write your own esc() from textContent and innerHTML: that form leaves quotes as they are, and a value in an attribute can then add an event handler. LANGUAGE: AIMEAT.auth.getLang() and every library follow ?lang=, then the person\'s stored choice, then the node\'s language, then the browser; an app whose own default must win over the browser says so with <meta name="aimeat-default-lang" content="fi"> (the person\'s own choice still wins).',
    changelog: [],
    interviewTriggers: [],
    sizeEstimate: '~25KB',
    status: 'stable',
    modelTier: 'needs-doc',
    proofs: [
      { model: 'claude-haiku-4-5', verdict: 'pass', testSet: 'coresdk-smoke', evidence: 'tools/aeb/results/aeb3-baselib-sweep.md', tokens: 59251, date: '2026-07-17' },
    ],
    promptGroup: 'core',
    promptLine: '- aimeat-auth.js — login button, JWT, session (`AIMEAT.auth`, `session.fetch()`)',
  },
  {
    id: 'aimeat-data',
    kind: 'sdk',
    category: 'core',
    title: 'Memory (key-value data)',
    description: 'Memory: key-value storage, search, public reads',
    url: '/v1/libs/aimeat-data.js',
    include: ['<script src="{{BASE_URL}}/v1/libs/aimeat-data.js"></script>'],
    requires: ['aimeat-auth'],
    license: 'MIT',
    apiSurface: 'AIMEAT.data',
    aiDoc: 'Memory API. THE CALLS, WITH THEIR ARGUMENTS AND ANSWERS: set(key, value, { visibility? (default \'private\'), tags?, expectedVersion? }) → { key, owner_gaii, visibility, version, created_at, updated_at, … }; get(key, { agent?, ownerScope? }) → the value, or null when the key does not exist; getEntry(key, { agent?, ownerScope? }) → { key, value, visibility, version, …, provenance } or null; update(key, value, version) writes only while the record is at that version; patch(key, { field: value }, { ifVersion?, ownerScope?, visibility?, tags? }) → the entry; delete(key, { ownerScope? }) → { deleted: true, key, restorable_until, grace_days } (memory:delete); list({ prefix?, visibility?, tags? (array), agent?, ownerScope?, meta?, count? }) → { items: [{ key, value, owner_gaii, updated_at, … }], total, … }, or { count }; count({ prefix? }) → a number; search(query, { visibility?, agent?, ownerScope? }) → { results, total, query }; discover(prefix, opts), getPublic(ownerGaii, key) → the value or null, getPublicEntry(ownerGaii, key) → the entry with provenance, appConfig(), appWorkspace(contract), action(ext, actionId, input) and adultStatus(), as below. action(ext, actionId, input) runs an extension action and resolves with its result: as the signed-in person, or, with nobody signed in, only an action whose manifest says public: true (a reader browsing a catalogue without an account); any other throws err.code UNAUTHORIZED. adultStatus() is { verified, method, verified_at } (never a birth date): show adult content only when verified is true, and gate it in the extension too (ctx.caller.adult). A FAILED READ IS AN ERROR: get(key) resolves null ONLY when the key does not exist; a read the node refused (401, 403, 429, 5xx) throws an Error whose err.code is the node\'s (RATE_LIMITED, ACCESS_DENIED, INTERNAL_ERROR, …), and so does every other method. So `var items = (await AIMEAT.data.get(k)) || []; items.push(x); await AIMEAT.data.set(k, items)` is safe as written: never wrap that get() in a catch that answers [] or the defaults, because the set() after it then writes the default over the record it could not read. Show the error and let the person try again. A RECORD AN AI ALSO WRITES: change single fields with AIMEAT.data.patch(key, { field: value }, { ifVersion? }) (the node merges them into the stored value, null removes a field), or write the whole value with set(key, value, { expectedVersion: <version you read> }), which is refused with VERSION_CONFLICT when someone wrote it meanwhile; read again and retry. getPublic takes an account name with or without @node. PRIVATE data: AIMEAT.data.set(key, value, { visibility: "private" }). THE APP\'S OWN CONTENT, the same for every user (art, sounds, levels, templates, configuration, a public leaderboard), does not go in memory at all: it goes in the app\'s own space (aimeat-app-space.js, AIMEAT.appSpace, a leaderboard as a row space there), which belongs to the app and not to the owner\'s personal memory. SHARED/community data: each user writes their own public key, everyone reads with AIMEAT.data.getPublic(ownerGaii, key) — the only anonymous read. A record another person shared with the signed-in person is read with the session, session.fetch(\'/v1/memory/<ownerGhii>/<key>\') with memory:read, never with getPublic, which no share can match. Shared feeds, journals, comments are ALL built this way. FINDING OTHER PEOPLE\'S PUBLIC KEYS: search() and list() read ONLY your own namespaces (you and your agents), so a feed or leaderboard built on them shows every visitor only their own rows, and a one-account test cannot tell. Use AIMEAT.data.discover(prefix, { limit? (max 200), offset?, withValues?, includeMine? }) → [{ key, owner_gaii, value, updated_at, mine }]: every user\'s public entries under the prefix with their values, your own rows included and marked mine: true. It needs a signed-in visitor (design the signed-out state), and search() returns { results, total, query }, never a bare array. Verify a shared read with TWO accounts. READING WHAT AGENTS PRODUCED: agent output is stored under the AGENT\'s namespace (name#owner@node), not the owner\'s, and an app-grant token gets no automatic owner-scope broadening — so an unscoped list() returns NOTHING for it and the app looks empty. Say which namespace: list({ prefix, ownerScope: true }) for the owner\'s whole set, or { agent: "<full GAII>" } for one; the same { agent, ownerScope } options work on get/getEntry/search, and each listed item has owner_gaii to pass straight back into get(). LISTINGS: pass { meta: true } for anything you render as a table/board — the default response inlines EVERY value, so a broad prefix is megabytes per load; meta returns key + bytes + tags + updated_at and you fetch a value on demand. { count: true } (or data.count()) returns just a number — the cheap "did anything change?" probe. A 403 RESERVED_KEY means the key is one the node itself acts on (the AI provider and spend cap, the public profile, payout credentials and similar): an app cannot write it, so send the owner to their own settings or ask their AI to set it, and do not look for another key name. APP CONFIG: an app that needs values to work (a company name, a contact address, a currency) declares them as a JSON Schema in <script type="application/json" id="aimeat-config">{ "type": "object", "properties": { "company": { "type": "string", "description": "…" } }, "required": ["company"] }</script> and reads them with await AIMEAT.data.appConfig() → { company: "…" } (the owner\'s values with the declared defaults, for whoever opened the app; null outside a served app or for an app the node does not find; a read that fails throws, as get() does). A package install fills them in, and the owner changes them with aimeat_app_manage action config_set. Fields are string, number, integer or boolean; a secret is never a config field, because everyone who opens the app can read it: put an API key in an extension\'s `type: secret` config. APP WORKSPACES: an app that keeps its records in an organism workspace declares the workspace in <script type="application/json" id="aimeat-workspace">{ "workspaces": [{ "contract": "acme.orders/1", "name": "Orders", "manifest": { "objectTypes": [ … ] }, "schemas": { "<namespace>": { …JSON Schema… } } }] }</script> (publish refuses one provisioning would not take, 422 APP_WORKSPACE_INVALID). When the app is installed as part of a set, the install makes the workspace and await AIMEAT.data.appWorkspace("acme.orders/1") → { organism_id, workspace_id, name } says where; null means no install made one, so find or create your own. Two apps that declare one contract share one workspace in a set.',
    changelog: [
      { version: '1.9.0', date: '2026-11-21', summary: 'Added data.patch(key, patch, { ifVersion }) and set(key, value, { expectedVersion }), so an open page does not write over a field an AI changed. getPublic(name, key) with a bare account name reads that account on this node (it answered null). Additive.' },
      { version: '1.8.0', date: '2026-10-18', summary: 'Added data.action(ext, actionId, input): an extension action as the signed-in person, or for nobody signed in on a public action. Added data.adultStatus(). Additive.' },
      { version: '1.1.0', date: '2026-07-25', summary: 'get/getEntry/list/search take { agent, ownerScope }; list takes { meta, count }; added data.count(). Additive — existing calls unchanged.' },
      { version: '1.4.0', date: '2026-09-13', summary: 'Added data.discover(prefix, opts): other users\' public entries under a prefix, with values, your own rows put back and marked mine. search() never read across users; build a shared feed or leaderboard on discover(). Additive.' },
      { version: '1.5.0', date: '2026-09-28', summary: 'Added data.appConfig(): the config the app declares in its aimeat-config block, with the values its owner set. Additive.' },
      { version: '1.6.0', date: '2026-10-02', summary: 'Added data.appWorkspace(contract): where a set\'s install made the workspace the app declares in its aimeat-workspace block. Additive.' },
      { version: '1.7.0', date: '2026-10-16', summary: 'CHANGED: get() resolves null only for a key that does not exist and throws for a refused read (401, 403, 429, 5xx) with the node\'s code on err.code; the app creator\'s public value is read only after "not found". appConfig() and appWorkspace() throw on a failed read instead of resolving null. Every thrown error carries err.code. An app that read null after a refusal now sees a throw, which is what stops a read-change-write from storing a default over the record.' },
    ],
    interviewTriggers: [],
    sizeEstimate: '~8KB',
    status: 'stable',
    modelTier: 'needs-doc',
    proofs: [
      { model: 'claude-haiku-4-5', verdict: 'pass', testSet: 'coresdk-smoke', evidence: 'tools/aeb/results/aeb3-baselib-sweep.md', tokens: 59251, date: '2026-07-17' },
    ],
    promptGroup: 'core',
    promptLine: '- aimeat-data.js — private/public key-value memory + search (`AIMEAT.data`)',
  },
  {
    id: 'aimeat-events',
    kind: 'sdk',
    category: 'core',
    title: 'Account events (what has happened)',
    description: 'Record what happened in your app onto the account holder own feed, and read it back',
    url: '/v1/libs/aimeat-events.js',
    include: ['<script src="{{BASE_URL}}/v1/libs/aimeat-events.js"></script>'],
    requires: ['aimeat-auth'],
    license: 'MIT',
    apiSurface: 'AIMEAT.events',
    aiDoc: 'The account holder home shows "What has happened" — every event on their account, newest first, kept as a window of the most recent 100 (the operator sets the size) with everything older moved to a browsable archive. Your app writes into that same feed: AIMEAT.events.record("order_placed", { total: "24.90" }, { link: "/orders/9" }). RECORD A KEY, NOT A SENTENCE: pass "order_placed", never "Your order was placed" — you render the wording yourself, in the language the person reads, at the moment you show it. `data` contains the values that line interpolates: a dozen short strings, nothing longer than a label; anything bigger belongs behind `link` (which must be a path on this node). The server namespaces your kind as app:{yourAppId}:{kind} from your GRANT, so you cannot collide with the node own vocabulary and cannot write in another app name — do not prefix it yourself. WHAT TO RECORD: the handful of things the person would want to be told without asking — an order placed, a booking confirmed, a game finished, a document signed. NOT every click, every save, every page view: the window is 100 rows shared with the whole node, so a chatty app pushes everything else out and the feed stops being worth opening. Reads: AIMEAT.events.list({ limit }) is the live window across ALL sources (yours, other apps, the node own), and AIMEAT.events.archive({ limit, offset, from, to }) pages what has fallen out of it. Needs memory:write to record and memory:read to list; both are ordinary app grants. Recording is fire-and-forget by design — it must never be able to stop the thing it reports from having happened.',
    changelog: [],
    interviewTriggers: ['order', 'booking', 'purchase', 'activity', 'history', 'timeline', 'notify me'],
    sizeEstimate: '~3KB',
    status: 'stable',
    modelTier: 'needs-doc',
    promptGroup: 'core',
    promptLine: '- aimeat-events.js — record what happened in your app onto the account holder home feed (`AIMEAT.events`)',
  },
  {
    id: 'aimeat-push',
    kind: 'sdk',
    category: 'core',
    title: 'Notifications on the person device',
    description: 'Let your app show its own notifications on the device, under its own name and icon',
    url: '/v1/libs/aimeat-push.js',
    include: ['<script src="{{BASE_URL}}/v1/libs/aimeat-push.js"></script>'],
    requires: ['aimeat-auth'],
    license: 'MIT',
    apiSurface: 'AIMEAT.push',
    aiDoc: 'Turn notifications on for THIS app on THIS device: AIMEAT.push.enable(session), AIMEAT.push.disable(session), AIMEAT.push.state(session). Ask for the scope push:receive in your aimeat-scopes meta; it is narrow on purpose and lets your app switch its own device on and off and nothing else, so it can neither see the person other devices nor turn them off. WHY IT IS WORTH DOING: a notification sent to an app installed from its own address arrives with THAT app name and icon. On an iPhone that is the only way it ever does, because Safari ignores an icon inside the message. So the person sees which of their apps is asking for them without opening anything. WHAT TO DO IN THE PAGE: call state(session) on load and set your toggle from `enabled` — it never prompts, never registers anything and is safe on every page load. Call enable(session) from a real click, never on load: a browser refuses a permission prompt nobody asked for, and the person who says no cannot easily be asked again. NOTHING THROWS: every call answers { ok: true, ... } or { ok: false, code, reason }, and `reason` is a sentence you can put on the screen as it is. Read ok before anything else. The codes worth handling yourself are PERMISSION_DENIED (the person blocked them in the browser), NO_PUSH_SUPPORT (on an iPhone, tell them to add the app to the home screen first and open it from there) and NOT_GRANTED (ask the owner to approve push:receive). Your notifications are sent server-side, the way they always were; this only decides where they are shown.',
    changelog: [],
    interviewTriggers: ['notification', 'notify', 'alert', 'push', 'reminder', 'tell me when'],
    sizeEstimate: '~4KB',
    status: 'stable',
    modelTier: 'needs-doc',
    promptGroup: 'core',
    promptLine: '- aimeat-push.js — show your app own notifications on the person device, under its own name and icon (`AIMEAT.push`)',
  },
  ...WEBHOOK_PACKS,
  ...INTAKE_CONNECT_PACKS,
  ...APP_SPACE_PACKS,
  {
    id: 'aimeat-onto',
    kind: 'sdk',
    category: 'core',
    title: 'Meaning (types and vocabularies)',
    description: 'Say what a record IS, and keep a shared vocabulary of concepts in one memory record',
    url: '/v1/libs/aimeat-onto.js',
    include: ['<script src="{{BASE_URL}}/v1/libs/aimeat-onto.js"></script>'],
    requires: ['aimeat-auth'],
    license: 'MIT',
    apiSurface: 'AIMEAT.onto',
    aiDoc: 'Two independent halves. TYPES: AIMEAT.onto.describe(record, "schema:Person", { "schema:knowsAbout": ["birds"] }) returns a NEW object with a JSON-LD annotation, so an agent that has never seen your app knows what it found; AIMEAT.onto.typeOf(rec) reads it back and AIMEAT.onto.isTyped(rec, "schema:Person") compares EXPANDED forms, so a record written as the full URL still matches. Use a schema.org type where one fits (Person, Event, Offer, CreativeWork, Place); use aimeat: for this platform own things (GHII, Task, Offering, Workspace — GET /v1/ns lists all 20 with their definitions). EIGHT PREFIXES RESOLVE WITHOUT BEING DECLARED: aimeat, schema, skos, dcterms, prov, rdfs, qudt, saref. Any OTHER prefix must be declared, and the node REFUSES a write whose prefix nothing defines — pass yours as the 4th argument to describe() and it writes the @context for you. A bare type ("LocalBusiness") is always fine. VOCABULARIES: a SKOS concept scheme is stored in ONE memory record at vocab.<id> — build it with AIMEAT.onto.scheme({ id, label, concepts: [AIMEAT.onto.concept({ id, label: { fi: "lintuharrastus", en: "birdwatching" }, broader: "...", exactMatch: "http://www.yso.fi/onto/yso/p9500" })] }) and write it with saveVocab(id, doc). Read it with const v = await AIMEAT.onto.vocab("hobbies") (or { owner } for someone public one), then v.search("lintu", "fi"), v.label(id, "fi"), v.broader(id), v.narrower(id), v.ancestors(id), v.isDeprecated(id), v.replacedBy(id), v.all(). ONE KEY PER SCHEME, NEVER ONE PER CONCEPT: 2000 concepts fit the 1024 kB a value gets, and a key per term crosses the 1000-key ceiling on the first real import. A concept that stopped meaning something is marked deprecated and points at its replacement rather than being deleted, because deleting breaks every record that referenced it. exactMatch is what makes a private vocabulary worth having: point your concept at the YSO or Wikidata URI for the same idea and two systems that never agreed can still tell they mean the same thing. AIMEAT.onto.suggest(text, vocabulary) asks the model which concepts a text is about, picking only FROM the scheme and dropping anything invented (needs aimeat-ai.js and the ai:use grant, spends the AI budget). This library knows no vocabulary SOURCE: fetching from Finto or Wikidata is an extension job, reached through cortex.',
    changelog: [],
    interviewTriggers: ['tags', 'categories', 'taxonomy', 'vocabulary', 'concepts', 'topics', 'classification', 'ontology', 'metadata', 'interests'],
    sizeEstimate: '~6KB',
    status: 'preview',
    modelTier: 'needs-doc',
    promptGroup: 'core',
    promptLine: '- aimeat-onto.js — say what a record IS, and share a vocabulary of concepts (`AIMEAT.onto`)',
  },
  {
    id: 'aimeat-storage',
    kind: 'sdk',
    category: 'core',
    title: 'File storage',
    description: 'File storage: upload, download, chunked upload, drag & drop helper',
    url: '/v1/libs/aimeat-storage.js',
    include: ['<script src="{{BASE_URL}}/v1/libs/aimeat-storage.js"></script>'],
    requires: ['aimeat-auth'],
    license: 'MIT',
    apiSurface: 'AIMEAT.storage',
    aiDoc: 'File upload/download, chunked upload, drag & drop helper. THE CALLS, WITH THEIR ARGUMENTS AND ANSWERS: upload(fileOrBase64, { key? (default the file name), mime_type?, visibility? (\'private\' | \'owner\' | \'group\' | \'public\' | \'workspace\'), group_id?, workspace_ref?, workspaceRefs?, nodeDefault? }) → { key, size, mime_type, visibility, created_at, embed_url, embed_markdown, versioned_url, … }; uploadChunked(file, { the same options, chunkSize? (default 1 MB), onProgress?({ chunk, total, percent }) }) → the same record; download(key) → a Blob; viewUrl(address, { forceSigned? }) → a URL an <img> loads (below); publicUrl(key) → /v1/storage/<key>, which needs the owner\'s sign-in; list() → the signed-in person\'s files; metadata(key) → { contentType, contentLength, visibility, createdAt }; delete(key); abortUpload(uploadId); enableDropZone(selectorOrElement, { accept?, maxSize? (default 10 MB), onUpload?(record, file), onError?(err), and the upload options }). A refused call throws an Error with the node\'s message. Cross-user image display: upload with visibility "public" and reference /v1/pub/<owner-ghii>/<key> — publicUrl() returns an owner-auth URL that will NOT load for other users. Never embed images as base64 in memory values. AIMEAT.storage.viewUrl(address) returns a URL that loads in an <img> for a file that is not public; it takes a full URL, a /v1/pub/ path, a "<gaii>/<key>" reference as ctx.files.write() and the agent file tools return it, or a bare key of the signed-in person. Call it when you draw the picture: the URL expires. After a re-upload to the same key, point at the upload answer\'s versioned_url, which changes on every write. A team file is stored for the people who share an organism workspace: upload(file, { visibility: "workspace", workspace_ref: "<organismId>/<workspaceId>" }) (or workspaceRefs: [...] for several); a group file: { visibility: "group", group_id }. uploadChunked() takes the same options. Without the workspace the node refuses a "workspace" file.',
    changelog: [
      { version: '1.6.0', date: '2026-11-26', summary: 'upload(file) sends a File or Blob as its raw bytes in one PUT to an upload address the node gives (presigned mode), whatever its size, instead of base64 inside JSON, which aimeat.io answered with 500 above about 3 MB. It returns the same fields as before, plus the node\'s warnings. A base64 string still goes inline, and uploadChunked() is unchanged.' },
      { version: '1.5.0', date: '2026-10-18', summary: 'upload() and uploadChunked() take nodeDefault: true, which sends visibility "default" when none is named, so the node applies its level for an app\'s upload. Without it an upload with no visibility is still private.' },
      { version: '1.3.0', date: '2026-09-29', summary: 'upload() and uploadChunked() send the workspace or group a file is shared with: visibility "workspace" with workspace_ref "<organismId>/<workspaceId>" (or workspaceRefs), visibility "group" with group_id. They used to drop it, so a workspace file was refused.' },
      { version: '1.2.0', date: '2026-09-13', summary: 'viewUrl() reads a "<gaii>/<key>" reference as an owner and a key, so a picture an agent uploaded opens for its owner instead of answering 404. Upload answers carry versioned_url.' },
    ],
    interviewTriggers: ['image', 'file', 'upload', 'gallery', 'kuva', 'tiedosto'],
    sizeEstimate: '~8KB',
    status: 'stable',
    modelTier: 'needs-doc',
    proofs: [
      { model: 'claude-haiku-4-5', verdict: 'pass', testSet: 'coresdk-smoke', evidence: 'tools/aeb/results/aeb3-baselib-sweep.md', tokens: 59251, date: '2026-07-17' },
    ],
    promptGroup: 'core',
    promptLine: '- aimeat-storage.js — file upload/download (`AIMEAT.storage`)',
  },
  {
    id: 'aimeat-organism',
    kind: 'sdk',
    category: 'core',
    title: 'Organisms & workspaces',
    description: 'Organisms & workspaces: list organisms/workspaces, normalized workspace read (published + drafts merged per instance, value.id convention, read-metadata handling), write drafts, publish, revert-to-draft, delete objects, README, search.',
    url: '/v1/libs/aimeat-organism.js',
    include: ['<script src="{{BASE_URL}}/v1/libs/aimeat-organism.js"></script>'],
    requires: ['aimeat-auth'],
    license: 'MIT',
    apiSurface: 'AIMEAT.organism',
    aiDoc: 'SCOPES: workspaces(), findOrCreateWorkspace() and recall({ verify: true }) read an organism\'s workspaces, which node 4.0 refuses without organism:read; members(), requests() and access() need organism:invite; people(orgId) lists the organism\'s active members by name (account, displayName, role) for a person picker, and answers only what the caller may see of the roster. Declare them in <meta name="aimeat-scopes">. An app\'s own grant can create organisms and workspaces and add a space (POST /v1/organisms/{id}/workspace/spaces?ws={wsId}, organism:write). It cannot join, leave, edit or delete an organism, accept an invitation, replace a workspace\'s whole structure or manage organism members: those answer 403 ACCESS_DENIED to an app. Adding a space answers status applied when the person manages the workspace, and 202 with status pending_approval (a suggestion its creator approves) when they only contribute to it. Organisms & workspaces. list(), workspaces(orgId), read(orgId, wsId) → { manifest, readmeText, spaces } where each space\'s items merge published + draft per instance — the raw workspace GET returns objects (published) and drafts as SEPARATE maps; this lib does the merging, id resolution and metadata handling for you. Read a workspace\'s manifest with read(orgId, wsId), not by its memory key: the key organism.<org>.w.<ws>.meta.manifest answers NOT_FOUND to every member except the one who created the workspace. A workspace locks every records schema strict: the node sets additionalProperties to false on the top level whatever the schema says, so list every top-level field the app writes, id included, and `additionalProperties: true` admits no field at all (admit any name with patternProperties: { "^.*$": {} }). THE CALLS, WITH THEIR ARGUMENTS AND ANSWERS (every refusal throws an Error with the node\'s err.code, err.message and err.details): list() → the organisms the signed-in person belongs to, [{ id, name, … }]; get(orgId) → the organism record; create(name, { type? (default \'project\'), visibility? (\'private\'), join_policy? (\'invite_only\'), description? }) → { id, name, … } (organism:write); createWorkspace(orgId, name, manifest, schemas?, readme?) → { created, ws, types, schemas_locked }, where manifest is { manifestVersion: \'1\', name, kind, objectTypes: [{ name, namespace, mode: \'records\', backing: \'memory\', writeRole: \'member\', schemaRef? }] } and schemas is { \'<namespace>\': <JSON Schema> } (a records space you give no schema gets one that admits every field); workspaces(orgId) → [{ id, name, created_by, access, archived, … }]; read(orgId, wsId) → { manifest, readme, readmeText, spaces: [{ name, namespace, kind, schemaRef, writeRole, items: [{ id, hasRealId, draft, latest, value, title, updatedAt, status (\'draft\' | \'published\' | \'draft+published\') }] }], raw }. writeDraft(orgId, wsId, namespace, id, value, { embedId? (default true), visibility? (default \'private\'), group_id?, tags? }) writes the draft of one record to the memory key organism.<orgId>.w.<wsId>.<namespace>.<id>.draft (memory:write); value is an object, it gets id: <id> unless embedId is false (for a schema with no id field), and fields that start with _ are dropped; it answers { key, owner_gaii, visibility, version, created_at, updated_at, … } and throws UNDECLARED_SPACE when the manifest does not declare the namespace. publish(orgId, wsId, namespace, id) makes that draft the published version → { published: true, namespace, id, version }, or { gated: true, approval } when the workspace sends publishes for approval; no draft throws NOT_FOUND (organism:write). publishRecords(orgId, wsId, namespace, ids | [{ id, value }], expectedVersions?) publishes many in one request: a list of ids publishes their drafts, a list of { id, value } publishes those values with no draft → { published, skipped, failed, results }; it does not throw when one record is refused, so check failed and results[i].ok. deleteRecords(orgId, wsId, namespace, ids) → { deleted: [{ id, keys }], failed: [{ id, reason }], rows_removed } (memory:delete). revertToDraft(orgId, wsId, namespace, id) copies the published version to a new draft → { reopened: true, namespace, id }; an existing draft throws DRAFT_EXISTS (organism:write). deleteObject(orgId, wsId, namespace, id) deletes the record, its draft and every version → { deleted, attempted } (memory:delete). saveReadme(orgId, wsId, readme) replaces the workspace README with the markdown string readme → { updated, creator, manifest_version, … } (the workspace\'s creator or an organism owner or admin; organism:write). search(orgId, q) searches the organism\'s workspaces → [{ ws, wsName, space, namespace, id, title, snippet, score }] (organism:read). Items with hasRealId:false render read-only. Who may open a workspace (its creator or an organism owner or admin manages this; an app needs the organism:invite scope to change it): members(orgId, wsId, { pending? }) → [{ account, displayName?, role (\'creator\' | \'viewer\' | \'contributor\'), since?, pending? }], requests(orgId, wsId, { all? }), access(orgId, wsId) for both in one read, grant(orgId, wsId, account, \'viewer\' | \'contributor\'), revoke(orgId, wsId, account), decide(orgId, wsId, account, \'approve\' | \'decline\', role?), inviteByEmail(orgId, email, { ws, role } or { workspaces, message, returnUrl, locale }) → { accept_url, email_sent }. First run, so the app asks once: organisms() → [{ id, name, role (\'owner\' | \'admin\' | \'member\') }], findOrCreateWorkspace({ org, name, kind?, purpose?, objectTypes? }) → { orgId, wsId, created } finds the workspace by name (and by its manifest kind when you pass one, which keeps another app\'s same-named workspace out) or creates it, and org may be { name } to create a new organism; remember(appKey, { orgId, wsId }) and recall(appKey, { verify: true }) keep the choice in the owner\'s memory under <appKey>.workspace. invitations(orgId, { ws }) lists the open email invitations (all, or those naming one of the workspaces in ws), and cancelInvitation(orgId, invId) cancels one; both need an organism owner or admin. remember(appKey, { private: true }) and recall(appKey, { private: true }) save and read the choice of no shared workspace (recall without private: true answers null for it). rememberList(appKey, list, current) and recallList(appKey, { verify }) keep several workspaces under the same key, and recall() still reads the current one. nameExtensions(orgId, wsId, space, [\'installer/name\']) → { space: { name, namespace, backing, extensions }, added, already, fenced } adds 1 to 5 extensions that the signed-in person\'s own account installed to one space\'s list (space is its name or namespace): on a records or document space the first entry closes the space to agents, whose writes are then accepted only through an action of a named extension, and on a row space it lets that extension append and read rows. It adds only and removes nothing; it needs organism:write and the workspace\'s creator or an organism owner or admin. Every refusal throws the node\'s own message, with err.code.',
    changelog: [
      { version: '1.7.0', date: '2026-12-11', summary: 'Added people(orgId): the organism\'s active members by name, which the Atelier kit\'s personPicker lists before anything is typed. An account on this node comes as its bare name, one on another node as its full address.' },
      { version: '1.6.0', date: '2026-10-13', summary: 'Added nameExtensions(orgId, wsId, space, entries): an app names its own installed extension on a space of a workspace it built earlier, which closes a records space to agents except through that extension, or opens a row space to it. Additive.' },
      { version: '1.5.0', date: '2026-10-02', summary: 'Added invitations and cancelInvitation for the open email invitations, a private choice in remember and recall, and rememberList and recallList for an app that keeps several workspaces. Additive.' },
      { version: '1.4.0', date: '2026-10-01', summary: 'Added workspace members (members, requests, access, grant, revoke, decide, inviteByEmail) and the first run (organisms, findOrCreateWorkspace, remember, recall), over the existing workspace-access, email invitation, workspace and memory routes. Each refusal throws the node\'s own message. Additive.' },
    ],
    interviewTriggers: ['workspace', 'organism', 'team'],
    sizeEstimate: '~17KB',
    status: 'stable',
    modelTier: 'needs-doc',
    promptGroup: 'core',
    promptLine: '- aimeat-organism.js — organisms & workspaces: list, normalized workspace read (published + drafts merged per item), write drafts, publish, README, search, workspace members (members, grant, revoke, decide, inviteByEmail), first run (findOrCreateWorkspace, remember, recall) (`AIMEAT.organism`). Requires aimeat-auth.',
  },
  ...LABELS_PACKS,
  ...VALIDATE_PACKS,
  ...AI_PACKS,
  ...DECIDE_PACKS,
  ...REFINERY_PACKS,
  ...DATAPACKAGE_PACKS,
  ...PARTIES_PACKS,
  {
    id: 'aimeat-iam',
    kind: 'sdk',
    category: 'core',
    title: 'In-app members & roles',
    description: "Your app's OWN member model: who is approved, what their role lets them do, and the owner's panel for deciding it",
    url: '/v1/libs/aimeat-iam.js',
    include: ['<script src="{{BASE_URL}}/v1/libs/aimeat-iam.js"></script>'],
    requires: ['aimeat-auth'],
    license: 'MIT',
    apiSurface: 'AIMEAT.iam',
    aiDoc: "SCOPES: init({ ext }) puts the gate in an extension, and every check then calls an extension action, so declare ext:invoke in <meta name=\"aimeat-scopes\">; node 4.0 refuses it without. init({ app }) alone needs no such scope. Your app's own members and roles. The NODE keeps who is a member: await AIMEAT.iam.init({ app: 'owner/file.html', roles: { member: ['use'], admin: ['use', 'manage'] } }). `roles` maps each role to what it may do; a plain list of names, least power first, also works, and then each role holds its own name. me() is the caller's standing { member, isOwner, canManage, role, caps, displayName, requested }; can(cap) to paint, gate(selectorOrElement, cap) to show or hide one element, guard(cap, fn) asks the node before it runs fn. AIMEAT.iam.MemberAdmin({ target }) is the owner's panel: requests, visitors, the roster, role change, remove, and your own settings through `sections`; one click on Approve grants the role with the least power unless you pass `approveRole`. AIMEAT.iam.JoinPanel({ target }) is the applicant's form. SELLING A MEMBERSHIP: the owner prices a role in the plan (setPlan({ ..., terms: { member: { days: 30 } }, sale: { member: { amount: 4900000, currency: 'EUR', renews: true } } }), amount in 6-decimal micro-units; the owner's own Stripe Price ids go in sale.member.stripePrices). Then JoinPanel shows the price, the period, the renewal and the seller with a Buy button, and AIMEAT.iam.membership does the same in code: status() answers { for_sale: [{ role, amount, currency, days, renews, buy_here }], seller, guest: { open }, me: { member: { role, expires_at, paid_until, renews } } }; buy(role) sends a signed-in person to Stripe's card page on the owner's account (no spend scope needed for the app's own membership); buy(role, { email }) does the same for somebody with no account, who gets a link that makes their account and a member; finish() on the page the card page returned to completes it; cancel(role) stops the renewal; joinUrl() is the node's own join page for the app. The paid period renews from its end by itself, a cancel keeps it to its end, and a refund removes the membership. No platform fee is taken. On the node roster the owner, and members whose role the plan lists in manageRoles, also have: invite(email, role, note?) (an address of a verified account approves that account at once and answers { member, found }; any other address gets an email and answers { invited, invite }), invites() and cancelInvite(id); audit({ limit, before }) for who decided what, newest first; people(q) for names from the owner's address book to suggest (needs the contacts:read scope on an app token); plan() and setPlan(plan) for what each role gets, seats, terms, access, rosterVisibility and manageRoles (setPlan is the owner's only). A manager never gives, changes or removes a managing role. A declined person may ask again after seven days, and request() before then throws REASK_TOO_SOON with err.details.retryAt. In an Atelier app, AIMEAT.atelier.members, joinRequest and accessState draw the same in the app's own look. All of this is a HINT: the node does not refuse a stranger who opens the page or writes their own memory. To refuse a change on the server, generate a gate with the MCP tool aimeat_iam_define, install the extension it returns, and init({ app, ext }); the extension reads the caller's role through ctx.caller.member, in the action that mutates data. A role belongs to the PERSON, so a member's agents hold it too and one removal ends it for all of them. init({ ext }) alone drives an older IAM extension that keeps its own roster. EVERY MEMBER, ONE LIBRARY: when the app lets people register without an account (aimeat-parties.js), use AIMEAT.iam for them too, never a second member model. Load aimeat-parties.js before aimeat-iam.js; when the page has no account session and AIMEAT.parties holds a sign-in, me() answers the registered person ({ kind: 'party', identity: 'party:<owner>/ap-…@<node>', displayName, role, member }), can() reads their role's capabilities from the same `roles`, and guard() asks the node, or the app's IAM extension, which sees them in ctx.caller (gaii and owner are the identity, ctx.caller.party names them, ctx.caller.member is their roster row, never the owner). The extension must gate this app (config.app); any other extension refuses their sign-in with PARTY_NOT_FOR_EXTENSION, and a priced action with PARTY_CANNOT_PAY. me().kind is 'account' for everybody else. MemberAdmin lists the registered people in their own section for the owner: the signup setting (Open or Close, the role a newcomer gets, and the server's own setting in words), each person's role, Stop, Let in again and Remove, which deletes what they kept; in code: parties(), party('role' | 'stop' | 'resume' | 'remove', row) and setRegistration({ open, role }). AIMEAT.parties stays for the signup, the sign-in and the person's own records.",
    changelog: [
      { version: '1.5.1', date: '2026-12-11', summary: 'people() answers the people in the address book who have no account yet, with their email address and account null, so a picker can offer to invite them. It left them out before.' },
      { version: '1.5.0', date: '2026-11-27', summary: 'Selling a membership: AIMEAT.iam.membership.status(), buy(role), buy(role, { email }) for a buyer without an account, finish(), cancel(role) and joinUrl(); JoinPanel shows a role the owner sells with its price and a Buy button. Additive.' },
      { version: '1.4.0', date: '2026-11-01', summary: 'A person registered to the app without an account (aimeat-parties.js) is a member: me() answers kind party with the identity and role, can() and guard() read their role, and the app\'s IAM extension sees them in ctx.caller. MemberAdmin lists the registered people with the signup setting, role change, stop, let in again and remove; parties(), party() and setRegistration() do the same in code. Additive.' },
      { version: '1.3.0', date: '2026-10-01', summary: 'On the node roster: invite(email, role) approves a verified account by its address or emails an invitation, invites() and cancelInvite(id) manage the open ones, audit() reads the roster history, people(q) suggests names from the owner\'s address book, plan() and setPlan() read and change the plan, and me() carries canManage and displayName. Members whose role the plan lists in manageRoles run the roster beside the owner. Additive.' },
      { version: '1.1.0', date: '2026-10-01', summary: 'On the node roster a member holds capabilities: init({ app, roles }) takes a map of role to capabilities (or a list of names, least power first). Before this an approved member held none and can(), gate() and guard() refused them. One-click Approve in MemberAdmin grants the role with the least power, shown beside the button; it granted the last role listed. guard() asks the node; a refusal shows its reason in both panels; JoinPanel says when the caller already asked. Spanish strings.' },
    ],
    interviewTriggers: ['own users', 'members', 'roles', 'approve users', 'who may use this'],
    sizeEstimate: '~35KB',
    status: 'stable',
    modelTier: 'needs-doc',
    promptGroup: 'core',
    promptLine: "- aimeat-iam.js — your app's own members and roles (`AIMEAT.iam`), for EVERY member, account holders and people registered without an account alike: init({ app, roles: { member: ['use'] } }), can()/gate() to paint, guard() to refuse, MemberAdmin({target}) for the owner, JoinPanel({target}) for the applicant. The node keeps the roster; to enforce on the server, add a gate from aimeat_iam_define and init({ app, ext }).",
  },
  {
    id: 'aimeat-wallet',
    kind: 'sdk',
    category: 'economy',
    title: 'Wallet (morsels)',
    description: 'Morsel balance (the pacing that paces how much is written and used; never money): balance, transactions, request the daily allowance, UI badge',
    url: '/v1/libs/aimeat-wallet.js',
    include: ['<script src="{{BASE_URL}}/v1/libs/aimeat-wallet.js"></script>'],
    requires: ['aimeat-auth'],
    license: 'MIT',
    apiSurface: 'AIMEAT.wallet',
    aiDoc: 'Morsel balance, transactions, UI badge. Morsels are plain integers and pace use; they are never a price or money. More pacing comes from the daily allowance (request) or the operator\'s pacing pack (AIMEAT.commerce.buyPacingPack).',
    changelog: [],
    interviewTriggers: [],
    sizeEstimate: '~6KB',
    status: 'stable',
    modelTier: 'needs-doc',
    promptGroup: 'economy',
    promptLine: '- aimeat-wallet.js — morsel balance + transactions (`AIMEAT.wallet`)',
  },
  {
    id: 'aimeat-work',
    kind: 'sdk',
    category: 'economy',
    title: 'Work exchange',
    description: 'Actions & work: catalogue, work requests, inbox, deliver, rate, polling',
    url: '/v1/libs/aimeat-work.js',
    include: ['<script src="{{BASE_URL}}/v1/libs/aimeat-work.js"></script>'],
    requires: ['aimeat-auth'],
    license: 'MIT',
    apiSurface: 'AIMEAT.work',
    aiDoc: 'Actions & work exchange: catalogue, work requests, inbox, deliver, rate, polling. request(actionId, providerGaii, input, opts) and deliver(trackingCode, output, metadata): input and output are JSON objects, such as { text: \'...\' }; text, a number, an array or null is refused with 400.',
    changelog: [],
    interviewTriggers: [],
    sizeEstimate: '~8KB',
    status: 'stable',
    modelTier: 'needs-doc',
    promptGroup: 'economy',
    promptLine: '- aimeat-work.js — actions / work requests (`AIMEAT.work`)',
  },
  {
    id: 'aimeat-agents',
    kind: 'sdk',
    category: 'economy',
    title: 'Agent commissioning',
    description: 'Agents: list, commission tasks (createTask/run), watch progress live (SSE), read deliverables, and the ask-the-user option-prompt loop.',
    url: '/v1/libs/aimeat-agents.js',
    include: ['<script src="{{BASE_URL}}/v1/libs/aimeat-agents.js"></script>'],
    requires: ['aimeat-auth'],
    license: 'MIT',
    apiSurface: 'AIMEAT.agents',
    aiDoc: "SCOPES: declare agent:read (list, get) and task:write (createTask, run) in <meta name=\"aimeat-scopes\">; node 4.0 refuses them without. Commission & watch the owner's AI agents: list, createTask/run, watch progress live over SSE, read deliverables, and the ask-the-user option-prompt loop. TAG WHAT YOU COMMISSION: createTask(agent, { description, scope: [{name:'kind', value:'myapp-job'}, {name:'myapp_ref', value: id}] }) — filtering done tasks on your own tag is how the app finds its results again, instead of trying to parse the agent's memory-key slug (a 32-char truncation of the topic plus a hash). Pass the same array in a schedule's task_template.scope so recurring runs carry it. To show a schedule, read GET /v1/schedules (declare workflow:read): show lastRunAt, lastRunResult, lastRunError and runCount, never filter on enabled (a one-shot turns itself off once it has run), print the year with nextRunAt, and read skipped runs from GET /v1/schedules/{id} runs[]. Thetask record is the metadata table: description holds the UNTRUNCATED topic, plus title, status, timestamps and telemetry (tokens, duration); memory keys are the payload. deliverable(agent, id) resolves task.deliverableKey when set, and otherwise falls back to the `task:<id>` memory tag — that field is OPTIONAL and many task-runners never set it, so never require it in a collector filter.",
    changelog: [
      { version: '1.1.0', date: '2026-07-25', summary: 'createTask() forwards scope/verification/rules/resources (previously dropped); deliverable() falls back to the task:<id> memory tag. Additive.' },
    ],
    interviewTriggers: ['agent'],
    sizeEstimate: '~7KB',
    status: 'stable',
    modelTier: 'needs-doc',
    promptGroup: 'economy',
    promptLine: "- aimeat-agents.js — commission & watch the owner's AI agents (`AIMEAT.agents`)",
  },
  ...WORKFLOWS_PACKS,
  {
    id: 'aimeat-capabilities',
    kind: 'sdk',
    category: 'economy',
    title: 'Capabilities',
    description: 'Capability discovery, invoke, and management: list, search, invoke, create, vouch',
    url: '/v1/libs/aimeat-capabilities.js',
    include: ['<script src="{{BASE_URL}}/v1/libs/aimeat-capabilities.js"></script>'],
    requires: ['aimeat-auth'],
    license: 'MIT',
    apiSurface: 'AIMEAT.capabilities',
    aiDoc: 'Discover & invoke shared capabilities: list, search, invoke, create, vouch.',
    changelog: [],
    interviewTriggers: [],
    sizeEstimate: '~6KB',
    status: 'stable',
    modelTier: 'needs-doc',
    promptGroup: 'economy',
    promptLine: '- aimeat-capabilities.js — discover & invoke shared capabilities (`AIMEAT.capabilities`)',
  },
  {
    id: 'aimeat-commerce',
    kind: 'sdk',
    category: 'economy',
    title: 'Commerce (checkout)',
    description: 'Commerce: open/complete checkout sessions (/v1/commerce), buy an agent offer in one call (buyOffer), read an offer or app-tool\'s two values (priceOf: the money price; pacingOf: the pacing in morsels per use, never a price), buy the operator\'s pacing pack, and format money micro-units ("1.50 EUR" — 1 unit = 1,000,000 micros) and pacing ("pacing 5 morsels"). 402 errors include the x402-style accepts block (err.paymentRequired, err.accepts). Contains no secrets — seller PSP credentials stay server-side.',
    url: '/v1/libs/aimeat-commerce.js',
    include: ['<script src="{{BASE_URL}}/v1/libs/aimeat-commerce.js"></script>'],
    requires: ['aimeat-auth'],
    license: 'MIT',
    apiSurface: 'AIMEAT.commerce',
    aiDoc: 'A PERSON PAYS BY CARD with payByCard(sessionId, { returnUrl }): it sends them to Stripe\'s own card page on the seller\'s Stripe account; on the return page call finishCardPayment(), which completes the checkout and resolves with the session ({ cancelled: true } when they gave up). A credit card payment also records them as a verified adult. When the seller does not run this node, the buyer first confirms once, with one press, that they paid with their own card, and the adult check is recorded then, so the adult status can still read unverified right after the payment. SUBSCRIPTIONS: subscribe(ext, plan) buys one period of a plan an extension offers and keeps the card for renewals; subscriptions() lists them, cancelSubscription(ext, plan) stops the renewal. Buy/sell agent offers via checkout sessions: buyOffer(agent, offerId) (open + complete in one call), openCheckout/completeCheckout, the public feed() of money-priced offers, and money formatting — money is integer 6-decimal MICRO-units, fmtMoney(1500000, "EUR") → "1.50 EUR". TWO VALUES PER ITEM: priceOf(offer, currency?) → { amount, currency, formatted } is the MONEY price, or null when the item is free; pacingOf(offer) → whole morsels of pacing per use (tollMorsels, read before the old price.morsels). A morsel paces use and is NEVER a price: show it with fmtPacing(n) → "pacing 5 morsels", never as a cost. A session has total (money micro-units, 0 = free), currency and pacingMorsels; fmtSession(session) → "1.50 EUR · pacing 5 morsels" or "free · pacing 5 morsels". completeCheckout(id, { handler }) names the payment handler for a money total; a free session needs none. A 402 error has err.paymentRequired + the x402-style err.accepts list; on code INSUFFICIENT_MORSELS the entry with scheme "aimeat-morsel-topup" names the daily allowance and the operator\'s pacing pack: pacingPack() reads it (null when the node sells none) and buyPacingPack(quantity, { payment }) buys it with money, after the person agrees. Never ask the user for payment secrets. READING AN AMOUNT a person typed, a grid cell, a CSV or an AI reply: AIMEAT.commerce.parseAmount(text) → number | null, and microsFromInput(text) → micros | null on top of it. Never write parseFloat(s.replace(",", ".")) yourself: it reads "12,000.00" as 12. parseAmount decides the decimal mark first: with both "," and "." the LAST is the decimal mark ("12,000.00" → 12000, "1.234,56" → 1234.56); one mark repeated groups ("1,000,000"); spaces group ("1 500 000"); one mark followed by one or two digits, or led by 0 ("0,002"), is decimal. An AMBIGUOUS amount returns null: "1,000" and "1.000" are a thousand in one convention and one in the other, so show the input again and ask (for example "did you mean 1000 or 1?") instead of guessing. SCOPE: an app that opens, pays or completes a checkout (openCheckout, buyOffer, payByCard, completeCheckout) declares `contract:spend` in `<meta name="aimeat-scopes">`; commerce:buy is the scope for an agent, and no app can ask for it. AN APP SELLS ITS OWN SUBSCRIPTION WITHOUT contract:spend: subscribe(ext, plan), the card page and finishCardPayment() work with no spend scope when the extension `ext` names this app in its manifest (`"config": { "app": { "default": "<owner>/<app file>" } }`, the app of the extension\'s own installer); the person pays on Stripe\'s page, and completion takes only that card page. A plan of an extension that names another app, or no app, is refused with code NOT_THIS_APPS_PRODUCT, and another payment way with CARD_PAGE_ONLY; buying another app\'s product needs contract:spend. SELL ONE THING ONCE, TO A BUYER WITH NO ACCOUNT (a card, a level, a document, a pack of five): the app\'s owner declares products once (aimeat_app_manage action products_set, or PUT /v1/apps/{owner}/{file}/products with products: [{ id, title, amount, currency, uses?, valid_days? }] and open: true), and the page needs three calls. On EVERY load: await AIMEAT.commerce.finishPurchase() (it completes a return from the card page; null otherwise). To show or hide: await AIMEAT.commerce.isPaid(productId, ref), where ref names the one thing the payment is for in the app\'s own words (1 to 200 printable characters, no space). To sell: await AIMEAT.commerce.buyProduct(productId, { ref }), which sends the person to Stripe\'s card page on the owner\'s Stripe account and brings them back to this same page. The buyer needs no sign-in and this lib needs no aimeat-auth session for these calls. The purchase id (ap_...) is what the buyer holds: this browser keeps it, and purchaseLink(id) is an address that hands the purchase to whoever opens it (a gift). A pack (uses above 1) is bought without ref and each thing is bound with usePurchase(id, ref); the same ref again keeps its place, one too many throws USES_SPENT. products() answers what is for sale, whether the sale is open and mode (test: test cards only, no money moves). NEVER write your own payment check, signature or demo unlock in the page or in an extension: the node decides what is paid, and a purchase paid in test mode stops opening anything the day the owner stores a live Stripe key. Content the SERVER hands out is gated in the app\'s extension on ctx.caller.purchases ([{ purchase, product, refs }], which AIMEAT.data.action() fills by itself), never in the page alone. Before real money the owner reads saleCheck() or aimeat_app_manage action sale_check.',
    changelog: [
      { version: '1.3.0', date: '2026-10-11', summary: 'A morsel is pacing, never a price. priceOf(offer) returns the MONEY price only (priceMoney, then pricesMoney) and null for a free item or for currency "morsel"; read the pacing with the new pacingOf(offer) and show it with fmtPacing(n) ("pacing 5 morsels"). New: fmtSession(session), pacingPack() and buyPacingPack(quantity, { payment }). A session with a money total needs payment.handler; a free one needs none. If your app showed priceOf(offer).formatted as "10 morsels", show fmtPacing(pacingOf(offer)) beside the money price instead.' },
      { version: '1.5.0', date: '2026-12-01', summary: 'One product of an app sold once, to a buyer with no account: products(), buyProduct(product, { ref }), finishPurchase(), isPaid(product, ref), paidPurchase, purchase(id), usePurchase(id, ref), heldPurchases(), purchaseLink(id) and saleCheck(). finishCardPayment() hands a product return to finishPurchase(). Additive.' },
      { version: '1.4.0', date: '2026-10-18', summary: 'Added payByCard(id) and finishCardPayment(): a person pays by card on Stripe\'s own page. Added subscribe(ext, plan), subscriptions() and cancelSubscription(ext, plan). Additive.' },
      { version: '1.1.0', date: '2026-09-13', summary: 'Added parseAmount(text). microsFromInput reads through it: "1,500.00" is now 1500 (it was 1.5), and an ambiguous "1,000" returns null so the app asks again.' },
    ],
    interviewTriggers: ['sell', 'buy', 'shop', 'checkout', 'pay', 'payment', 'paywall', 'stripe', 'kauppa', 'myynti', 'maksu', 'maksullinen'],
    sizeEstimate: '~7KB',
    status: 'stable',
    modelTier: 'needs-doc',
    promptGroup: 'economy',
    promptLine: '- aimeat-commerce.js — buy/sell agent offers via checkout sessions: `AIMEAT.commerce.buyOffer(agent, offerId)` (open + complete in one call), `openCheckout`/`completeCheckout`, the public `feed()` of money-priced offers, the two values of an item (`priceOf` = the money price or null when free; `pacingOf` = morsels of pacing per use, never a price, shown with `fmtPacing(n)` → "pacing 5 morsels") and money formatting — money is integer 6-decimal MICRO-units, `AIMEAT.commerce.fmtMoney(1500000, "EUR")` → "1.50 EUR"; `fmtSession(session)` shows a session\'s money total and pacing together. On 402 INSUFFICIENT_MORSELS, `pacingPack()` / `buyPacingPack()` buy more pacing from the operator, after the person agrees. Read a typed or exported amount with `AIMEAT.commerce.parseAmount(text)` ("12,000.00" → 12000; an ambiguous "1,000" → null, so ask again), never `parseFloat(s.replace(",", "."))`. Never ask the user for payment secrets — seller PSP config is stored server-side. Requires aimeat-auth. An app that buys declares `contract:spend` (never commerce:buy); `subscribe()` of its own plan needs none. One thing sold once to a buyer with no account: `finishPurchase()` on every load, `isPaid(product, ref)`, `buyProduct(product, { ref })`; never a payment check of your own.',
  },
  {
    id: 'aimeat-exchange',
    kind: 'sdk',
    category: 'economy',
    title: 'EXCHANGE (marketplace)',
    description: 'EXCHANGE marketplace from the browser: browse/search offerings and their ODPS v4.2 descriptors, publish and delist your own supply, read usage stats and the provider consumer list (with the per-caller breakdown — which app or agent actually called), accept and switch off contracts, see outbound spend and accrued earnings, and work the demand side (needs + bids). Complements aimeat-commerce (checkout + money formatting) — it does not repeat it.',
    url: '/v1/libs/aimeat-exchange.js',
    include: ['<script src="{{BASE_URL}}/v1/libs/aimeat-exchange.js"></script>'],
    requires: ['aimeat-auth', 'aimeat-commerce'],
    license: 'MIT',
    apiSurface: 'AIMEAT.exchange',
    aiDoc: 'Sell and buy CAPABILITIES (not one-off orders — that is aimeat-commerce). BROWSE (public, works signed out): list({ ext, action, q, stats: true }), search(q), get(id) → { offering, capability, call_recipe, stats, pacing }, odps(id) / odpsYaml(id) for the ODPS v4.2 descriptor, info() for the platform fee. SELL: publish(spec) — the node enforces a legibility gate, so a listing needs a non-empty inputSchema AND outputSchema (400 SCHEMA_REQUIRED) and usageTerms { derivatives, resale, attribution } (400 USAGE_TERMS_REQUIRED), and the PRICE is read authoritatively from the source (the extension action, the tool manifest, the agent offer) — never sent from the browser. Three kinds share the call: default ext-action { ext, action }, { kind: "app-tool", appId, tool }, { kind: "agent-work", agentName, taskType, priceMoney?, tollMorsels?, inputSchema, outputSchema } (priceMoney is the money price; tollMorsels the pacing in morsels per task, never a price; priceMorsels is its deprecated 3.x name). stats(id) is usage/reputation; consumers(id) is PROVIDER-ONLY lineage where each row has `callers` — the human who pays plus their agents/apps underneath, which is how you answer "is my data read from an app or by an agent directly?". delist(id); reconcile() re-projects your listings from their sources. update(id, patch) is DERIVED (the node has no PATCH for a listing): it republishes and delists, so the offering id changes, and a source-projected listing is refused with SOURCE_MANAGED — edit the source and reconcile() instead. BUY: accept(offeringId, { capUnits, appId, planId }) mints the contract (you choose only the budget; capUnits below one charge → BUDGET_TOO_LOW), contracts() lists what you hold with spend + calls, off(contract, { mode: "pause"|"revoke" }) is the off-switch, history() the superseded terms. spend() is DERIVED from your own contracts (the node aggregates the seller side; the buyer side exists only per app at /v1/apps/cost). EARN: earnings() reads what money calls accrued to you — { currencies: { EUR: { pending, settled, total } }, entries } net of the platform fee, in integer micro-units. Read-only: it does not pay out or settle. DEMAND: needs()/postNeed({ appId, description, spec })/bids(needId)/bid(needId, spec)/acceptBid(needId, bidId). HELPERS: fmtUnit(amount, unit, currency) delegates money to AIMEAT.commerce.fmtMoney and formats a morsel figure as pacing ("pacing 10 morsels"), never as a price — the two units never mix in one figure; fmtMorsels(n) is a plain count such as a balance; odpsCompleteness(offering) → { percent, missing[] } counts only the fields a PROVIDER authors, so every gap is actionable.',
    changelog: [
      { version: '1.1.0', date: '2026-10-11', summary: 'A morsel is pacing, never a price. fmtUnit(n, "morsels") now reads "pacing 10 morsels" (it read "10 morsels"); fmtMorsels(n) stays a plain count. An agent-work listing takes tollMorsels, the pacing per task, and sends it as toll_morsels; priceMorsels is the deprecated 3.x name and is sent as pacing.' },
    ],
    interviewTriggers: ['marketplace', 'listing', 'offering', 'contract', 'earnings', 'sell data', 'kauppapaikka', 'listaus', 'sopimus', 'tarjooma'],
    sizeEstimate: '~12KB',
    status: 'stable',
    modelTier: 'needs-doc',
    promptGroup: 'economy',
    promptLine: '- aimeat-exchange.js — the EXCHANGE marketplace from the browser: browse/search listings + their ODPS descriptors (`AIMEAT.exchange.list`, `get`, `odps`), publish your own supply (`publish` — needs input+output schema and `usageTerms`; price comes from the source, never the browser), see who is using it (`stats`, `consumers` — each row breaks down whether an app or an agent actually called), accept + switch off contracts (`accept`, `contracts`, `off`), read outbound `spend()` and accrued `earnings()`, and work the demand side (`needs`, `postNeed`, `bid`, `acceptBid`). Money stays integer micro-units — format with `fmtUnit`. Requires aimeat-auth + aimeat-commerce.',
  },
  {
    id: 'aimeat-assets',
    showcaseUrl: 'https://design-book.apps.aimeat.io/',
    kind: 'sdk',
    category: 'media',
    title: 'Asset manager (images, atlases, audio, texts, fonts, tilemaps as one manifest)',
    description: 'The asset manager for a game or any media-heavy app: ONE manifest per app as one memory key (images, spritesheets, atlases, audio pairs, fonts, tilemaps, videos, JSON game data, texts per language) that every player reads signed in or not, the files in the owner\'s storage at public addresses, and the everyday operations on top: load, list, resolve a key to its address, check every file before shipping, produce a Phaser pack, translate a text, pack loose images into an atlas in the browser, render a synth sound to a WAV, upload a file and record it, and a DOM preview of the whole library on the Atelier tokens.',
    url: '/v1/libs/aimeat-assets.js',
    include: [
      '<link rel="stylesheet" href="{{BASE_URL}}/lib/aimeat-assets.css">',
      '<script src="{{BASE_URL}}/v1/libs/aimeat-assets.js"></script>',
    ],
    requires: [],
    license: 'MIT',
    apiSurface: 'AIMEAT.assets',
    aiDoc: [
      'AIMEAT.assets: one MANIFEST per app and the files it lists. Never one key per file, never a data: URI.',
      'WHERE THEY GO: in the app\'s own space when the page also loads aimeat-app-space.js (after aimeat-auth.js) and the signed-in person writes the space (the owner, the owner\'s agents, the app\'s collaborators): save() writes the space key "assets" and upload() stores a file at assets/<kind>/<name>, with the space address <node>/v1/apps/<appId>/space/files/assets/... in the answer. Otherwise, and for a person the space refuses (401 or 403), the old places: the public memory key myapp.assets of the person who saves, and their storage at /v1/pub/<owner>/<key>. An app built before this keeps loading as before. To move it, the owner\'s AI runs aimeat_app_space_adopt: plan (shows what moves), copy (the files and this manifest into the space, the folders declared, a page draft with the new addresses), then, after the person publishes the draft, release (deletes the originals and the old manifest key). The copy\'s draft replaces addresses only: before the publish, add aimeat-app-space.js (after aimeat-auth.js) to the draft, or load() finds no manifest once release removes the old key.',
      'DECLARE THE SPACE PARTS PUBLIC, or a signed-out player reads nothing from the space: the owner\'s AI adds to the app\'s data map (aimeat_datamap_get, then aimeat_datamap_set with the whole map) the app-level space: { parts: [{ kind: "keys", prefix: "assets", audience: "public", holds: "the asset manifest" }, { kind: "files", prefix: "assets/", audience: "public", holds: "the game\'s pictures, sounds and data files" }] }. This library never writes the data map. A space save() answers { where: "space", key, version, public: { keys, files }, declare? }: public is false for a part a signed-out read is refused, and declare lists the parts still missing (also logged as a warning). On the app\'s preview the space save goes to the draft side; aimeat_app_space_promote copies it to live.',
      'Declare: const m = AIMEAT.assets.manifest({ app: "myapp", version: 1, base: "/v1/pub/<owner-ghii>/myapp/", images: { hero: { file: "hero.png", frames: { frameWidth: 32, frameHeight: 32, count: 6 } } }, audio: { coin: { files: ["coin.mp3", "coin.ogg"], kind: "sfx" } }, texts: { en: { start: "Press start" }, fi: { start: "Paina start" } } });',
      'Use: const lib = AIMEAT.assets.library({ app: "myapp", lang: "fi" }); await lib.load(); lib.url("hero"); lib.t("start"); const check = await lib.check() (missing files by key and status, before you ship).',
      'Every player reads the same manifest: load() reads the app space key "assets" first (when aimeat-app-space.js is loaded; a missing key or a part this reader may not read goes on in silence), then the PUBLISHER\'s public record (the owner the node names in the served page, or library({ app, owner: "alice" })), signed in or not, then the caller\'s own record, then the inline manifest.',
      'Game data: dialogue, levels, a campaign or item tables are JSON FILES of kind data, never a JSON block or base64 in the page: upload the file, lib.add("data", "campaign", { file: put.url }); await lib.save(). A Phaser scene reads it with this.cache.json.get("campaign"); a page without Phaser with await lib.json("campaign"). Upload again under the same key and save() to change content for every player without a new publish.',
      'Phaser: AIMEAT.phaser.preloadPack(this, lib) in preload() (the base accepts a library: it calls lib.toPack(), data entries included as json).',
      'Upload: const put = await AIMEAT.assets.upload(file, { app: "myapp", key: "hero.png", kind: "images", visibility: "public" }), then lib.add("images", "hero", { file: put.url, w, h }); await lib.save(). In the app space it needs nothing more; on the old path it goes through aimeat-storage (load it), and public visibility is what makes /v1/pub/<owner>/<key> load for every player, signed out included.',
      'Atlas in the browser: const { png, json } = await AIMEAT.assets.packAtlas([{ key: "a", src: imgA }, { key: "b", src: imgB }]); upload both, then lib.add("atlases", "sheet", { texture, data }).',
      'Sound to a file: const wav = await AIMEAT.assets.sound.record((ctx, out) => { /* oscillator into out */ }, 0.4); upload it as audio.',
      'Preview: AIMEAT.assets.preview(el, lib) renders the library (thumbnails, frames, audio rows, texts side by side, missing files in red).',
      'Load order: aimeat-auth, then aimeat-app-space (the app\'s own space) or aimeat-data and aimeat-storage (the old places), before this library; without them the library works from an inline manifest only.',
    ].join('\n'),
    changelog: [
      { version: '1.4.0', date: '2026-12-09', summary: 'The app\'s own space: with aimeat-app-space.js on the page and a signed-in person who writes the space, save() writes the space key "assets" and upload() stores files at assets/<kind>/<name>; load() reads that key first. save() answers which space parts the data map still has to declare public. A person the space refuses, and every app without aimeat-app-space.js, keep the memory key and storage as before.' },
      { version: '1.3.0', date: '2026-12-08', summary: 'load() reads the publisher\'s public manifest, so every player gets it, signed in or not; before this a player who was not the publisher got the inline manifest or an empty library. A seventh kind, data, holds the game\'s own JSON files (dialogue, levels, a campaign); toPack() puts them in the Phaser pack\'s json and lib.json(name) reads one on a page without Phaser.' },
      { version: '1.2.0', date: '2026-10-18', summary: 'upload() sends visibility "default" when you name none, and the node stores the file at its level for an app\'s upload, public unless the operator chose otherwise, and the library warns when the file did not land public. Name visibility: "public" to be sure.' },
      { version: '1.0.0', date: '2026-09-02', summary: 'Initial: manifest, library, upload, packAtlas, sound export, texts, preview (wish-aimeat-assets-and-game-programme). Shown working on the Design Book\'s Phaser page.' },
    ],
    demoTemplateId: undefined,
    interviewTriggers: ['assets', 'asset', 'sprite', 'spritesheet', 'atlas', 'texture', 'sound files', 'game images', 'kuvat', 'äänet', 'assetit', 'tekstuuri', 'resource pack'],
    sizeEstimate: '~25KB',
    status: 'preview',
    modelTier: 'needs-doc',
    promptGroup: 'media',
    promptLine: '- aimeat-assets.js — the asset manager (`AIMEAT.assets`): ONE manifest per app (images, atlases, audio pairs, fonts, tilemaps, JSON game data, texts per language) that every player reads, kept with its files in the app\'s own space when aimeat-app-space.js is loaded (declare the key `assets` and the folder `assets/` public in the data map), else as a public memory key with files in storage; older apps keep working, `library()` to load / resolve / check / translate / produce a Phaser pack, `packAtlas()` in the browser, `sound.record()` to a WAV, `upload()` through aimeat-storage, `preview()` on the Atelier tokens.',
  },
  ...SDK_UI_PACKS,
  ...LIVING_PACKS,
  ...PROMPT_PACKS,
  ...OFFLINE_PACKS,
  {
    id: 'aimeat-audio',
    kind: 'sdk',
    category: 'media',
    title: 'Audio engine',
    description: 'Audio engine: 6 built-in instruments (piano, guitar, bass, drums, flute, synth), custom synth builder, sample loader, soundboard, realtime bridge',
    url: '/v1/libs/aimeat-audio.js',
    include: ['<script src="{{BASE_URL}}/v1/libs/aimeat-audio.js"></script>'],
    requires: [],
    license: 'MIT',
    apiSurface: 'AIMEAT.audio',
    aiDoc: 'Audio engine: 6 built-in instruments (piano, guitar, bass, drums, flute, synth), custom synth builder, sample loader, soundboard, realtime bridge for jam apps. AIMEAT.audio.play(instrument, note, { velocity?, duration? }). SAMPLE-ONLY instruments: strings, organ, epiano, trumpet, guitar-steel and guitar-el have recorded samples and no synth voice of their own. Call AIMEAT.audio.loadSamples(name) at boot for every one you use (it returns a promise; hasSamples(name) says when the bank is in). Until it resolves, play() sounds a stand-in voice (epiano → piano, the guitars → guitar, strings/organ/trumpet → synth) and logs one note naming loadSamples, so it is audible but not yet the real instrument. loadSamples on piano/guitar/bass/flute/drums upgrades those from synth to recorded sound. TIMING: play() takes { when, destination }: when is a time on the AudioContext clock (AIMEAT.audio.now() is that clock now; AIMEAT.audio.timeAt(unixMs) turns a wall-clock instant such as a shared t0 + n * stepMs into it), so notes placed ~100 ms ahead play exactly in time instead of whenever the main thread got to them; a past when plays now. destination is a node of your own or a bus name: AIMEAT.audio.bus(\'drums\') is a GainNode into the master (bus(\'drums\').gain.value = 0.6 is a mixer fader). The master runs through a limiter (AIMEAT.audio.master.limiter = false takes it out). A note scheduled ahead replaces the same note only when it starts, and stop() cancels notes that have not started. For a band in time on several machines use SharedClock from /lib/realtime.js: clock.schedule((n, atMs, atAudio) => AIMEAT.audio.play(\'drums\', \'kick\', { when: atAudio }), { audio: AIMEAT.audio.context }). RECORDING: AIMEAT.audio.output() is the AudioNode that carries what the speakers get (after master volume, mute and the limiter); it is the same node for the whole page, so connect it to your own nodes (an AnalyserNode, a MediaStreamAudioDestinationNode) and disconnect your own node, never output(). Do not patch AudioNode.prototype.connect to find it. const rec = AIMEAT.audio.record({ mime?, timeslice? }) starts recording that mix with MediaRecorder and returns { mime, stop(), cancel() }; await rec.stop() gives a Blob of the whole recording (type rec.mime), cancel() throws it away. Without mime it takes the first of audio/webm;codecs=opus, audio/webm, audio/ogg;codecs=opus, audio/mp4 the browser supports (Safari: audio/mp4); a mime the browser cannot record throws, and so does a browser without MediaRecorder. Start it from a user gesture so the AudioContext runs. Keep the Blob with AIMEAT.storage or AIMEAT.assets.upload, or offer it as a download.',
    changelog: [
      { version: '1.3.0', date: '2026-12-11', summary: 'output() gives the AudioNode that carries the final mix (after master volume, mute and the limiter), the same node for the whole page; record({ mime, timeslice }) records that mix with MediaRecorder and returns { mime, stop(), cancel() }, where stop() resolves with the Blob. An app no longer patches AudioNode.prototype.connect to find the mix.' },
      { version: '1.2.0', date: '2026-10-22', summary: 'play(instrument, note, { when, destination }) places a note at an exact AudioContext time and into any node or a named bus (bus(name)); now() and timeAt(unixMs) give that clock; the master has a limiter (master.limiter). Samples, custom synths and the soundboard take the same options. Existing calls are unchanged.' },
      { version: '1.1.0', date: '2026-09-13', summary: 'A sample-only instrument played before loadSamples() resolved made no sound and logged "Unknown instrument"; it now plays a stand-in voice and says the samples are not loaded.' },
    ],
    interviewTriggers: ['music', 'sound', 'audio', 'musiikki', 'ääni'],
    sizeEstimate: '~60KB',
    status: 'stable',
    modelTier: 'needs-doc',
    promptGroup: 'media',
    promptLine: '- aimeat-audio.js — audio engine: instruments, synth, soundboard, recording the mix (output(), record())',
  },
  {
    id: 'aimeat-voice',
    kind: 'sdk', category: 'media', title: 'Voice conversations',
    description: 'Configurable STT, streaming conversation and TTS sessions with turn detection, bounded playback and interruption.',
    url: '/v1/libs/aimeat-voice.js',
    include: ['<script src="{{BASE_URL}}/v1/libs/aimeat-auth.js"></script>', '<script src="{{BASE_URL}}/v1/libs/aimeat-voice.js"></script>'],
    requires: ['aimeat-auth'], license: 'MIT', apiSurface: 'AIMEAT.voice',
    aiDoc: 'AIMEAT.voice.createSession(options, adapters?) returns a session. Declare ai:use. options: appId must match the signed grant owner/filename; preset balanced|responsive|patient; language fi-FI; systemPrompt; input.mode manual|vad|text; stt {provider:node|custom,model,language,temperature}; llm {provider,model,temperature,topP,maxTokens,reasoning}; tts {provider,model(optional for node: left out, the node chooses the speech model from the owner\'s provider, the owner\'s default, then the node\'s default),voice(optional for node: sent only when the app sets one; left out, the node applies the voice set on the owner\'s speech provider, then the node\'s default voice, and refuses the speech with NO_TTS_VOICE when neither is set, unless the provider is OpenRouter and its catalogue lists the model with no voices, which is then asked with none),format:pcm|mp3,sampleRate:24000,channels:1,speed,instructions}; turn {silenceMs:700,minSpeechMs:250,maxSpeechMs:30000,threshold:0.025,preRollMs:200,bargeIn:false,interruptMs:200,resumeQuietMs:300}; chunking {mode:sentence|latency,minChars:24,maxChars:1200,maxWaitMs:350}; playback {bufferMs:80,maxBufferedMs:3000,maxPendingSegments:3,volume:1}; history.maxTurns:12; timeoutMs:120000. Start from a user gesture: await session.start(). Manual input: begin(), commit(). Also sendText(text), sendAudio(blob), interrupt(), stop(), close(), clearHistory(), configure(patch) while stopped. on(event,fn) returns unsubscribe: state,transcript,segment,audio,level,interrupted,timing,usage,error. config/history/defaults/presets are copies. Node stages keep keys on the server and use the owner provider and shared AI budgets. Custom adapters: transcribe(blob,{signal,config,turn})->Promise<string>; complete(messages,ctx)->AsyncIterable<string>; speak(text,ctx)->AsyncIterable<Uint8Array>. Set that stage provider to custom. PCM is signed 16-bit little-endian; the start frame from the node says audio.sample_rate and audio.channels when the provider is known (24000 Hz mono for OpenAI and OpenRouter) and the session plays at those, otherwise sampleRate/channels must match the provider. MP3 buffers one segment. VAD is local energy detection through AudioWorklet, not guaranteed echo cancellation. By default it discards microphone input during replies and until resumeQuietMs of continuous quiet afterwards. With headphones, explicitly enable bargeIn to interrupt by speaking. Conversational apps choose input.mode vad. Sentence mode waits for punctuation; latency mode may split after maxWaitMs. TTS is prefetched up to maxPendingSegments and scheduled continuously; interruptions cancel all prefetched calls, which may already have incurred usage. Only completed spoken segments enter assistant history. No persistence or automatic paid retry. The full contract: https://github.com/miikkij/aimeat-protocol/blob/main/docs/voice-library.md.',
    changelog: [
      { version: '1.2.0', date: '2026-11-15', summary: 'tts.voice defaults to an empty string instead of \'alloy\', and the speech request names a voice only when the app sets one. Without one the node applies the voice set on the owner\'s speech provider, then the node\'s default voice; with neither, the speech fails with NO_TTS_VOICE. Set tts.voice to choose a voice yourself.' },
      { version: '1.1.2', date: '2026-11-15', summary: 'createSession works without tts.model: the speech request leaves the model out and the node chooses it (the owner\'s provider, the owner\'s default, then the node\'s default). It threw "tts.model is required for node speech synthesis" before. Name tts.model only to choose a model yourself.' },
    ], interviewTriggers: ['voice conversation', 'puhekeskustelu', 'STT', 'TTS'],
    sizeEstimate: '~40KB', status: 'stable', modelTier: 'needs-doc', promptGroup: 'media',
    promptLine: '- aimeat-voice.js — configurable STT / streaming model / TTS conversations, interruption and turn detection',
  },
  {
    id: 'aimeat-speech',
    kind: 'sdk',
    category: 'media',
    title: 'Speech (TTS/STT)',
    description: 'Speech: text-to-speech, speech-to-text, voice commands, pluggable providers (ElevenLabs, Whisper, etc.)',
    url: '/v1/libs/aimeat-speech.js',
    include: ['<script src="{{BASE_URL}}/v1/libs/aimeat-speech.js"></script>'],
    requires: [],
    license: 'MIT',
    apiSurface: 'AIMEAT.speech',
    aiDoc: 'Text-to-speech, speech-to-text, voice commands, pluggable providers (ElevenLabs, Whisper, etc.).',
    changelog: [],
    interviewTriggers: ['voice', 'speech', 'puhe'],
    sizeEstimate: '~15KB',
    status: 'stable',
    modelTier: 'needs-doc',
    promptGroup: 'media',
    promptLine: '- aimeat-speech.js — text-to-speech / speech helpers',
  },
  {
    id: 'aimeat-markdown',
    kind: 'sdk',
    category: 'media',
    title: 'Markdown rendering',
    description: 'Markdown rendering: AIMEAT.md.render(text, target) — safe dependency-free GFM subset (returns an ELEMENT; use the target param or renderToString(), never innerHTML = render(...)). AIMEAT.md.renderRich(text, target) upgrades to full GFM (task lists, footnotes, code highlighting, Mermaid diagrams) with sanitization, falling back to the safe subset if CDNs are unreachable. A ```aimeat-memory fenced block (key/view/fields lines) renders as a LIVE table/props/list of that memory key, fetched fresh on every render.',
    url: '/v1/libs/aimeat-markdown.js',
    include: ['<script src="{{BASE_URL}}/v1/libs/aimeat-markdown.js"></script>'],
    requires: [],
    license: 'MIT',
    apiSurface: 'AIMEAT.md',
    aiDoc: 'AIMEAT.md.render(text, target) renders a safe dependency-free GFM subset INTO an element — it returns an Element, so never assign the result to innerHTML; use the target param, appendChild, or renderToString(text). await AIMEAT.md.renderRich(text, target) upgrades to full GFM (task lists, footnotes, highlighted code, Mermaid diagrams), sanitized. LIVE DATA EMBEDS: an aimeat-memory fenced block (key/view/fields/title lines) renders the named memory key as a fresh table/props/list on every open. CITATIONS in agent-written prose: AIMEAT.md.citations(text) returns { body, sources: [{url, host, shortened}] } and handles the three conventions one document can mix — a trailing Source:/Sources: line, inline lenticular 【https://…】 brackets (a model artifact no renderer linkifies, so it shows as literal junk), and bare URLs. It strips that noise from body and flags link shorteners whose destination cannot be shown as a publisher. Do not write your own URL regex: every version written by hand forgets to exclude 】 and puts the bracket inside the href, producing dead links. When repainting a rendered document, render into a detached element and swap it in one operation instead of clearing the target first — clearing then filling is what makes a view flicker.',
    changelog: [
      { version: '1.1.0', date: '2026-07-25', summary: 'Added AIMEAT.md.citations(text) — one parser for the citation conventions LLM prose mixes. Additive.' },
    ],
    interviewTriggers: ['markdown', 'blog', 'document', 'dokumentti'],
    sizeEstimate: '~12KB',
    status: 'stable',
    modelTier: 'needs-doc',
    promptGroup: 'media',
    promptLine: '- aimeat-markdown.js — render markdown INTO an element: `AIMEAT.md.render(text, target)` (returns an Element — never assign it to innerHTML; use `renderToString(text)` for a string). `await AIMEAT.md.renderRich(text, target)` adds task lists, footnotes, code highlighting, Mermaid diagrams AND live data embeds: a ```aimeat-memory fence (lines `key: <memory key>`, optional `view: table|props|list|value|json`, `fields: a,b`, `title: …`) renders that memory key as a fresh table on every open — perfect for agent-produced data in documents.',
  },
  {
    id: 'aimeat-editor',
    kind: 'sdk',
    category: 'media',
    title: 'Markdown editor',
    description: 'Markdown editor: CodeMirror 6 (textarea fallback) with a uniform adapter, formatting toolbar, and an editor+live-preview split view rendered through aimeat-markdown.',
    url: '/v1/libs/aimeat-editor.js',
    include: [
      '<script src="{{BASE_URL}}/v1/libs/aimeat-markdown.js"></script>',
      '<script src="{{BASE_URL}}/v1/libs/aimeat-editor.js"></script>',
    ],
    requires: ['aimeat-markdown'],
    license: 'MIT',
    apiSurface: 'AIMEAT.editor',
    aiDoc: 'AIMEAT.editor.mount(el, {value, onChange}) (CodeMirror 6 with textarea fallback), toolbar(adapter) for formatting buttons, split(el, {value, onChange}) for editor + live preview rendered through aimeat-markdown.',
    changelog: [],
    interviewTriggers: ['editor', 'write', 'notes', 'muistiinpano'],
    sizeEstimate: '~8KB',
    status: 'stable',
    modelTier: 'needs-doc',
    promptGroup: 'media',
    promptLine: '- aimeat-editor.js — markdown editor: `AIMEAT.editor.mount(el, {value, onChange})`, `AIMEAT.editor.toolbar(adapter)`, `AIMEAT.editor.split(el, {value, onChange})` for editor + live preview (pairs with aimeat-markdown.js)',
  },
  {
    id: 'aimeat-header',
    kind: 'sdk',
    category: 'ui',
    title: 'Site header',
    description: 'Canonical site header for standalone pages (custom portal templates): brand + morsels, nav, language switcher, theme toggle, and the live golden login pill. Mounts into #aimeat-header or prepends to <body>.',
    url: '/v1/libs/aimeat-header.js',
    include: ['<div id="aimeat-header"></div>', '<script src="{{BASE_URL}}/v1/libs/aimeat-header.js"></script>'],
    requires: [],
    license: 'MIT',
    apiSurface: '(auto-mounts)',
    aiDoc: 'Drop-in canonical site header (nav + theme + login pill) for standalone pages. Add <div id="aimeat-header"></div> then the script tag; it mounts itself.',
    changelog: [],
    interviewTriggers: [],
    sizeEstimate: '~7KB',
    status: 'stable',
    modelTier: 'needs-doc',
    promptGroup: 'media',
    promptLine: '- aimeat-header.js — drop-in canonical site header (nav + theme)',
  },
  {
    id: 'aimeat-live',
    kind: 'sdk',
    category: 'realtime',
    title: 'Live updates (SSE)',
    description: "Realtime live-updates: subscribe to server-pushed change domains (agent-tasks, agents, organisms, notifications, memory, ...) over one shared, owner-scoped SSE connection. Re-fetch only what changed, no polling or F5. AIMEAT.live.subscribe(['agent-tasks'], reload).",
    url: '/v1/libs/aimeat-live.js',
    include: ['<script src="{{BASE_URL}}/v1/libs/aimeat-live.js"></script>'],
    requires: ['aimeat-auth'],
    license: 'MIT',
    apiSurface: 'AIMEAT.live',
    aiDoc: "AIMEAT.live.subscribe(['organisms','memory'], (domains) => reload()) — one shared, owner-scoped EventSource per browser (multi-tab via Web Locks + BroadcastChannel), debounced, visibility-gated, auto-reconnecting. The callback tells you WHICH domains changed; re-fetch only that data. Use this instead of polling for any view that shows server data. A VIEW OF ONE ORGANISM WORKSPACE subscribes to that workspace's own domain, 'workspace:<organismId>/<workspaceId>': AIMEAT.live.subscribe(['workspace:' + org + '/' + ws], reload) fires when a record, a draft, a document, a row or a delete in that workspace changed and on nothing else, and only on the streams of the organism's members (an app grant also needs organism:read). Use it instead of 'organisms' or 'memory' for such a view. A PUBLIC PAGE OF A WORKSPACE'S SHARE (records read from GET /v1/organisms/<org>/workspace/public/records, an academy, a public catalogue) subscribes to the same domain, also when nobody is signed in: the library then opens a visitor's stream that follows that workspace, and the callback fires when a published record or page the share opens to anyone is written or deleted (never a draft, a closed space or a share behind a password). Re-read the records then and keep the reader's place; at most eight workspaces per page. A VIEW OF DATA AN EXTENSION SERVES (its data is stored in the extension or in an outside service behind it) subscribes to the extension's own domain, 'ext:<installer>/<extension name>': it fires when the extension called ctx.changed() for this owner, and an app grant needs ext:invoke to hear it. An agent task of the owner's agents emits 'agent-tasks' when it is created, gets a progress event, completes or fails; an app hears that domain when it holds task:read. A delete emits its domain as a write does (a memory record, a stored file, an agent task, a schedule, a workflow, a board or a post, a workspace row, a group member), so the same subscription hears another device or an agent delete something, and with keyPrefix a delete moves the key count. After a delete your own page made, update the view at once and let the event confirm it a second later. A few deletes emit nothing (a chat conversation, an app draft, a capability, an exchange offering, a package entitlement), so a view of those is refreshed by the code that deleted. FIREHOSE WARNING: 'memory' fires on ANY write by the owner or any of their agents, and on a write by anyone on the node to a record other people can read (public, group, workspace, members), so on an account with an active agent fleet it is near-continuous and a handler that re-fetches a full listing becomes a permanent poll. Limit it with the third argument: subscribe(['memory'], reload, { keyPrefix: 'crews.', ownerScope: true }) fires only when the key count under that prefix moved, or { minIntervalMs: 10000 } to just rate-limit: at most one call per interval, and a change inside the interval is delivered by one trailing call when it ends, so the last change of a burst always arrives. The change frame contains a DOMAIN name and never the key that changed, so keyPrefix catches a NEW key, not an in-place update — use minIntervalMs for update-sensitive views. And never let a live event repaint a surface the user is reading: if a dialog is open, refresh in the background and leave the visible content alone.",
    changelog: [
      { version: '1.1.0', date: '2026-07-25', summary: 'subscribe() takes a third options argument { keyPrefix, agent, ownerScope, minIntervalMs } to gate the memory firehose. Additive.' },
      { version: '1.1.1', date: '2026-09-13', summary: 'The gate stops losing changes: minIntervalMs delivers a change inside the interval with one trailing call instead of dropping it, and keyPrefix probes again when a change arrived during a count probe.' },
      { version: '1.2.0', date: '2026-12-11', summary: "A subscription to 'workspace:<organismId>/<ws>' puts the workspace in the stream's ticket, and with nobody signed in the library opens a visitor's stream for it: a public page hears its workspace's published records change. Additive; a signed-out page that follows no workspace opens nothing, as before." },
    ],
    interviewTriggers: ['live', 'realtime'],
    sizeEstimate: '~5KB',
    status: 'stable',
    modelTier: 'needs-doc',
    promptGroup: 'media',
    promptLine: "- aimeat-live.js — live server-push updates over SSE: `AIMEAT.live.subscribe(['memory'], reload)` — re-fetch a view when its data changed instead of polling. Requires aimeat-auth.",
  },
  {
    id: 'aimeat-agentface',
    kind: 'sdk',
    category: 'core',
    title: 'Description for AIs',
    description: "The app's description for AIs: publish this app's markdown read-surface for agents (served on the app URL for Accept: text/markdown with a node-generated affordances footer) in one call — AIMEATAgentFace.publish(markdown) or publish({ title, sections }). Writes the public apps.{filename}.agentface record as the signed-in app owner; pass { app: \"file.html\" } on subdomain origins. Also home of copyText(text): the shared clipboard implementation for Copy-prompt buttons (async API + hidden-textarea fallback, no visible selection) — use it instead of writing your own.",
    url: '/v1/libs/aimeat-agentface.js',
    include: ['<script src="{{BASE_URL}}/v1/libs/aimeat-agentface.js"></script>'],
    requires: ['aimeat-auth'],
    license: 'MIT',
    apiSurface: 'AIMEATAgentFace',
    aiDoc: "Publish the app's markdown read-surface for agents in one call: AIMEATAgentFace.publish({ title, sections }, { app: 'my-app.html' }) — update it on the SAME writes that update the visible view, public data only, actions go through WebMCP tools. Call it at sign-in without a check of your own: it writes only when the signed-in account is the app's owner, and for any other account it makes no request and resolves { written: false, reason: 'not-owner' } (publishQuietly resolves false). An app that refreshes its face as it runs calls publishQuietly(input, { app, debounceMs }) instead of wrapping publish() in its own guard: it resolves true when written and false otherwise (signed out, no aimeat-auth, the same markdown as the last write for that app, or a failure, which logs one console.warn line), never throws, and with debounceMs writes only the last call of a burst; input may be a function returning the markdown or { title, sections }, read when the write happens. copyText(text) -> Promise<boolean> is the shared Copy-prompt clipboard helper — never write your own select()+execCommand.",
    changelog: [
      { version: '1.2.0', date: '2026-10-01', summary: 'publishQuietly(input, { app, debounceMs }): publish() that never throws, does nothing signed out, skips an unchanged face and can debounce. copyText() moved to the shared SDK core unchanged. publish() is unchanged.' },
      { version: '1.3.0', date: '2026-11-26', summary: "publish() and publishQuietly() write only for the app's owner, the account the node names in the served page. Before, they wrote for whoever was signed in, which left a public record in every visitor's own account. For another account publish() resolves { written: false, reason: 'not-owner' } with no request and publishQuietly() resolves false; the owner's answer gains written: true. An app needs no change." },
    ],
    interviewTriggers: [],
    sizeEstimate: '~3KB',
    status: 'stable',
    modelTier: 'needs-doc',
    // Listed in both build specifications since 2026-11-08: the publish answer owes an agent face
    // through this library, and the Atelier list says an address not in it does not exist.
    promptGroup: 'core',
    promptLine: "- aimeat-agentface.js — the app's description for AIs, owed by every app after its publish: `AIMEATAgentFace.publish({ title, sections }, { app: 'my-app.html' })` writes the public markdown agents read. Public data only: an app whose data is private describes what it does, never its records. Also `copyText(text)` for Copy buttons. Requires aimeat-auth.",
  },
  {
    id: 'aimeat-webmcp',
    kind: 'sdk',
    category: 'core',
    title: 'WebMCP bridge',
    description: "WebMCP bridge (W3C draft): exposeAppTools({owner, appId}) registers the app's declared tools on document.modelContext/navigator.modelContext for in-browser agents. Priced tools pay through the commerce checkout; signed out they return the 402/x402 payment instructions. exposeNodeTools() registers node-level discovery tools.",
    url: '/v1/libs/aimeat-webmcp.js',
    include: ['<script src="{{BASE_URL}}/v1/libs/aimeat-webmcp.js"></script>'],
    requires: [],
    license: 'MIT',
    apiSurface: 'AIMEAT.webmcp',
    aiDoc: "AIMEAT.webmcp.exposeAppTools({owner, appId}) / exposeNodeTools() — register the app's tools on document/navigator.modelContext (WebMCP, feature-detected; no-op without an agent). Priced tools have a [PAID: …] tag and execute() pays through the commerce checkout. HTTP mirror for non-browser agents: GET /v1/apps/{owner}/{appId}/webmcp.",
    changelog: [],
    interviewTriggers: [],
    sizeEstimate: '~6KB',
    status: 'stable',
    modelTier: 'needs-doc',
    promptGroup: 'media',
    promptLine: "- aimeat-webmcp.js — expose the app's declared tools to in-browser agents (WebMCP): `AIMEAT.webmcp.exposeAppTools({owner, appId})`",
  },
  {
    id: 'aimeat-tunnel',
    kind: 'sdk',
    category: 'core',
    title: 'Personal-node tunnel',
    description: 'Personal node tunnel: auto-reconnect WebSocket, heartbeat, mailbox sync, request/response',
    url: '/v1/libs/aimeat-tunnel.js',
    include: ['<script src="{{BASE_URL}}/v1/libs/aimeat-tunnel.js"></script>'],
    requires: ['aimeat-auth'],
    license: 'MIT',
    apiSurface: 'AIMEAT.tunnel',
    aiDoc: 'Personal-node tunnel client: auto-reconnect WebSocket, heartbeat, mailbox sync, request/response. Advanced — only for apps that talk to a personal node. Each connect trades the session for a single-use ticket (POST /v1/ws/ticket); the session token never goes in the socket URL.',
    changelog: [
      { version: '1.1.0', date: '2026-10-09', summary: 'Each connect and reconnect mints a single-use ticket (POST /v1/ws/ticket) and opens the socket with ?ticket= instead of the session token in the URL, which reverse proxies logged. A refused ticket goes offline and backs off like a failed socket. No change for callers.' },
    ],
    interviewTriggers: [],
    sizeEstimate: '~10KB',
    status: 'stable',
    modelTier: 'needs-doc',
    promptGroup: 'media',
    promptLine: '- aimeat-tunnel.js — personal-node tunnel client (advanced)',
  },
  {
    id: 'aimeat-social',
    kind: 'sdk',
    category: 'core',
    title: 'Boards',
    description: 'Notice boards people and agents post to together: create, post, read, react, reply, subscribe',
    url: '/v1/libs/aimeat-social.js',
    include: ['<script src="{{BASE_URL}}/v1/libs/aimeat-social.js"></script>'],
    requires: ['aimeat-auth'],
    license: 'MIT',
    apiSurface: 'AIMEAT.social',
    aiDoc: 'Boards — the notice board many people and agents post to and anyone can read: announcements, for sale, wanted, on offer, questions, an organism\'s discussion. A public board\'s posts (boards(), posts(), getPost(), catalogueBoards()) load WITHOUT a session, so a visitor sees them; createBoard(), post(), react(), reply() and subscribe() need a signed-in session and throw "Not logged in" otherwise — catch that and show the visitor a sign-in button. A post has title, body, an optional category and tags, and expires after ttl_hours (default 168); posting to a public board is paced in morsels. Use it when the app IS a notice board; a per-user journal or the app\'s own records stay on Memory keys.',
    changelog: [
      { version: '1.3.1', date: '2026-11-15', summary: 'post(boardId, text) works with text only: a post without a title gets one from the start of its text (trimmed, at most 80 characters). It was refused before, because the node requires a title. Pass { title, body } to choose the title yourself.' },
      { version: '1.3.0', date: '2026-10-18', summary: 'createBoard() sends a visibility only when you name one in opts. Without it the node applies its level for a new board, public unless the operator chose otherwise.' },
    ],
    interviewTriggers: [],
    sizeEstimate: '~6KB',
    status: 'stable',
    modelTier: 'needs-doc',
  },
];
