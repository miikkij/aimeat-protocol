/**
 * @file appdev-pitfalls.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Curated registry of pitfalls for building apps ON AIMEAT (app-catalog apps,
 *   extensions, cortexes — what an AI builder agent does over MCP). Platform-level knowledge,
 *   distilled from real builds. This registry covers ONLY app development on the platform —
 *   node-development pitfalls (storage sync, migrations, CI, tooling) do NOT belong here.
 *   Same drift-proof pattern as library-packs.ts: the registry is the single source of truth,
 *   served at GET /v1/appdev/pitfalls and merged into the appdev research surfaces.
 * @structure AppdevPitfallEntry — one curated pitfall; APPDEV_PITFALLS — the registry;
 *   getAppdevPitfalls() / getAppdevPitfallIndex() / getAppdevPitfallFacets() — accessors.
 * @usage import { getAppdevPitfalls, getAppdevPitfallIndex } from '../data/appdev-pitfalls.js';
 * @version-history
 *   2026-12-29 — enforcedBy on own-payment-check, session-fetch-parsed (page-code-lint), cortex-register-reactivate,
 *     callext-path and ext-manifest-strict, whose answers now name them; +webgl-renderer-throws-without-gpu and
 *     +own-fixed-overlay-under-the-node-marks (appdev-pitfalls-page-checks.ts). html-built-from-values names
 *     DOMParser for the text of received HTML (pitfall registry round, G1 and G2).
 *   2026-12-28 — data-model-missing, for an app made with Atelier 2.
 *   2026-12-20 — app-name-is-its-address: the display name says what the app does in plain words, never a
 *     coined brand word, a picture, a trademark or all capitals.
 *   2026-12-20 — cortex-register-reactivate names the MCP redeploy (aimeat_cortex_install update: true)
 *     beside PUT, and says deactivate then activate brings no new code, as the appdev handbook now does.
 *   2026-12-20 — hand-rolled: a date points to AIMEAT.fmt on every page, and a Math.random id to AIMEAT.id().
 *   2026-12-20 — hand-rolled names the seven cases its check gained (a data file out or in, a save with
 *     no version check, dates, a word list, a toast beside the kit, outside packages and fonts, a
 *     feedback field of its own) and aimeat-datafile.
 *   2026-12-19 — hand-rolled names the six cases its check gained (printing, markdown, the clipboard,
 *     a worker or a cache of its own, an identifier check, a timer that asks again).
 *   2026-12-16 — inline-assets-and-data sends files and the manifest to the app's own space (aimeat-assets
 *     1.4.0 writes there when the page has one), as the learned entry on shared content says; the
 *     two had given opposite advice. grid-track-blowout names both ways scrollWidth misleads.
 *   2026-12-14 — apps-localhost-cross-site names the fix: a node at aimeat.localhost with apps at
 *     apps.aimeat.localhost, as pnpm sandbox now runs, where an app signs itself in.
 *   2026-12-08 — +inline-assets-and-data, warned by services/app/internal/inline-data.ts.
 *   2026-12-08 — +game-without-phaser-base, warned by services/app/internal/game-frame.ts.
 *   2026-12-03 — +app-name-is-its-address, enforced by the refusal (services/app/new-app-name.ts).
 *   2026-11-26 — The 4.0.3 entries re-read against 4.3.1 (RECHECKED): fourteen held, and five were
 *     corrected: namespace-rule, handle-both-auth-paths, no-max-tokens, keyboard-viewport and
 *     auth-pill-overflow. grid-track-blowout gives the per-element measure instead of pointing at the
 *     retired Classic mobile section. Three about browser or tool behaviour stay on CHECKED.
 *   2026-11-26 — edit-published-app names aimeat_app_manage rollback for undoing a broken release.
 *   2026-11-26 — +key-in-page-source (the publish refuses a key in the page) and
 *     +html-built-from-values (warns on values written into HTML with nothing escaped), both read by
 *     services/app/generated-code-lint.ts.
 *   2026-11-25 — undeclared-scope-words: subscribe() for the app's own plan needs no spend word when
 *     the extension names the app in config.app (commerce/app-checkout-reach.ts).
 *   2026-11-21 — app-meta-declarations says a publish asking for an ungrantable scope word is refused.
 *   2026-11-21 — login-is-silent-only, long-ai-calls-timeout and ext-manifest-strict say what the
 *     platform now tells the builder (a console line naming signIn(), `jobHint`, every manifest
 *     problem at once).
 *   2026-11-21 — +html-comment-closes-early, +offline-parts-other-origin, +leaflet-l-shadowed,
 *     +keyframe-hides-under-less-motion, +body-first-child-is-node-block, each enforced by a publish
 *     warning (services/app/internal/page-code-lint.ts); they replace learned entries builders met (pitfall
 *     round A8). session-fetch-parsed is named by the same module and stays in the research list,
 *     because the check sees only `.json()`.
 *   2026-11-21 — +display-version-carried, enforced by the publish warning (services/app/internal/version-label.ts).
 *     team-data-in-personal-memory takes the data-map table, "whose question does this answer?", the one
 *     owner-level key and the group switcher; three-namespaces takes the app tool that cannot read the
 *     caller's records (two learned duplicates merged, pitfall round B6).
 *   2026-11-21 — enforcedBy on the 20 entries a publish check names when it fires (`<module>:<function>`
 *     under services/app/ or utils/): the research overview lists them apart, under `enforced`.
 *     auth-pill-overflow is prevented by the compact pill, not checked, and stays in the list.
 *   2026-11-21 — handle-both-auth-paths is active again: the trap came back as a learned critical
 *     entry, and no publish check names it yet. undeclared-scope-words names memory:delete, ai:use and
 *     contract:spend, which the publish answer now names (services/app/scope-needs.ts PUBLISH_RULES).
 *   2026-11-20 — below-level: the level is the finest unless the owner chose a lower one; it is not asked.
 *   2026-11-15 — track-drift says "the Atelier track", not "the Atelier road".
 *   2026-11-11 — +bundled-agent-block, +bundled-agent-permissions: how an app declares the agent it
 *     brings, and which permissions that agent gets (services/app-bundled-crews.ts names both in the publish hints).
 *   (2026-11-08) hand-rolled names 390×844 and 1280×900, the skill's size matrix, where it said 390 and 1440.
 *   (2026-11-19) The Classic track is retired: track-drift is "a new app that is not an Atelier app",
 *     track-mixing and the starting-point and dead-URL fixes name the Atelier spec and section
 *     from-classic only.
 *   (2026-11-04) A new app is sent to the Atelier track; Classic stays for an app already on it.
 *   2026-10-25 — intake-form-undeclared: the forms a page submits to are named in <meta name="aimeat-intake"> (services/app-intake-forms.ts).
 *   2026-10-19 — no-max-tokens: a text job runs uncapped and its record says truncated (wish
 *     ai-jobs-run-uncapped-and-report-a-cut-answer). schedule-next-run-needs-the-year: a failed
 *     one-shot is turned off with no next run (wish a-failed-one-shot-schedule-does-not-wait-a-year).
 *   2026-10-19 — Seven more removed whose facts reached production with 908d4fe6c (Jouni, 2026-10-19):
 *     isolated-frame-on-shared-nodes, app-grant-node-role-via-owners, app-grant-role-limits
 *     (the aimeat-auth and aimeat-organism aiDocs), realtime-room-gc-recreate,
 *     an-ai-co-player-is-an-agent (the realtime aiDoc), overflow-clip-hides-scrollwidth (the build
 *     specification's mobile check; grid-track-blowout and auth-pill-overflow point there now) and
 *     schedule-list-hides-what-fired (the aimeat-agents aiDoc).
 *   2026-10-19 — Eleven entries the 2026-10-17 round marked outdated are removed (Jouni, 2026-10-19):
 *     unlabelled-ai-output, ai-provenance-dropped-on-save, biometric-inference-needs-your-own-notice,
 *     pub-urls-for-cross-user-files, ui-component-shapes, presigned-over-inline,
 *     iam-decide-at-framing, realtime-batch-per-tick, realtime-anchor-clock,
 *     outbound-replay-is-not-a-send, one-file-past-a-megabyte. Nothing in the repository cites them.
 *     handle-both-auth-paths stays, outdated, because app-declared-unused points at it.
 *   2026-10-18 — callext-path: AIMEAT.data.action, and a `public: true` action answers a visitor (Comicland v3 A-7).
 *   2026-10-17 — +team-data-in-personal-memory (plan V7, the data map step in both build interviews).
 *     The two types moved verbatim to appdev-pitfall-types.ts and are re-exported here.
 *   2026-10-17 — Every entry re-read against node 4.0.3 (852e0eff6) by the pitfall-list watch and
 *     stamped. Seven corrected: app-declared-unused (a new app forks a genre; mountLoginButton with
 *     onSession), hand-rolled (no atelier.radar: chart with kind "radar"), atelier-register (a proto
 *     or plain page owes no register), app-grant-role-limits (an app grant can add a space and send
 *     workspace invitations), no-max-tokens (an owner's saved limit still applies to a job),
 *     session-fetch-parsed (the lowercase content-type trap is fixed in 3c8615738) and
 *     mobile-means-fullscreen (the bottom strip is 46px); undeclared-scope-words also names
 *     social:write for a realtime room, which the publish check now flags. Twelve marked outdated because the build
 *     specification or a library guide now states the fact and no publish check cites the id:
 *     unlabelled-ai-output, ai-provenance-dropped-on-save, biometric-inference-needs-your-own-notice,
 *     pub-urls-for-cross-user-files, ui-component-shapes, handle-both-auth-paths,
 *     presigned-over-inline, iam-decide-at-framing, realtime-batch-per-tick, realtime-anchor-clock,
 *     outbound-replay-is-not-a-send, one-file-past-a-megabyte.
 *   2026-10-13 — undeclared-scope-words: the id the publish check carries for a word the code needs on a
 *     4.0 node and aimeat-scopes does not name (services/app-scope-needs.ts).
 *   2026-10-04 — isolated-frame-on-shared-nodes: the frame also takes a package's app on a node one
 *     person uses (routes/apps/inline-frame.ts v1.1.0).
 *   2026-10-02 — track-mixing: a Classic page may load the kit for its library blocks; the mix is the
 *     shell drawn, or the kit loaded and nothing in it called (the publish lint says the same).
 *   2026-10-01 — iam-decide-at-framing points at the node roster and a gate from aimeat_iam_define,
 *     not at the aimeat-iam pack, which keeps its own roster in ctx.memory.
 *   2026-09-26 — provenance-without-model: a declaration that names no model, and the publish hint.
 *   2026-09-25 — isolated-frame-on-shared-nodes: what an app meets on a node several people share
 *     with no app origin, where it runs in an opaque-origin frame (audit A7-1).
 *   2026-09-19 — track-drift: a new app that ended up on Classic, and what the publish says about
 *     it.
 *   v1.7.1 — 2026-09-13 — handle-both-auth-paths names onSession, the one handler for a restore and a
 *     sign-in, and keeps the two-path wiring for a page that does not use it.
 *   v1.7.0 — 2026-09-13 — Every entry re-read against the code and stamped (verifiedAt,
 *     verifiedVersion). Fourteen corrected where the platform had moved under them, among them
 *     login-is-silent-only (AIMEAT.auth.signIn exists now), edit-published-app (the draft road,
 *     not aimeat_app_get), long-ai-calls-timeout (apps have AIMEAT.ai.job, not the SPA helper),
 *     no-max-tokens (a cut answer now says truncated), callext-path, cdn-libs-blocked and the
 *     realtime four. This registry is now the only home of the app-builder traps docs/pitfalls.md
 *     carried in §4, §6, §8, §12, §15, §16 and §16b; the eight that had no entry here arrived as
 *     body-background-seam, overflow-clip-hides-scrollwidth, ui-component-shapes,
 *     heavy-widgets-on-a-phone, an-ai-co-player-is-an-agent, outbound-replay-is-not-a-send,
 *     schedule-next-run-needs-the-year and schedule-list-hides-what-fired.
 *   v1.6.0 — 2026-09-05 — +atelier-register, the id the register gate's refusal carries: an
 *     Atelier app that names no committed look (no `aimeat-register` meta, or the shell's
 *     REPLACE-ME placeholder) does not publish. The bare shell is a frame, not a page.
 *   v1.5.0 — 2026-08-27 — +track-mixing, the id the four track-separation findings in the publish
 *     artifact check carry (TARGET-074: Classic and Atelier have separate guides that never mix).
 *   v1.4.0 — 2026-08-25 — +one-file-past-a-megabyte. The first entry here about what an app
 *     ACCUMULATES rather than what it gets wrong: measured on a 3.18 MB app whose author felt the
 *     slowdown for two days while every number that explained it sat on our side, unshown.
 *   v1.3.0 — 2026-08-15 — +app-declared-unused, the id the three new artifact-lint findings carry.
 *   v1.2.0 — 2026-08-11 — +inline-js-does-not-parse, +app-meta-declarations, +namespace-rule. All
 *     three are what the publish-time artifact check (services/app-artifact-lint.ts) reports by id,
 *     so a finding in a publish response resolves to a full entry at GET /v1/appdev/pitfalls/{id}.
 *     Each was hit for real on 2026-08-11 by one app that reached production.
 *   v1.1.0 — 2026-07-19 — +flex-nav-wrap (mobile) +app-grant-node-role-via-owners (auth); updated
 *     auth-pill-overflow now that the compact pill is default + shells ship overflow-x:clip.
 *   v1.1.0 — 2026-08-01 — TARGET-058 Phase 5: three AI-transparency entries (unlabelled output,
 *     provenance dropped on save, biometric inference being the owner's OWN duty). Research-first
 *     surfaces these before a build, which is the only point at which they are cheap to act on.
 *   v1.0.0 — 2026-07-19 — initial: 26 curated entries distilled from docs/pitfalls.md
 *     (app-builder-relevant sections only) + recurring app-build lessons.
 */

import type { AppdevPitfallScope, AppdevPitfallEntry } from './appdev-pitfall-types.js';
import { PAGE_CHECK_PITFALLS } from './appdev-pitfalls-page-checks.js';
export type { AppdevPitfallScope, AppdevPitfallEntry } from './appdev-pitfall-types.js';

const E = (e: AppdevPitfallEntry): AppdevPitfallEntry => e;

/** The review that last read every entry against the code. */
const CHECKED = { verifiedAt: '2026-10-17', verifiedVersion: '4.0.3' } as const;
/**
 * The re-check of 2026-11-26: each entry stamped with it was read against the code of 4.3.1, and the
 * five whose words had gone out of date (the retired Classic build spec, the pill's stored session,
 * a cut AI answer, the genres' viewport, the shell's bar) were corrected. The entries still on CHECKED
 * describe browser or tool behaviour the node has no code for, so the re-check could not decide them.
 */
const RECHECKED = { verifiedAt: '2026-11-26', verifiedVersion: '4.3.1' } as const;

export const APPDEV_PITFALLS: AppdevPitfallEntry[] = [
  // ---- app basics -------------------------------------------------------
  E({
    id: 'invented-lib-urls',
    enforcedBy: 'artifact-lint:probeNodeAssets',
    title: 'Invented script/style URLs 404 and break the app',
    symptom: 'The app references a plausible-looking node URL (e.g. /i18n/translations.js, /components/x.js) that does not exist. Publishing REFUSES a node path that answers 404 (APP_ARTIFACT_BROKEN); a relative path or an outside host only gets a warning, and then the page half-loads in the browser.',
    fix: 'Only load URLs the build spec lists. Fetch the build spec first (GET /v1/prompts/build-app-atelier, with its platform section engines) and use exactly the library and script URLs it names, and GET /v1/library-packs for everything the node vendors. Never guess one.',
    appliesTo: ['app', 'publish'],
    severity: 'critical',
    source: 'curated',
    updatedAt: '2026-09-13',
    ...CHECKED,
  }),
  E({
    id: 'inline-js-does-not-parse',
    enforcedBy: 'artifact-lint:checkInlineScripts',
    title: 'An inline <script> that does not parse takes the whole app with it',
    symptom: 'The page renders its static HTML and then nothing works: no data, no handlers, no login bar. The browser stopped at the syntax error and never reached anything after it. Publishing REFUSES a classic inline block that does not parse (APP_ARTIFACT_BROKEN). A `<script type="module">` block is not parsed by the gate, and the publish answer says so with a warning, so a module with a syntax error still goes live.',
    fix: 'Parse before you publish, module blocks especially: `node -e \'new (require("vm").Script)(require("fs").readFileSync(process.argv[1],"utf8"))\' block.js` on each inline body, or move a module into its own file and run `node --check`. The classic cause is a literal closing script tag inside a JS string or comment: the HTML parser ends the block there, mid-statement, so build one from pieces: `"</" + "script>"`.',
    appliesTo: ['app', 'publish'],
    severity: 'critical',
    source: 'curated',
    updatedAt: '2026-09-13',
    ...CHECKED,
  }),
  E({
    id: 'atelier-kit-not-loaded',
    enforcedBy: 'artifact-lint:lintAppArtifact',
    title: 'Calling AIMEAT.atelier without loading the kit stops the whole script',
    symptom: 'The page renders its static HTML and then nothing works: the buttons do nothing and no sign-in pill appears. The console says "Cannot read properties of undefined (reading \'i18n\')" or the same for app, copy or section. Only /v1/libs/aimeat-atelier.js defines AIMEAT.atelier, so the first call throws. Publishing REFUSES such a page (APP_ARTIFACT_BROKEN).',
    fix: 'Load the kit in the head, after aimeat-auth.js and aimeat-data.js: `<link rel="stylesheet" href="/lib/aimeat-atelier.css">` and `<script src="/v1/libs/aimeat-atelier.js"></script>`.',
    appliesTo: ['app', 'publish'],
    severity: 'critical',
    source: 'curated',
    updatedAt: '2026-10-31',
    verifiedAt: '2026-10-31',
    verifiedVersion: '4.2.0',
  }),
  E({
    id: 'app-meta-declarations',
    enforcedBy: 'artifact-lint:checkMetas',
    title: 'The three head declarations an app is expected to make',
    symptom: 'The language switch never appears in the login pill, sign-in asks for less than the app needs (ai:use is unavailable, deletes 403), sign-in does nothing at all, or AIMEATAgentFace.publish cannot work out which app it belongs to on a per-app subdomain.',
    fix: 'Declare them, one line each: `<meta name="aimeat-app" content="my-app.html">` (your published filename), `<meta name="aimeat-scopes" content="memory:read memory:write ai:use">` (what sign-in asks the user to approve; declaring nothing gets the four-scope default, and declaring replaces the default rather than adding to it), `<meta name="aimeat-locales" content="en fi">` (the languages you have; two or more draw the switch in the login pill). One scope in aimeat-scopes that the node cannot grant refuses the WHOLE sign-in with INVALID_SCOPE; GET /v1/app-grants/scopes lists the grantable scopes, and a publish whose aimeat-scopes asks for any other is refused (APP_ARTIFACT_BROKEN).',
    appliesTo: ['app', 'publish'],
    severity: 'warn',
    source: 'curated',
    updatedAt: '2026-09-13',
    ...CHECKED,
  }),
  E({
    id: 'intake-form-undeclared',
    enforcedBy: 'intake-forms:intakeDeclarationOf',
    title: 'Name every intake form the page submits to in <meta name="aimeat-intake">',
    symptom: 'The publish answer warns that the code submits to an intake form the page does not declare; on a node that shows its content to signed-in accounts only, the form of an app opened to the internet answers visitors 401 while the page itself opens.',
    fix: 'Put `<meta name="aimeat-intake" content="<org>/<ws>/<formId> <org>/<ws>/<formId>">` in the head, one org/workspace/form id per form the page calls with AIMEAT.intake.submit, getForm or thread.*. Each must be a form you manage (the workspace\'s creator or an organism admin), or the publish is refused with APP_INTAKE_INVALID. An app opened to the internet opens exactly the forms its live version declares; a form a new version adds waits for the operator where the node asks for approval.',
    appliesTo: ['app', 'publish'],
    severity: 'warn',
    source: 'curated',
    updatedAt: '2026-10-25',
    verifiedAt: '2026-10-25',
    verifiedVersion: '4.1.2',
  }),
  E({
    id: 'app-declared-unused',
    enforcedBy: 'artifact-lint:checkDeclaredButUnused',
    title: 'Loaded, declared, and never used',
    symptom: 'The published app opens with no sign-in and no way to change language or theme, or it downloads daisyUI and renders unstyled. Every stylesheet is linked and none of it shows. The publish answer warns about all three shapes; the person finds it in five seconds by opening the app.',
    fix: 'Start from what the node gives you, never from an empty page. A new app forks a genre (`aimeat_app_template_get { id: "genre-<id>" }`) and adds the sign-in bar the way the Atelier specification\'s fork section shows; a prototype or an ordinary page starts from `shell-atelier`, whose frame has the sign-in. An app built on the retired Classic track is moved with the specification\'s section `from-classic`. If you keep a stylesheet or `aimeat-auth.js` in the head, use what it provides: mount the bar with `AIMEAT.auth.mountLoginButton(sel, { onSession })`, which restores a returning session and handles a fresh sign-in (see handle-both-auth-paths).',
    appliesTo: ['app', 'publish'],
    severity: 'warn',
    source: 'curated',
    updatedAt: '2026-10-17',
    ...CHECKED,
  }),
  E({
    id: 'track-mixing',
    enforcedBy: 'artifact-lint:checkTrackMixing',
    title: 'An app built from two guides at once',
    symptom: 'The app declares one build track and uses the other track\'s vocabulary: Classic declared with the Atelier shell drawn (atelier.app()) or with the kit loaded and nothing in it called, Atelier declared with the kit missing or with raw daisyUI class markup outside a section escape hatch, or the Atelier kit loaded with no track declared at all. Publishing warns; the visible cost comes later, when an edit session loads the declared track\'s guide and half-understands the file.',
    fix: 'Declare `<meta name="aimeat-track" content="atelier">` and let the Atelier kit be the vocabulary; raw markup goes only inside a section body the app fills itself (`AIMEAT.atelier.section`). A page built on the retired Classic track keeps `content="classic"` until it is moved (the specification\'s section `from-classic`), and meanwhile it may load the kit for the library blocks it uses (AIMEAT.atelier.members, joinRequest, aiTask, copy, workspaceTeam); that is not a mix. The declaration must match what the page actually does.',
    appliesTo: ['app', 'publish'],
    severity: 'warn',
    source: 'curated',
    updatedAt: '2026-08-27',
    ...CHECKED,
  }),
  E({
    id: 'below-level',
    enforcedBy: 'build-level:levelFindings',
    title: 'The app is not at the level its owner chose',
    symptom: 'The owner asked for an app and found out by looking at the result what kind of app they got: a bare stack of components where they expected something worth showing, or an hour of styling where they wanted to try one idea today. The builder chose the level, usually the one that was least work. Publishing warns (`app_hints`, pitfall `below-level`) when a page that states `aimeat-level` "proto" or "plain" has a sheet of styles of its own, and refuses (`atelier-register`) a page that states "fine", or no level, and names no register.',
    fix: 'The level is the finest unless the owner chose a lower one in their own words: do not ask it, say in the proposal that you build the finest and that the lower two are theirs to pick. In plain words, what each one gets them: a quick prototype (the kit\'s components as they come, no styling), an ordinary page (a ready layout and look from the Design Book, following their theme), or the finest (a forked genre, the Book\'s proven parts, components of its own, each written down with its reason). All three are Atelier, in two languages, with the data on the owner\'s node, so raising the level later is a change of look and never a rewrite. State it in the head: `<meta name="aimeat-level" content="proto">`, `"plain"` or `"fine"`. A page that states none is held to the finest. Never pick a lower level on the owner\'s behalf.',
    appliesTo: ['app', 'publish'],
    severity: 'warn',
    source: 'curated',
    updatedAt: '2026-09-19',
    ...CHECKED,
  }),
  E({
    id: 'hand-rolled',
    enforcedBy: 'hand-rolled:handRolledFindings',
    title: 'A mechanism written by hand that a library of this node already is',
    symptom: 'The app runs its own speech recognition loop, its own audio graph, its own `fetch` to `/v1/memory`, `/v1/ai/` or `/v1/storage`, its own `EventSource` to the node, its own notification, its own language control, prints with `window.print()`, renders markdown itself, writes the clipboard itself, registers a service worker or opens a cache of its own, checks a Finnish identifier or an IBAN by hand, asks the node again on a `setInterval` timer, keeps a person\'s data under several `localStorage` keys, draws a chart in code (SVG shapes or a 2d canvas) on a page that loads the Atelier kit, builds a JSON or CSV download from a Blob or reads a file with FileReader, reads a record and saves it back with `AIMEAT.data.set` and no version check, writes dates with `toLocaleDateString` or `Intl.DateTimeFormat`, makes record ids with `Math.random()`, keeps a word list of its own in two languages, writes a toast of its own beside the kit, loads code or fonts from an outside address the node serves itself, or keeps a feedback field of its own that does not reach the owner through the node. It works on the day it ships. It stops following the platform the day the route, the token handling or the consent rule behind it changes, and nobody is told. Publishing warns (`app_hints`, pitfall `hand-rolled`) when the page uses the browser API and loads none of the libraries that would have done it; for a record saved back with no version, a word list or a toast beside the kit, when the library is loaded and its own call is not used. A blind save (a value written fresh, or a key the page never reads) is the last writer winning and is not named.',
    fix: 'Read the list of libraries BEFORE writing a mechanism: `GET /v1/libs`, or part `libraries` of the build specification. Speech and conversation: `aimeat-voice`. Instruments and samples: `aimeat-audio`. A person\'s data: `aimeat-data`, one record per thing. A model: `aimeat-ai`, or `aimeat-decide` for a decision. Files: `aimeat-storage`. Live updates: `aimeat-live`. Notifications: `aimeat-push`. Printing: `aimeat-print`. Markdown: `aimeat-markdown`. The clipboard: `AIMEAT.copyText(text)`, which every AIMEAT library puts on the page (`AIMEAT.atelier.copy(text)` on the kit is the same call). Working with no connection: `aimeat-offline`. A Finnish identifier or an IBAN: a schema format in the Atelier form (`fi-business-id`, `fi-personal-id`, `iban`), or `aimeat-validate`. Data that changes: `AIMEAT.live.subscribe`, never a timer that asks again. A chart, a gauge or a radar: `AIMEAT.atelier.chart` (with `kind: "radar"` for a radar) and `AIMEAT.atelier.gauge`, which draw in the page\'s own tokens; a genre that draws its own figures keeps them, and the warning stays quiet there. The language switch is in the sign-in bar. A data file out or in: `aimeat-datafile` (a CSV Excel opens right, a JSON backup, a checked import with a preview). A record read, changed and saved back: `set(key, value, { expectedVersion })` or `patch(key, fields, { ifVersion })`. A date: `AIMEAT.fmt.date(value)`, which every AIMEAT library puts on the page, never a language fixed in the code. A record id: `AIMEAT.id()`, never `Math.random()`. Words in two languages: `AIMEAT.atelier.i18n.use()` on the kit, else `AIMEAT.i18n`. A toast on the kit: `AIMEAT.atelier.toast()`. A package or a font: the node\'s own copy under `/lib/` (`/lib/aimeat-fonts.css` has 33 font families), never a public CDN or Google Fonts. Feedback: the app\'s feedback channel (`aimeat_app_manage` action `marks`, `feedback: "on"` or `"hidden"` with a button linking to `/v1/feedback/<owner>/<file>`). A draft or a preference in `localStorage` is fine. If the hand-written mechanism is deliberate, say why to the owner.',
    appliesTo: ['app', 'publish'],
    severity: 'warn',
    source: 'curated',
    updatedAt: '2026-12-20',
    ...CHECKED,
  }),
  E({
    id: 'data-model-missing',
    enforcedBy: 'data-model-owed:dataModelFindings',
    title: 'An Atelier 2 app that keeps data and declares no data model',
    symptom: 'The page loads `aimeat-atelier-2.js`, stores records, and has no `aimeat-model` block in use. Its reading, saving, lists, forms, help texts and data map are then all written by hand, and what the library makes from a model is not used. The publish is refused (422 `APP_OWES_ITEMS`, item `data_model`), and nothing is stored. A block the page never takes into use with `AIMEAT.atelier.modelApp()` or `AIMEAT.data.model()` counts as none, and so does one that is only read: every field `readonly`, no `moves` and no action with a `label`, on a page that saves. It happens when the server side is built first, or when the way is lost when a long conversation is summarised. An app made with the first Atelier (`aimeat-atelier.js`) is not asked for a model.',
    fix: 'Start from the template `shell-records` and replace its kinds (`aimeat_handbook_get { tier: "build-app-atelier-2" }`): `AIMEAT.atelier.modelApp()` makes the pages, the forms, the steps and the projects from the `aimeat-model` block. A page of your own draws the same records with `records`, `form` and `detail`. Two people cannot take the same step, so that is no reason for server code. Records an extension of the app stores are a kind with `"store": "app"`, or `AIMEAT.data.model({ stores })`. One saved value is a kind with one record.',
    appliesTo: ['app', 'publish'],
    severity: 'warn',
    source: 'curated',
    updatedAt: '2026-12-28',
    verifiedAt: '2026-12-28',
    verifiedVersion: '4.9.0',
  }),
  E({
    id: 'genre-not-forked',
    enforcedBy: 'genre-fork:genreForkFindings',
    title: 'A genre\'s name over a page that is not its fork',
    symptom: 'The head says `aimeat-register` `genre-<id>` and the page is the default look with a hero, forms and cards stacked in it: the same dashboard every app becomes, in new colours. It passes the register gate, which asks only that a register is named, and it passes contrast, width and tap-size checks, none of which say whether the page is any good. Publishing warns (`app_hints`, pitfall `genre-not-forked`) when the page has under a fifth of the genre\'s own styles; a real fork keeps about four fifths.',
    fix: 'Fork the genre: `aimeat_app_template_get { id: "genre-<id>" }` returns the whole page. Keep its composition, its type and its motion rules, and change the words, the sources and the images; let kit components serve the page where it needs a live part. A look preset is for a screen with no genre of its own. If the page has a look of its own, declare `content="custom:<name>"`. Before you deliver it, put it beside the genre at 390×844 and 1280×900 in both themes and ask whether it holds up: passing tests do not answer that.',
    appliesTo: ['app', 'publish'],
    severity: 'warn',
    source: 'curated',
    updatedAt: '2026-09-19',
    ...CHECKED,
  }),
  E({
    id: 'game-in-a-page',
    enforcedBy: 'game-frame:gameFrameFindings',
    title: 'A game that is one block in a web page',
    symptom: 'The game runs, and it does not feel like a game: an app bar, a second title row, the canvas in a bordered box held to a column, a caption row under it, a row of HTML buttons for the controls and a footer. Each part is allowed and together they are a web page with a game in it. It happens when a game built from the game shell keeps the default page frame, or adds page parts round the canvas for what belongs inside the game. The same page drawn INSIDE the canvas is the same fault, and no publish check can see it: a side column of text panels, a heading band, the scene as a framed picture with margins round it and strips of buttons under it. Two more faults came with it in a published adventure: `pixelArt: true` on painted pictures shown at whatever size the window gives (their pixels come out uneven), and a Text made to fit with `setScale` (it turns jagged).',
    fix: 'The play field is the page. Boot the page with the kit\'s stage frame, `AIMEAT.atelier.app({ title, look, requireLogin: false, frame: \'stage\' })`, as the game shell (`aimeat_app_template_get { id: "shell-phaser-game" }`) does: the canvas fills the whole window under the bar and never scrolls. Draw everything a player needs while playing over the play field, inside the game: the HUD (`P.hud`), the menus (`P.titleScene`, the pause menu), the dialogue, and the touch controls (`P.controls`). Put no heading row, caption row, row of HTML buttons or footer beside the canvas, and hold the game to no column. Inside the canvas the rule is the same: the world covers the play field from edge to edge (a scene picture is scaled by the larger of the two ratios and cropped), and what a player needs sits over it, small; an inventory, a map or a journal opens over the scene and closes back to it. Keep `pixelArt` for art drawn pixel by pixel and shown at a set multiple of its size, and set a Text\'s font size, never its scale. The bar of a game on the stage frame is drawn over the play field; `AIMEAT.phaser.safeTop(scene)` is how far it reaches, and the library\'s own HUD already stays clear of it. A small arcade game that is meant to sit in a designed page forks a Design Book game genre instead.',
    appliesTo: ['app', 'publish'],
    severity: 'warn',
    source: 'curated',
    updatedAt: '2026-11-28',
    ...CHECKED,
  }),
  E({
    id: 'game-without-phaser-base',
    enforcedBy: 'game-frame:gameFrameFindings',
    title: 'A Phaser game on the bare engine, without the node\'s Phaser base',
    symptom: 'The page loads `/lib/phaser@4.min.js` and not `/v1/libs/aimeat-phaser.js`, and writes its own shell: scaling with a zoom of its own, bitmap-font fixes, a pause and settings panel with its own volumes, transitions, a world map, a typewriter dialogue and a save in one `localStorage` key. Every later request (sharper text, sound settings, transitions, saves in the account) becomes more code of its own, layered on the old as patch scripts, and the save stays on one device after the owner asked for account saves. It often comes from a studio rule that names an engine kit of its own, read as leave out the node\'s base too. Publishing warns (`app_hints`, pitfall `game-without-phaser-base`).',
    fix: 'Start from the game shell (`aimeat_app_template_get { id: "shell-phaser-game" }`), load `/v1/libs/aimeat-phaser.js` (it loads the engine) and read skill `node:aimeat-phaser` first. `P.game({ sharp: true })` scales sharp text and pixel art to the screen, `P.saves()` keeps one save per player and moves a guest save into the account at sign-in, `P.audio()` and `P.settingsPanel()` give the volumes, and `P.transition`, `P.dialogue`, `P.cutscene`, `P.worldmap`, `P.pauseMenu`, `P.hud` and `P.controls` do the rest. Art and data load from files with `P.preloadPack()`, never as megabytes of JSON and base64 in the page. When one module does not fit, replace that one and tell the owner which one and why: an approved exception names the module, never the whole base.',
    appliesTo: ['app', 'publish'],
    severity: 'warn',
    source: 'curated',
    updatedAt: '2026-12-08',
    verifiedAt: '2026-12-08',
    verifiedVersion: '4.5.0',
  }),
  E({
    id: 'inline-assets-and-data',
    enforcedBy: 'inline-data:inlineDataFindings',
    title: 'Pictures, sounds and game data written into the page instead of stored as files',
    symptom: 'The app is one HTML file of megabytes: pictures and fonts as base64 `data:` addresses, and dialogue, levels or a campaign in `<script type="application/json">` blocks. Every player downloads all of it on every visit, every AI edit reads it, and changing one picture or one line of dialogue means publishing the whole app again. Publishing warns past 200 kB of base64 files or 100 kB of JSON blocks (`app_hints`, pitfall `inline-assets-and-data`).',
    fix: 'Store each file on the node, in the app\'s own space: load aimeat-app-space.js and name the app id on the page, and `AIMEAT.assets.upload(file, { app })` puts the file in the space\'s `assets/` folder, where every player reads it without signing in. Without the app space it goes to a public /v1/pub/<owner>/<key> address of whoever uploads, which only fits an app with one publisher. List it in the app\'s manifest with `AIMEAT.assets.library({ app })`: `lib.add(kind, key, { file: put.url })` and `lib.save()`, where the kinds are images, atlases, audio, fonts, tilemaps, videos and `data` for the game\'s own JSON; with the app space the manifest is the space key `assets`. Every player\'s page reads it with `await lib.load()`, which reads the app space first. A Phaser game then loads everything with `AIMEAT.phaser.preloadPack(this, lib)` and reads a data file in a scene with `this.cache.json.get(key)`; a page without Phaser reads one with `await lib.json(key)`. Uploading again under the same key changes the file for every player without a new publish. One small icon or one font inline is fine.',
    appliesTo: ['app', 'publish'],
    severity: 'warn',
    source: 'curated',
    updatedAt: '2026-12-16',
    verifiedAt: '2026-12-08',
    verifiedVersion: '4.5.0',
  }),
  E({
    id: 'one-language',
    enforcedBy: 'language-default:oneLanguageFindings',
    title: 'A new app that speaks one language',
    symptom: 'The app declares `aimeat-locales` with one language, so the sign-in bar draws no language switch, or it declares two and its strings are typed into the markup, so the switch changes the bar and nothing else. It usually happens because the builder was talking to the owner in that language and took it for the app\'s, or because it forked a genre, which has one language. Publishing a NEW one-language app warns (`app_hints`, pitfall `one-language`).',
    fix: 'Two languages is the default: `<meta name="aimeat-locales" content="en fi">`. Put every string the page shows in a dictionary and paint from it: on the Atelier track `AIMEAT.atelier.i18n.use({ en: {...}, fi: {...} })`, `i18n.t(key)`, and `i18n.onChange(paint)`, with the node\'s own bar mounted by `AIMEAT.auth.mountLoginButton(\'#pill\', ...)`; never a switch of your own. The switch keeps what the person was doing. One language is the owner\'s decision: ask, do not decide. Before you deliver it, press the switch both ways in the middle of using the app and read every screen in both.',
    appliesTo: ['app', 'publish'],
    severity: 'warn',
    source: 'curated',
    updatedAt: '2026-09-19',
    ...CHECKED,
  }),
  E({
    id: 'track-drift',
    enforcedBy: 'track-drift:trackDriftFindings',
    title: 'A new app that is not an Atelier app',
    symptom: 'A new app is published with no Atelier kit in it and no track declared. It works and it looks like every hand-built page: a header written by hand, a sign-in bar that breaks at phone width, states nobody designed. Publishing warns (`app_hints`, pitfall `track-drift`). It happens because a blank page can be started from at once and the Atelier specification asks for a level and a genre or shell first.',
    fix: 'Every app is built with the Atelier specification: load `node:aimeat-app-builder-atelier`, read it (`aimeat_handbook_get { tier: "build-app-atelier" }`, in parts; over HTTP `GET /v1/prompts/build-app-atelier`), and fork a genre (`aimeat_designbook_search { kind: "genre" }`, then `aimeat_app_template_get { id: "genre-<id>" }`) or start from `shell-atelier`. A page with a look or an engine of its own goes inside the Atelier shell and names its register as `custom:<name>`. The Classic track was retired on 2026-11-19; an update of an app built on it stays quiet, and it is moved with the specification\'s section `from-classic`.',
    appliesTo: ['app', 'publish'],
    severity: 'warn',
    source: 'curated',
    updatedAt: '2026-09-19',
    ...CHECKED,
  }),
  E({
    id: 'atelier-register',
    enforcedBy: 'artifact-lint:checkRegister',
    title: 'An Atelier app that never chose a look',
    symptom: 'The app is the bare shell with words in it: stacked sections in the default look, the same page every other app built that way has. Publishing REFUSES this (APP_ARTIFACT_BROKEN): an Atelier app that states no `aimeat-level`, or states "fine", and has no `aimeat-register` meta in its head, still has the shell\'s REPLACE-ME placeholder, or names an empty `custom:` register, does not go live. A page whose owner chose "proto" or "plain" owes no register (see below-level).',
    fix: 'Start from a genre, never from the bare shell. `GET /v1/designbook?kind=genre` lists the committed registers and `GET /v1/app-templates/genre-<id>` returns the whole page; every genre already has `<meta name="aimeat-register" content="genre-<id>">`, so a fork passes the gate by construction. Swap the words, sources and images for the app at hand and keep the motion rules. A page that commits to a look of its own names it: `<meta name="aimeat-register" content="custom:<name>">`, where the name says what the register is (custom:game, custom:ledger), never "default". The bare shell is a frame, not a page.',
    appliesTo: ['app', 'publish'],
    severity: 'critical',
    source: 'curated',
    updatedAt: '2026-10-17',
    ...CHECKED,
  }),
  E({
    id: 'namespace-rule',
    title: 'Data your agents wrote is not in the owner\'s namespace',
    symptom: 'The app shows the signed-in owner an empty screen while the data is plainly there: an agent wrote it minutes ago, the owner can see it in their own memory list, and the app\'s list() returns nothing at all. Or a delete answers ok and the record is still there, or an agent\'s update never shows because the owner holds an older copy of the same key.',
    fix: 'An agent writes under ITS own identity (`name#owner@node`), and an app token is role `app`, which gets no automatic owner-scope broadening, so an unscoped read legitimately finds nothing. Name the namespace on every operation: `AIMEAT.data.list({ prefix, ownerScope: true })` covers the owner GHII and every agent of theirs (each item has owner_gaii), `{ agent: "name#owner@node" }` picks one, `AIMEAT.data.getPublic(gaii, key)` reads a specific public record, and `AIMEAT.data.delete(key, { ownerScope: true })` removes a key an agent wrote (check what it answers rather than catching and ignoring it, or a refused delete looks done). When the owner and an agent both hold one key, owner-scope reads return the owner\'s copy. The build specification states this in its platform section `agent-data` (`aimeat_handbook_get { tier: "build-app-atelier/agent-data" }`).',
    appliesTo: ['app', 'auth'],
    severity: 'critical',
    source: 'curated',
    updatedAt: '2026-09-13',
    ...RECHECKED,
  }),
  E({
    id: 'cdn-libs-blocked',
    enforcedBy: 'artifact-lint:collectAssetRefs',
    title: 'CDN libraries are one CSP tightening away from a blank screen',
    symptom: 'A <script src="https://cdn.jsdelivr.net/..."> works today, because the app CSP still allows https script hosts, and the publish answer warns about it. The app goes blank on the day a node tightens its CSP to its own origin.',
    fix: 'Use the node-vendored equivalents under /lib/ and /v1/libs/ (/lib/tailwindcss@4.js, /lib/daisyui@5.css + /lib/aimeat-daisyui-bridge.css, /lib/chartjs@4.js, ...). GET /v1/library-packs lists what the node serves. Load nothing from a CDN.',
    appliesTo: ['app', 'publish'],
    severity: 'critical',
    source: 'curated',
    updatedAt: '2026-09-13',
    ...CHECKED,
  }),
  E({
    id: 'provenance-without-model',
    enforcedBy: 'ai-model-hints:provenanceModelFindings',
    title: 'The AI label says who served the model and not which model',
    symptom: 'The app was published with an `ai_provenance` block that gives `level` (and often `provider`) but no `model`. The public "Origin details" page then shows "Served by openai" and no model row, and nobody can tell from the record which model wrote the app. The node cannot fill the gap: it did not watch the generation, and a publish with the owner\'s own token has no agent record to read a model from. Publishing warns (`app_hints`, pitfall `provenance-without-model`).',
    fix: 'Name your own model in every declaration: `ai_provenance: { level: "ai-generated", model: "openai/gpt-6", provider: "openai" }`, with the id as your provider names it. Take it from your own configuration; do not ask the person. The record is bound to one version, so the next publish is where the model appears.',
    appliesTo: ['app', 'ai', 'publish'],
    severity: 'warn',
    source: 'curated',
    updatedAt: '2026-09-26',
    ...CHECKED,
  }),
  E({
    id: 'hardcoded-theme-colors',
    enforcedBy: 'artifact-lint:checkTheme',
    title: 'Hardcoded colors make the light/dark toggle look broken',
    symptom: 'The login pill\'s mode switch flips <html data-theme> and fires the `aimeat-theme-change` window event, but the app never repaints: users report "the dark/light button does nothing". Publishing warns about hardcoded chrome colours.',
    fix: 'Drive chrome colours off data-theme: the /lib/aimeat-theme.css tokens (what the shells link), daisyUI tokens via the bridge CSS, or your own :root + :root[data-theme="light"] variables. Restore the saved mode before first paint (the shells contain the inline script reading localStorage["aimeat-theme"]). A page that deliberately keeps its own light, a tracker grid or a canvas, says so with `<meta name="aimeat-light" content="fixed">`, which turns the switch off instead of leaving it dead.',
    appliesTo: ['app'],
    severity: 'warn',
    source: 'curated',
    updatedAt: '2026-09-13',
    ...CHECKED,
  }),
  E({
    id: 'body-background-seam',
    title: 'A background gradient on body draws a seam one screen down',
    symptom: 'A full-page gradient ends in a hard horizontal line at exactly one viewport height on any page taller than the window. `background-attachment: fixed` produces the same line by another route.',
    fix: 'The body background propagates to the canvas, so `background-size: 100% 100%` resolves against the root element, not the body. Put the background on an ordinary element that grows with the content: `#app { min-height: 100dvh; background: ... }`.',
    appliesTo: ['app', 'mobile'],
    severity: 'info',
    source: 'curated',
    updatedAt: '2026-09-13',
    ...CHECKED,
  }),

  // ---- whose data it is --------------------------------------------------
  // TaskGrid on orgnode.example, 2026-10-17: a company asked for ONE shared talent database
  // and got an app where every person keeps their own (plan doc-mvcn6c7e4e5q, V7).
  E({
    id: 'team-data-in-personal-memory',
    title: 'A team app built on per-user memory gives every person an empty copy',
    symptom: 'Each person sees only what they entered themselves, while the team expected one shared list: a colleague adds a candidate and nobody else sees it. The cause is that the app keeps the team\'s data in each signed-in person\'s own memory (AIMEAT.data, or memory keys under the person), which is private to that person by design.',
    fix: 'Ask the data map step of the build interview BEFORE building: who opens the app, whose each kind of data is (personal, shared by the team, public), who may change the shared data; then confirm a short scenario with named people and wait for a yes. Write the map as a table with one row per kind of data: what it is, where it is kept, whose it is, who reads it, what happens to it when a member leaves, and whether it is personal data. For each row ask "whose question does this answer?": the group\'s answers go to an organism workspace record; one person\'s own view goes to that person\'s memory; a public list that names no people may be one public record of the owner; what an extension keeps for its own work stays in its extension namespace. Keep team data in ONE organism workspace (AIMEAT.organism read, writeDraft, publish; AIMEAT.organism.findOrCreateWorkspace or the kit\'s workspacePicker picks it on the first run), keep only each person\'s own view in AIMEAT.data, with exactly ONE owner-level key: the pointer to the group the person has open. Ship the group switcher from the first version and keep the open group\'s name on the screen, so a person in two groups always sees which one they are writing to. Limit who opens the app with its open_to setting (signed-in, or organism:<id>). An app already live with team data per person needs the records moved into the workspace once.',
    appliesTo: ['app'],
    severity: 'critical',
    source: 'curated',
    updatedAt: '2026-11-21',
    ...RECHECKED,
  }),

  // ---- auth from an app origin -----------------------------------------
  E({
    id: 'login-is-silent-only',
    title: 'AIMEAT.auth.login() restores a session; AIMEAT.auth.signIn() is the one that asks',
    symptom: 'A custom "Sign in" button calling AIMEAT.auth.login() does nothing when there is no session to restore: login() is silent, returns null and never opens anything. Called from a click, it says so once in the console and names signIn().',
    fix: 'Call `AIMEAT.auth.login()` at start to restore, and `AIMEAT.auth.signIn()` from your own button\'s click handler to sign in: it runs the interactive grant inside the user gesture on an app origin and opens the sign-in dialog elsewhere, resolving to the session or null. The login pill\'s own button calls the same function. Never script a click on the pill: its first button is the language and theme cluster, not Sign In.',
    appliesTo: ['auth', 'app'],
    severity: 'critical',
    source: 'curated',
    updatedAt: '2026-09-13',
    ...RECHECKED,
  }),
  E({
    id: 'handle-both-auth-paths',
    title: 'Show the app from onSession: onLogin alone misses a returning user',
    symptom: 'The app works on first sign-in but shows logged-out UI after a reload: onLogin fires on a fresh interactive sign-in, not on a session restored in the background.',
    fix: 'Active again since 2026-11-21: it was marked outdated on 2026-10-17 because the build specification\'s session section and the aimeat-auth library guide state onSession, and builders still met it. Pass your "session ready" handler as `mountLoginButton(sel, { onSession: ready })`: it runs once for a restore (`restored: true`) and for a sign-in (`restored: false`), so there is one path instead of two. Without onSession, wire both: `AIMEAT.auth.login().then(s => { if (s) ready(s); })` for the restore and `onLogin: ready` for a fresh sign-in, and make ready() safe to run twice. The pill checks a stored session with the node on load and removes it when the node answers with no session, so a stale one does not stay drawn over an app that cannot call anything. When the node cannot be reached, the stored session stays and the app hears \'offline\' with the last identity. On an Atelier page the shell mounts the pill: put the ready code in `AIMEAT.atelier.app({ onReady, onSession })`.',
    appliesTo: ['auth', 'app'],
    severity: 'warn',
    source: 'curated',
    updatedAt: '2026-11-21',
    ...RECHECKED,
  }),
  E({
    id: 'apps-localhost-cross-site',
    title: '*.apps.localhost is another site than localhost: an app does not sign itself in there',
    symptom: 'On a node whose base address is bare localhost, the owner signs in on the node, opens the app on <name>.apps.localhost, and the app stays signed out: its silent sign-in answers login_required, because a browser takes localhost and apps.localhost for two sites and does not send the node\'s cookie to the sign-in frame. The same app signs itself in on aimeat.io (*.apps.aimeat.io is the same site as aimeat.io).',
    fix: 'Do not change the app for this: it is the local address, not the app. Check the app on a node whose apps share its site: a sandbox (pnpm sandbox) runs at aimeat.localhost with apps at apps.aimeat.localhost, where the app signs itself in as on aimeat.io; any local node gets the same with AIMEAT_BASE_URL=http://aimeat.localhost:<port> and AIMEAT_APP_HOST=apps.aimeat.localhost. A browser opens that address; a Node script on Windows does not resolve *.localhost (fetch failed), so it calls localhost or 127.0.0.1 on the same port. On a node at bare localhost, sign in with the sign-in window, or with AIMEAT.auth.loginWithPassword(...) evaluated ON the app origin, and do not reload (an app-origin login() goes through the sign-in frame only).',
    appliesTo: ['auth'],
    severity: 'info',
    source: 'curated',
    updatedAt: '2026-12-14',
    verifiedAt: '2026-12-14',
    verifiedVersion: '4.7.0',
  }),

  // ---- extensions & cortex ---------------------------------------------
  E({
    id: 'three-namespaces',
    title: 'Owner, extension and instance namespaces: never confuse them',
    symptom: 'Translations or settings "not found", an extension reads the wrong store, or a person\'s data kept by an extension is readable by anyone. Classic mistake: reading user data via getPublic("ext:...").',
    fix: 'Owner data (translations, settings, user content) is read via AIMEAT.data.get(key), e.g. AIMEAT.data.get("service.i18n.fi"). Extension data (`ext:{name}`) is written ONLY by the extension and read via the public getter; an instance of an extension has its own `ext:{name}.{instanceId}`. An extension\'s writes are public by default: pass `{ visibility: "private" }` on EVERY ctx.memory.set that holds somebody\'s personal data. An extension action\'s ctx.memory reads its own namespace and never the caller\'s memory, so an app tool backed by an action cannot return the caller\'s own records: give agents app tools that read public or the extension\'s own data, and let the person\'s own agent read their records with the memory tools. A tool for other accounts\' agents needs `public: true` on its action and is published with aimeat_app_tools_publish, action_id `ext:<name>:<action>`; a tool with no pacing and no price is listed only to the owner\'s own agents. The extension is sovereign, cortex trusts the ext API, the app trusts cortex, and no layer bypasses the one below.',
    appliesTo: ['ext', 'cortex'],
    severity: 'critical',
    source: 'curated',
    updatedAt: '2026-11-21',
    ...RECHECKED,
  }),
  E({
    id: 'callext-path',
    enforcedBy: 'action-call-path:actionCallPathRefusal',
    title: 'Extension actions are called at POST /v1/ext/{name}/{action}',
    symptom: 'POST /v1/extensions/{name}/actions/{action} answers 404. That path exists only for GET and PATCH, which read and patch the action\'s script for its installer.',
    fix: 'Call extension actions at POST /v1/ext/{name}/{actionId} (an instance: /v1/ext/{name}/{instanceId}/{actionId}) with AIMEAT.data.action(name, actionId, input), which uses the session when someone is signed in. An action requires a signed-in caller unless its manifest says `public: true`; a public one also answers a visitor, read-only.',
    appliesTo: ['ext'],
    severity: 'warn',
    source: 'curated',
    updatedAt: '2026-10-18',
    ...RECHECKED,
  }),
  E({
    id: 'session-fetch-parsed',
    enforcedBy: 'page-code-lint:sessionFetchFindings',
    title: 'session.fetch returns the parsed envelope, and a refusal is a value, not an error',
    symptom: '`resp.json is not a function`; or the app renders nothing after a 403 because it read `resp.data` from `{ ok: false, error }`.',
    fix: 'Use the value session.fetch resolves to: it is the parsed envelope. Check `res.ok` before `res.data` and show `res.error.message` otherwise; a refusal does not throw. A body that is not JSON (a proxy error page) does reject, so keep a catch.',
    appliesTo: ['app', 'ext', 'cortex'],
    severity: 'warn',
    source: 'curated',
    updatedAt: '2026-10-17',
    ...RECHECKED,
  }),
  E({
    id: 'ext-manifest-strict',
    enforcedBy: 'manifest:buildExtensionRecordFromManifest',
    title: 'Extension/cortex manifests are strict — one missing field fails the install',
    symptom: 'An install is refused wholesale: identity fields not under metadata:, an action missing id/method/path/script, a YAML value with an unquoted colon, or a cortex lib whose api_surface is not a string. The refusal names every missing or malformed field at once (identity fields written at the top level are named as such), and a YAML error names the line and column.',
    fix: 'Extension manifests: name/version/description/author under metadata:, and EVERY action needs id + method + path + script. Cortex manifests are k8s-style (apiVersion: cortex.aimeat.org/v1, kind: Extension, metadata.name + namespace, spec.version) with libs as spec.components type: lib entries with exports (a list) and api_surface (a string; write it as a YAML block scalar). Quote any description that contains a colon, and write schemas in YAML block style. Copy the examples from the build spec (GET /v1/prompts/build-extension).',
    appliesTo: ['ext', 'cortex'],
    severity: 'warn',
    source: 'curated',
    updatedAt: '2026-09-13',
    ...RECHECKED,
  }),
  E({
    id: 'cortex-register-reactivate',
    enforcedBy: 'already-active:alreadyActiveAnswer',
    title: 'Cortex register shape, and PUT to ship new code',
    symptom: 'A cortex install refused for a lib with no bytes (`{ lib: ... }` instead of `{ libs: ... }`), or new code that never reaches the page because activate on an active cortex does nothing.',
    fix: 'Install with `{ manifest, libs: { "file.js": code } }`; every lib component needs its bytes under libs, or the install is refused naming the file. Ship new code with PUT /v1/cortex/:name (over MCP, `aimeat_cortex_install` with `update: true`), which replaces the cortex in place and re-runs its init; activating one that is already active is a no-op, and deactivate then activate brings no new code.',
    appliesTo: ['cortex'],
    severity: 'info',
    source: 'curated',
    updatedAt: '2026-12-20',
    ...RECHECKED,
  }),

  // ---- AI calls from apps ----------------------------------------------
  E({
    id: 'no-max-tokens',
    title: 'Do not cap an AI call\'s output, and read `truncated` on every answer',
    symptom: 'An answer that stops mid-sentence and reads like a model failure. A cap cuts it, and so can a limit the owner saved in their AI settings. The answer then has `truncated: true` (for the call\'s own max_tokens also `capped_at` and a `warning`, which the console shows), and a page that does not read it shows half an answer as the whole one.',
    fix: 'Do not pass max_tokens to AIMEAT.ai.complete(). Every answer has `finish_reason` and `truncated` (true when the provider cut it at a length limit): when truncated is true, show the answer as unfinished or ask again, never as the whole answer. A generation that needs minutes belongs in AIMEAT.ai.job: a text job runs with no cap, a limit the owner saved included, and the record from AIMEAT.ai.job.get() or waitFor() has the same `finish_reason` and `truncated`.',
    appliesTo: ['ai'],
    severity: 'critical',
    source: 'curated',
    updatedAt: '2026-10-19',
    ...RECHECKED,
  }),
  E({
    id: 'long-ai-calls-timeout',
    title: 'A generation that takes minutes is a job, not a held-open request',
    symptom: 'A long completion from the app dies with the tab, the network or a proxy timeout, and the person clicks again and pays twice. The error then contains `jobHint`, and the console names AIMEAT.ai.job once.',
    fix: 'AIMEAT.ai.complete() holds one request open and never retries on its own, so keep it for answers that come back in seconds. For anything longer use `AIMEAT.ai.job.start({ prompt, result_key })` and `AIMEAT.ai.job.waitFor(id)`: the node runs it with the owner\'s key, writes the answer to result_key, and the page can close in between.',
    appliesTo: ['ai'],
    severity: 'warn',
    source: 'curated',
    updatedAt: '2026-09-13',
    ...RECHECKED,
  }),

  // ---- publishing over MCP ---------------------------------------------
  E({
    id: 'edit-published-app',
    title: 'Editing a published app: seed a draft, change it, publish it under the same filename',
    symptom: 'Rebuilding an app from scratch, publishing under a new filename, or looking for the source in aimeat_app_get (which returns the manifest, not the HTML) loses version history and forks the audience.',
    fix: 'aimeat_app_draft_seed copies the live app into a draft on the node; change it with aimeat_app_draft_read / aimeat_app_draft_replace, open its preview_url, and publish with aimeat_app_draft_publish under the SAME filename, which bumps the version. When you need a local copy, GET the app\'s download_url (the stored file). A copy saved from the inline page contains the node\'s serve marks; publishing one still works, because the publish removes those marks before storing and names them in served_marks_removed, but the stored file is the one to edit. To undo a release that broke the app, do not seed and republish by hand: aimeat_app_manage { action: "rollback", filename, version, note } puts that version back as the newest in one call and records why.',
    appliesTo: ['publish'],
    severity: 'info',
    source: 'curated',
    updatedAt: '2026-11-26',
    verifiedAt: '2026-11-26',
    verifiedVersion: '4.3.1',
  }),
  E({
    id: 'display-version-carried',
    enforcedBy: 'version-label:versionLabelFindings',
    title: 'A publish that names no version keeps the old display version',
    symptom: 'The catalogue shows the previous version label (1.1.0) for a page that is 1.2.0: a publish that named no `version` kept the previous label, on the inline, the upload and the draft code paths alike.',
    fix: 'Name the version on every publish (`version` on aimeat_app_publish, aimeat_app_draft_save or aimeat_app_draft_publish), or put `<meta name="aimeat-app-version" content="1.2.0">` in the page\'s head: a publish that names none reads it. A publish that names none, reads none and stores changed bytes says so in its warnings. Check the result with aimeat_app_manage { action: "versions" }.',
    appliesTo: ['publish'],
    severity: 'warn',
    source: 'curated',
    updatedAt: '2026-11-21',
    verifiedAt: '2026-11-21',
    verifiedVersion: '4.3.1',
  }),
  E({
    id: 'app-name-is-its-address',
    enforcedBy: 'new-app-name:newAppNameRefusal',
    title: 'A new app\'s name is its address, chosen once',
    symptom: 'The plan, the draft, the fork or the first publish of a new app answers 400 APP_NAME_INVALID: its filename without .html (`Team Calendar.html`, `team_calendar.html`, `a.b.html`, `x.html`) cannot be a subdomain. The name becomes the app\'s address (<name>.apps.<host>) and the prefix of its memory keys, and it never changes after the first publish.',
    fix: 'Choose the name before you build: plain English words that say what the app does, never a coined brand word, lowercase and joined by hyphens (a-z, 0-9 and -, 2 to 63 characters, no hyphen at either end), e.g. `team-calendar.html`; never `app1`, `test`, `new-app` or words in another language. The refusal\'s `details.suggested` is a name that passes, made from yours; use it only when it still says what the app does. The display `name` says what the app does in plain words a first-time user understands ("Competitor Watch", "Customer Register"): never a coined brand word alone or before a descriptive word, a picture that needs explaining, another company\'s trademark or all capitals; the test is that someone who sees only the name can say what the app does. An app already published keeps its name.',
    appliesTo: ['app', 'publish'],
    severity: 'critical',
    source: 'curated',
    updatedAt: '2026-12-03',
    verifiedAt: '2026-12-03',
    verifiedVersion: '4.4.0',
  }),
  E({
    id: 'syntax-check-that-checked-nothing',
    title: 'A syntax check given no file reports a pass for nothing',
    symptom: '"SYNTAX OK" for a file that was never parsed. `node --check bad.js` correctly exits 1, but `node --check $FILE` with $FILE empty or unset reads empty stdin, parses that, and exits 0 printing nothing, identical to a real pass. One unset variable voids every syntax claim in the session.',
    fix: 'Name the file explicitly and let a read error be an error: node -e \'const f=process.argv[1],s=require("fs").readFileSync(f,"utf8");new (require("vm").Script)(s,{filename:f});console.log("parsed:",f)\' app-script.js',
    appliesTo: ['publish'],
    severity: 'warn',
    source: 'curated',
    updatedAt: '2026-09-13',
    ...CHECKED,
  }),

  // ---- mobile ------------------------------------------------------------
  E({
    id: 'mobile-means-fullscreen',
    title: '"Mobile-optimized" means native full-screen, not trimmed CSS',
    symptom: 'A focused view (chat, editor, wizard) still shares the screen with app chrome on a phone and feels cramped; incremental CSS trims never satisfy.',
    fix: 'Make the active view take the whole screen under @media (max-width:760px): position: fixed; inset: 0 gated on an is-active class, hide the surrounding chrome, and provide a Back affordance. Give a bottom input row `padding-bottom: var(--aimeat-chrome-bottom, 46px)` so it clears the node\'s own bottom marks.',
    appliesTo: ['mobile'],
    severity: 'warn',
    source: 'curated',
    updatedAt: '2026-10-17',
    ...RECHECKED,
  }),
  E({
    id: 'keyboard-viewport',
    title: 'Bottom-pinned inputs hide behind the on-screen keyboard',
    symptom: 'position:fixed;bottom:0 anchors to the LAYOUT viewport; the keyboard shrinks only the visual viewport, so the composer ends up under the keyboard, or a dead gap appears when the height is double-counted.',
    fix: 'The Atelier shell (`shell-atelier`) has interactive-widget=resizes-content in its viewport meta; the Design Book genres do not, so a page forked from a genre adds it. Where a browser does not honour it, size the pane from visualViewport (body top to visualViewport bottom). With resizes-content, dvh ALREADY excludes the keyboard, so never also subtract the keyboard height. Keep a message list pinned to the bottom instead of scrollIntoView({block:"center"}) on the composer. Verify by focusing the input and shrinking the viewport height (780 to 440): the composer bottom should meet the viewport bottom.',
    appliesTo: ['mobile'],
    severity: 'warn',
    source: 'curated',
    updatedAt: '2026-09-13',
    ...RECHECKED,
  }),
  E({
    id: 'grid-track-blowout',
    enforcedBy: 'app-mobile-lint:gridTrackFindings',
    title: 'One wide child inflates a 1fr grid track and the whole page overflows',
    symptom: 'ONE view overflows horizontally on mobile while sibling views are fine — a non-wrapping table/<pre>/long code inside an overflow-x:auto wrapper still pushes the page wide, because the grid track grew to its min-content.',
    fix: 'Use grid-template-columns: ... minmax(0,1fr) and/or min-width:0 on the grid/flex children so the track can shrink and the inner overflow-x:auto actually scrolls. Verify per element at 390px: `[...document.querySelectorAll("body *")].filter(e => e.getBoundingClientRect().right > document.documentElement.clientWidth + 0.5)` must be empty. Do not judge it by scrollWidth: it counts content that overflow hides (MDN, Element.scrollWidth), so under the shells\' body{overflow-x:clip} document.documentElement.scrollWidth can pass while a track is still too wide, and body.scrollWidth can fail (467 against 390) while nothing is visible past the edge.',
    appliesTo: ['mobile'],
    severity: 'warn',
    source: 'curated',
    updatedAt: '2026-12-16',
    ...CHECKED,
  }),
  E({
    id: 'auth-pill-overflow',
    title: 'The login pill next to other header widgets overflows a portrait phone',
    symptom: 'On a ~390px phone the page zooms out and every font renders tiny: an un-shrinkable header row (the pill beside a brand and extra toggles) forces shrink-to-fit.',
    fix: 'mountLoginButton renders compact on every origin by default: signed in, an account button with a popover; signed out, Sign In and one settings trigger. Use the Atelier shell, which mounts the pill in its bar and clips horizontal overflow on its frame. Put no other fixed-width widgets in the bar (the pill already has language and theme) and let flex children shrink (min-width:0). On a page outside the shell, keep body{overflow-x:clip} (clip, NOT hidden, which breaks position:sticky). Verify at 390px and phone landscape per element: `[...document.querySelectorAll("body *")].filter(e => e.getBoundingClientRect().right > document.documentElement.clientWidth + 0.5)` must be empty.',
    appliesTo: ['mobile', 'auth'],
    severity: 'warn',
    source: 'curated',
    updatedAt: '2026-09-13',
    ...RECHECKED,
  }),
  E({
    id: 'fixed-fab-drift',
    title: 'A fixed FAB drifts off-screen when the body scrolls horizontally',
    symptom: 'A position:fixed;right:16px floating button sits past the visible right edge on a phone: the body became horizontally scrollable (usually via a header overflow) and fixed anchors to the wider area.',
    fix: 'Kill the horizontal overflow at its source (shrinkable flex children, no extra fixed-width header widgets) instead of repositioning the FAB, and clip rather than hide the body\'s horizontal overflow.',
    appliesTo: ['mobile'],
    severity: 'info',
    source: 'curated',
    updatedAt: '2026-09-13',
    ...CHECKED,
  }),
  E({
    id: 'flex-nav-wrap',
    title: 'A flex nav/toolbar row with a variable item count overflows on mobile',
    symptom: 'A row of tabs/chips, or a slide-deck pager (prev/next + one dot per slide), fits at a few items but pushes the page wider once the count grows.',
    fix: 'Add flex-wrap:wrap (+ a row-gap) so extra items fold to a second line instead of overflowing. Easy to miss because it only bites past a threshold — a pager that fit at 3 dots overflowed at 9.',
    appliesTo: ['mobile'],
    severity: 'info',
    source: 'curated',
    updatedAt: '2026-07-19',
    ...RECHECKED,
  }),
  E({
    id: 'heavy-widgets-on-a-phone',
    title: 'A desktop rich-text editor behind a phone keyboard is unusable',
    symptom: 'On a phone the WYSIWYG toolbar and its Write/Preview tabs take the space the keyboard leaves, and typing a paragraph means fighting the editor.',
    fix: 'At ≤760px open a plain auto-growing <textarea> and do not load the editor at all (/lib/toastui and similar): decide once at mount with matchMedia("(max-width:760px)").',
    appliesTo: ['mobile', 'app'],
    severity: 'info',
    source: 'curated',
    updatedAt: '2026-09-13',
    ...RECHECKED,
  }),

  // ---- realtime -----------------------------------------------------------
  E({
    id: 'realtime-handlers-before-connect',
    title: 'Register rt.on(...) handlers BEFORE rt.connect()',
    symptom: 'A peer who joined early never appears, or a broadcast from the first seconds is never seen: frames that arrive before a handler exists are not replayed.',
    fix: 'Attach your rt.on(...) handlers first, then call rt.connect(). Since realtime.js v1.3.0 two things forgive the other order: a `joined` handler added after the join is called with it, and a broadcast sent while the socket is still opening is queued and sent when it opens. peer-joined, broadcast and presence frames still are not replayed.',
    appliesTo: ['realtime'],
    severity: 'warn',
    source: 'curated',
    updatedAt: '2026-09-13',
    ...RECHECKED,
  }),

  // ---- sending and scheduling -------------------------------------------
  E({
    id: 'schedule-next-run-needs-the-year',
    title: 'A schedule\'s next-run time without the year reads as this week',
    symptom: 'A schedule with a day-and-month cron shows a next run of "04.08. 21:00", which looks like this week and is next year. A failed one-shot (max_runs 1) no longer does this: the node turns it off and it has no next run.',
    fix: 'Print the year whenever you show a schedule\'s next-run time outside a month grid, and show lastRunResult and lastRunError beside it. A schedule that is off has no nextRunAt: show it as finished or failed from lastRunResult, never as upcoming.',
    appliesTo: ['app'],
    severity: 'warn',
    source: 'curated',
    updatedAt: '2026-10-19',
    ...RECHECKED,
  }),

  // ---- the words 4.0 checks ------------------------------------------------
  E({
    id: 'undeclared-scope-words',
    enforcedBy: 'scope-needs:undeclaredScopeFindings',
    title: 'From 4.0 a route the app calls refuses a scope its aimeat-scopes does not name',
    symptom: 'On a 4.0 node a signed-in app gets 403 SCOPE_DENIED from routes that answered on 3.x: an extension action (/v1/ext/..., AIMEAT.iam, AIMEAT.webhook, a cortex lib that calls one), the agent list (AIMEAT.agents.list, /v1/agents), organism workspaces (AIMEAT.organism.workspaces, AIMEAT.intake.listForms), schedules (POST /v1/schedules, AIMEAT.refinery.schedule), a schedule edit (PATCH /v1/schedules/:id), or an image or file that is not public read from /v1/pub with the visitor\'s token (a workspace document\'s images stay empty). The publish answer warns with the word and the line that needs it.',
    fix: 'Name every scope the code needs in `<meta name="aimeat-scopes">`, beside the four the app already uses: ext:invoke for an extension action, agent:read for the agent list, task:write for a task or a new schedule, workflow:write for a schedule edit, organism:read for an organism\'s workspaces, organism:invite for workspace access, social:write for a new realtime room, storage:read for a file from /v1/pub that is not public. Declaring replaces the default set, so keep memory:read memory:write storage:read storage:write in it. An app published before the node moved to 4.0 kept these scopes by itself (aimeat_app_manage scope_allowance names them); declaring them is still the fix, and a new app gets nothing kept. Three more scopes are refused on every node and no app ever kept them, so the publish answer names them too: memory:delete for AIMEAT.data.delete, ai:use for an AI call (AIMEAT.ai.complete, stream, job.start, a /v1/ai/... route), and contract:spend for a checkout (openCheckout, buyOffer, payByCard). An app that sells its OWN subscription with AIMEAT.commerce.subscribe(ext, plan) needs no spend word when the extension `ext` names the app in its manifest (`"config": { "app": { "default": "<owner>/<app file>" } }`); without that line, or for another app\'s plan, the open answers 403 NOT_THIS_APPS_PRODUCT.',
    appliesTo: ['app', 'publish'],
    severity: 'warn',
    source: 'curated',
    updatedAt: '2026-11-25',
    ...CHECKED,
  }),

  // ---- an agent the app brings with it ---------------------------------------
  E({
    id: 'bundled-agent-block',
    enforcedBy: 'bundled-crews:decideBundledCrews',
    title: 'An app declares the agent it brings in one aimeat-crews block in its own HTML',
    symptom: 'The app publishes and shows no agent, a package made from it installs with no agent, or the publish answer carries an app_hints entry about the aimeat-crews block. The usual causes: the definition was sent only in the publish request (a package reads only the page), the block is not valid JSON, or a task has no {{ctx.prompt}}.',
    fix: 'Put `<script type="application/json" id="aimeat-crews">[ ... ]</script>` in the page, a list of at most five definitions. One definition: `agent_name` (3 to 32 lowercase letters, digits and hyphens, starting with a letter), `description` (one or two sentences the owner reads before approving), `scopes` (the permissions the job needs), `agents` (the crew: each with `role`, `goal`, optional `backstory`, `tools`, `skills`) and `tasks` (each with `description`, `expected_output` and `agent`, the role that does it). At least one task description contains {{ctx.prompt}}, which is replaced by the request the agent was given. Publish without cortex_agents and the block is the declaration on every route: a plain publish, a draft and a package. The definition is data: the node validates it and never runs code from the app. A person adds the agent from the app\'s page in the App Catalog, or their AI does with aimeat_app_manage { action: "agent_deploy" }; it reaches them as a proposal, and nothing exists until they approve it. Read the node skill node:aimeat-app-agents for a whole example.',
    appliesTo: ['app', 'publish'],
    severity: 'warn',
    source: 'curated',
    updatedAt: '2026-11-11',
    verifiedAt: '2026-11-11',
    verifiedVersion: '4.3.0',
  }),
  E({
    id: 'bundled-agent-permissions',
    enforcedBy: 'bundled-crews:crewPermissionFindings',
    title: 'A bundled agent holds only the permissions its definition asks for',
    symptom: 'The owner approved the agent, its first task ends as refused, and the agent\'s refusals name a permission. Or the publish answer carries an app_hints entry saying the agent names tools and asks for no permissions.',
    fix: 'List what the job needs in `scopes` beside `agent_name`, for example ["organism:read", "task:write"]. A proposal asks the owner for exactly those, plus memory:read and memory:write, which the crew runtime needs for itself. `*` and the permissions an owner grants one by one (account:security and the like) are never taken from an app; the answer names them in scopes_left_out and the owner can grant them on the agent\'s page. Ask for the smallest list that does the job: the owner reads it before approving. aimeat_app_manage { action: "agent_status" } shows the permissions a proposal would ask for.',
    appliesTo: ['app', 'publish'],
    severity: 'warn',
    source: 'curated',
    updatedAt: '2026-11-11',
    verifiedAt: '2026-11-11',
    verifiedVersion: '4.3.0',
  }),

  // ---- page code read at publish (services/app/internal/page-code-lint.ts) ----------
  // Each one was a learned entry builders met more than once; the publish answer now names it.
  E({
    id: 'html-comment-closes-early',
    enforcedBy: 'page-code-lint:commentCloseFindings',
    title: 'An arrow inside an HTML comment closes it, and the rest shows on the page',
    symptom: 'Text from a head comment (a version history, a note) shows at the top of the live page. A comment ends at its FIRST `-->`, so a relation written as an arrow (draft-->review) closes it early. The publish answer warns.',
    fix: 'Write relations in words inside HTML comments. Open the app signed out and read its body text once after publishing.',
    appliesTo: ['app', 'publish'],
    severity: 'warn',
    source: 'curated',
    updatedAt: '2026-11-21',
    verifiedAt: '2026-11-21',
    verifiedVersion: '4.3.1',
  }),
  E({
    id: 'offline-parts-other-origin',
    enforcedBy: 'page-code-lint:offlineOriginFindings',
    title: 'An offline app loads every part from its own address',
    symptom: 'The app declares aimeat-offline and opens with no connection, but without its styles, a library or a font: the offline worker keeps only what the app\'s own address serves. The publish answer warns with the hosts.',
    fix: 'Load every library, stylesheet and font with a path on this node (/lib/…, /v1/libs/…), never a full address or a CDN.',
    appliesTo: ['app', 'mobile'],
    severity: 'warn',
    source: 'curated',
    updatedAt: '2026-11-21',
    verifiedAt: '2026-11-21',
    verifiedVersion: '4.3.1',
  }),
  E({
    id: 'leaflet-l-shadowed',
    enforcedBy: 'page-code-lint:leafletFindings',
    title: 'Do not name a page variable L on a page that loads Leaflet',
    symptom: 'L.map is not a function, or the map never draws: the page declared its own `L`, which replaced Leaflet\'s global. A popup built from a template string with values renders them as HTML. The publish answer warns.',
    fix: 'Name your own variables anything but L. Build a popup from a DOM element, or escape every value with AIMEAT.escapeHtml.',
    appliesTo: ['app'],
    severity: 'warn',
    source: 'curated',
    updatedAt: '2026-11-21',
    verifiedAt: '2026-11-21',
    verifiedVersion: '4.3.1',
  }),
  E({
    id: 'keyframe-hides-under-less-motion',
    enforcedBy: 'page-code-lint:keyframeHideFindings',
    title: 'On a kit page, a keyframe must not carry an element\'s visibility',
    symptom: 'A toast or a badge never appears for a person with reduced motion on, or after the kit\'s Less-motion switch: the kit runs every animation in 1 ms, and a keyframe that ends hidden with fill forwards or both holds that frame. The publish answer warns.',
    fix: 'Keep the element visible in its own rule, let the keyframe only bring it in (fill backwards), and take it away with a class and a transition. Check with reduced motion emulated and with document.documentElement.dataset.akMotion = "less".',
    appliesTo: ['app'],
    severity: 'warn',
    source: 'curated',
    updatedAt: '2026-11-21',
    verifiedAt: '2026-11-21',
    verifiedVersion: '4.3.1',
  }),
  E({
    id: 'body-first-child-is-node-block',
    enforcedBy: 'page-code-lint:bodyPositionFindings',
    title: 'Find the app\'s root by id, never by its position in the body',
    symptom: 'On a search-visible app the node opens the body with the app\'s name and description (#aimeat-app-body) while the page loads, and removes it just before DOMContentLoaded. Code that reads document.body.firstElementChild early, or CSS on body > :first-child, meets that block. The publish answer warns.',
    fix: 'Find your root by id (document.getElementById("app")), do work that needs the final page in DOMContentLoaded or later, and keep script-src \'self\' in any CSP the app declares.',
    appliesTo: ['app', 'publish'],
    severity: 'info',
    source: 'curated',
    updatedAt: '2026-11-21',
    verifiedAt: '2026-11-21',
    verifiedVersion: '4.3.1',
  }),
  // ---- faults of generated code (wish-publish-lint-checks-for-the-faults-of-generated-code) ----
  E({
    id: 'key-in-page-source',
    enforcedBy: 'generated-code-lint:secretFindings',
    title: 'An API key in the page is public: the publish refuses it',
    symptom: 'A page carries an API key, a token or a private key (sk-…, AKIA…, ghp_…, xoxb-…, sk_live_…, a PEM private key) so it can call a service from the browser. Every visitor can read the published page, so the key would be public at publish, and the publish is refused with APP_ARTIFACT_BROKEN.',
    fix: 'Store the key as a secret (aimeat_secret_set, bound to the host it is for) and call the service through an extension action that names {{secret:NAME}}, so the key stays on the node. Revoke the key at its provider, because it already left your machine in the file.',
    appliesTo: ['app', 'publish'],
    severity: 'critical',
    source: 'curated',
    updatedAt: '2026-11-26',
    verifiedAt: '2026-11-26',
    verifiedVersion: '4.3.1',
  }),
  E({
    id: 'html-built-from-values',
    enforcedBy: 'generated-code-lint:htmlSinkFindings',
    title: 'Build markup from values with textContent or AIMEAT.escapeHtml, never raw',
    symptom: 'The page reads data from outside itself (AIMEAT.data, a fetch, a form field, the address) and writes values into innerHTML, outerHTML, insertAdjacentHTML or document.write with no escape anywhere. A value that holds markup, such as a record another member wrote, then runs as part of the page (cross-site scripting). The publish answer warns.',
    fix: 'Set text with textContent, build elements with createElement, or wrap every value in AIMEAT.escapeHtml(value) before it goes into a template string. For the text of received HTML (a mail body, a feed item) use new DOMParser().parseFromString(html, "text/html").body.textContent: an element of the page given that HTML through innerHTML runs its image onerror on the app\'s page, even when the element is never shown.',
    appliesTo: ['app'],
    severity: 'warn',
    source: 'curated',
    updatedAt: '2026-11-26',
    verifiedAt: '2026-11-26',
    verifiedVersion: '4.3.1',
  }),
  // ---- taking money (wish-stripe-maksujen-nopea-k-ytt-notto-sovelluksiin-maksupohja-ja) ----
  E({
    id: 'own-payment-check',
    enforcedBy: 'page-code-lint:paymentLinkFindings',
    title: 'Sell one thing once with the app\'s products, never with a payment link and a check of your own',
    symptom: 'An app sells a card, a level or a document to a buyer with no account, and the build grows an outside payment link, an extension that reads the payment provider with a key of its own, a signing key in the extension\'s config, and a second app that only receives the return from the card page because a payment link returns to one fixed address. Each piece is one more place where a paid thing opens without a payment, and the return detour exists only because the link cannot name the page that sold.',
    fix: 'The owner declares products (aimeat_app_manage action products_set, open: true). The page calls AIMEAT.commerce.finishPurchase() on every load, isPaid(product, ref) to decide what to show and buyProduct(product, { ref }) to sell: the card page is on the owner\'s own Stripe account and returns to the page that opened it. What the server hands out is gated in the app\'s extension on ctx.caller.purchases. Read the build section `payments` or skill aimeat-app-payments first; the template comp-paid-once is the pattern.',
    appliesTo: ['app', 'ext'],
    severity: 'critical',
    source: 'curated',
    updatedAt: '2026-12-01',
    verifiedAt: '2026-12-01',
    verifiedVersion: '4.3.1',
  }),
  E({
    id: 'live-check-accepts-test-path',
    title: 'A check of a live sale must fail when a test or demo path still opens the paid thing',
    symptom: 'The live check of a paid app passes every step, because its script expects the owner\'s demo or test path to open the paid thing. On the live address that path is the hole: anyone who finds it has the paid thing for free. The check measured that the shortcut works, when it had to measure that it is closed.',
    fix: 'Write no test or demo unlock in the app. Test with the owner\'s Stripe test key: the node marks every such purchase as a test purchase and answers it as not paid (reason TEST_PURCHASE) from the day a live key is stored. When you check a live sale, assert the refusals: a purchase that was never paid, an invented purchase id and a test purchase each open nothing, and only a paid one does. Read aimeat_app_manage action sale_check before the sale opens.',
    appliesTo: ['app', 'ext'],
    severity: 'critical',
    source: 'curated',
    updatedAt: '2026-12-01',
    verifiedAt: '2026-12-01',
    verifiedVersion: '4.3.1',
  }),
  E({
    id: 'test-card-proves-no-live-payment',
    title: 'A test card cannot prove the live payment: the first real purchase is watched',
    symptom: 'Every step of a paid app works with the payment provider\'s test card, the app is called ready, and the path a real card takes (a live payment, the return, the paid thing opening) has never run. A wrong live key, a missing webhook or a price the provider refuses shows only when the first customer pays.',
    fix: 'After the owner stores the live key, read sale_check (it names a test key, a missing webhook and a price below the provider\'s minimum). Then one real purchase is made from a browser that is not signed in, the paid thing is seen to open, and the payment is refunded at the provider; the purchase then answers REFUNDED. Tell the owner this step is theirs and that it moves real money for a moment.',
    appliesTo: ['app'],
    severity: 'warn',
    source: 'curated',
    updatedAt: '2026-12-01',
    verifiedAt: '2026-12-01',
    verifiedVersion: '4.3.1',
  }),
  ...PAGE_CHECK_PITFALLS,
];

/** Full entries, optionally including outdated ones (default: active only). */
export function getAppdevPitfalls(opts?: { includeOutdated?: boolean }): AppdevPitfallEntry[] {
  if (opts?.includeOutdated) return APPDEV_PITFALLS;
  return APPDEV_PITFALLS.filter(p => p.status !== 'outdated');
}

export interface AppdevPitfallIndexEntry {
  id: string;
  title: string;
  appliesTo: AppdevPitfallScope[];
  severity: AppdevPitfallEntry['severity'];
  source: 'curated';
  verifiedAt: string | null;
  verifiedVersion: string | null;
}

/** Compact index (no symptom/fix bodies) for overview surfaces and pickers. */
export function getAppdevPitfallIndex(opts?: { includeOutdated?: boolean }): AppdevPitfallIndexEntry[] {
  return getAppdevPitfalls(opts).map(p => ({
    id: p.id, title: p.title, appliesTo: p.appliesTo, severity: p.severity, source: p.source,
    verifiedAt: p.verifiedAt ?? null, verifiedVersion: p.verifiedVersion ?? null,
  }));
}

/** Facet counts (per applies-to scope and per severity) so agents can page deliberately. */
export function getAppdevPitfallFacets(entries?: AppdevPitfallEntry[]): {
  applies_to: Record<string, number>;
  severity: Record<string, number>;
} {
  const list = entries ?? getAppdevPitfalls();
  const applies_to: Record<string, number> = {};
  const severity: Record<string, number> = {};
  for (const p of list) {
    for (const scope of p.appliesTo) applies_to[scope] = (applies_to[scope] ?? 0) + 1;
    severity[p.severity] = (severity[p.severity] ?? 0) + 1;
  }
  return { applies_to, severity };
}
