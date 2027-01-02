/**
 * @file libs.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Serves browser helper libraries used by AIMEAT apps, including auth, data, storage, social, wallet, and capability clients.
 * @structure libsRouter route registration — a data-driven loop over SDK_LIB_NAMES + explicit auth
 *   (OIDC-provider prelude) and portfolio-standalone routes, all serving committed esbuild-IIFE
 *   bundles from src/static/sdk-libs/dist/ via sdkLibSource(); the /v1/libs catalogue; the dev harness.
 * @usage app.use(libsRouter(config, storage)) from the server setup.
 * @version-history
 * 2027-01-02 - GET /v1/libs answers in the response envelope; `libraries` and `packs_index` stay beside it for one release (Core 2027-01, HTTP-01).
 * 2026-12-29 - aimeat-tour.js: the kit's guided tour alone (sdk-libs/tour/).
 * 2026-12-23 - The sign-in link by email is offered when mailIsOn() says the node sends mail (config/smtp.ts; security review portion 50, C3).
 * v2.27.0 - 2026-12-21 - The aimeat-auth prelude says whether the node refuses sign-in from an app's own address (appSignInRefused, auth.app_origin_sign_in_refuse), which the library follows (auth/app-sign-in.js).
 * v2.26.0 - 2026-12-20 - aimeat-picture.js joins SDK_LIB_NAMES: a picture picked or taken, made smaller with its location data dropped, and stored (AIMEAT.picture).
 * v2.25.0 - 2026-12-20 - aimeat-datafile.js joins SDK_LIB_NAMES: a person's data out as JSON or CSV, and a file back in, checked before it is saved (AIMEAT.datafile).
 * v2.24.0 - 2026-12-19 - A served library answers Cache-Control: no-cache in place of no-store, so a browser keeps it and a repeat load is a 304 with no body.
 * v2.23.0 - 2026-12-15 - aimeat-embed.js joins SDK_LIB_NAMES: an app hosts an application of its own address (AIMEAT.embed).
 * v2.22.0 - 2026-12-08 - aimeat-app-space.js joins SDK_LIB_NAMES: an app's own space (AIMEAT.appSpace).
 * v2.21.0 - 2026-12-02 - The aimeat-auth prelude carries the band beside the sign-in dialog (signInBand: auth.sign_in_band, _background, _text_color and _image), or null when the operator set neither a word nor a picture.
 * v2.20.0 - 2026-11-28 - The aimeat-auth prelude carries the node's public contact address (operatorContact, the first site.contacts email), which the password reset step names for an account without an email.
 * v2.19.0 - 2026-11-14 - The aimeat-header prelude says what the bar needs from the node (headerPrelude: the Learn link, a customer's node, a signed-in-only node).
 * v2.18.0 - 2026-11-11 - The aimeat-auth prelude carries the operator's sign-in dialog texts per language (signInTexts: auth.sign_in_title_*, auth.sign_in_line_*).
 * v2.17.0 - 2026-11-10 - Serves aimeat-offline.js (an app opens and keeps working with no connection).
 * v2.16.0 - 2026-11-01 - Serves aimeat-parties.js, which answered 404 since D4 shipped it (WP9d).
 * v2.16.0 - 2026-11-02 - The aimeat-auth prelude carries the sign-in policy (passwordSignIn, twoStepRequired), which the sign-in dialog reads.
 * v2.15.0 - 2026-10-31 - The aimeat-auth prelude says whether the sign-in dialog opens on the emailed link (linkFirst, a store-bought node; v28 #7).
 * v2.14.0 - 2026-10-05 - Serves aimeat-validate.js (input checked against a JSON Schema, messages per field).
 * v2.13.0 - 2026-09-29 - Serves aimeat-labels.js (content classification, TARGET-082 V5).
 * v2.12.0 - 2026-09-29 - The aimeat-auth prelude says whether the node sends mail (emailLogin), so the
 *   sign-in modal offers the emailed sign-in link only where it can arrive.
 * v2.11.0 - 2026-09-29 -Serve aimeat-refinery.js: an app's side of the mail refinery the node runs.
 * v2.10.0 - 2026-09-28 - Serve aimeat-webhook.js: an app sends to or reads an owner-allowlisted URL.
 * v2.9.0 - 2026-09-18 - Serve calendar computation and paged printing libraries.
 * v2.8.0 - 2026-09-15 - aimeat-push.js joins SDK_LIB_NAMES: an installed app turns on notifications
 *   for its own origin (register /sw.js, permission, VAPID key, subscribe), holding `push:receive`.
 * v2.7.0 - 2026-09-08 - aimeat-onto.js joins SDK_LIB_NAMES, the second time a lib was built and
 *   listed in the packs table but not here (rows, 2026-08-29, was the first).
 * v2.6.0 - 2026-09-05 - New library aimeat-living.js: the living document — ONE JSON record
 *   (arrangement plus a dependency graph of values, formulas with units, controls, bindings,
 *   sentences, a statechart and live sources) mounted as a screen where touching one thing moves
 *   everything that stood on it. It computes in the browser and makes no call of its own; KaTeX
 *   is fetched from this node only when a formula is printed.
 * v2.4.0 - 2026-08-29 - aimeat-rows.js joins SDK_LIB_NAMES. It was built and committed on the same
 *   day and served 404 on prod, because the build registry and this list are two lists.
 * v2.5.0 - 2026-09-02 - New library aimeat-assets.js: the asset manager (one manifest per app as
 *   one memory key, files in storage, the browser-side atlas packer, sound export, texts).
 * v2.4.0 - 2026-09-02 - New library aimeat-phaser.js: the Phaser 4 base (boot, packs, saves,
 *   controls, menus, levels, the settings page). It loads Phaser from this node and reaches the
 *   node only through the data and auth libraries the app loaded (wish-phaser4-design-book-page).
 * v2.3.0 - 2026-08-27 - New library aimeat-atelier.js: the Atelier track's UI kit (app shell,
 *   hero, KPI row, tabs, bottom navigation, designed empty/loading states). It makes no network
 *   calls; its look comes entirely from the --ak-* contract in /lib/aimeat-atelier.css.
 *   Registered as a route and in the library-pack registry (TARGET-074).
 * v2.0.0 - 2026-08-24 - The auth lib's provider prelude also carries the LISTED SSO connections
 *   (BR-04 R12), read from storage at serve time — hidden connections never reach the modal.
 * v2.2.0 - 2026-07-28 - New library aimeat-game.js: the general-purpose gamification UI kit
 *   (menus, screens, overlays, rails, meters, the clickable score breakdown, badges, coming-soon
 *   cards, counters, streaks, leaderboards, stat grids, tables, showcase cards). It makes no
 *   network calls; its look comes entirely from the --ag-* contract in /lib/aimeat-game.css.
 *   Registered as a route and in the library-pack registry.
 * v2.1.0 - 2026-07-28 - New library aimeat-exchange.js: the EXCHANGE marketplace from a browser —
 *   browse/search listings, publish + manage your own supply, provider lineage (who called, and
 *   whether from an app or an agent), contracts, outbound spend, accrued earnings, and the demand
 *   side (needs + bids). Registered as a route and in the library-pack registry.
 * v2.0.0 - 2026-07-19 - SDK-libs migration Phase 5: every browser lib is now authored as
 *   componentized JSDoc-typed ESM under src/static/sdk-libs/ and esbuild-bundled to an IIFE served at
 *   the same URL. Removed all 23 JS-in-a-template-string generators (lib-*.ts, libs/auth-lib-part*.ts,
 *   libs/audio-lib-part2.ts) + the ?impl=legacy branches; routes are now a loop over SDK_LIB_NAMES.
 * v1.38.0 - 2026-07-16 - New library aimeat-workflows.js: the Agent Workflows client
 *   (list/get/save/remove defs, run signals|full + sandbox, runs/health/blueprint, cancel) incl.
 *   the human-in-the-loop surface (pendingInputs + answer + watchRun over the aimeat-live
 *   'workflows' domain, polling fallback). Registered as a route, in the pack registry
 *   (library-packs/sdk.ts), and in the dev test-harness.
 * v1.37.0 - 2026-07-16 - /v1/libs catalogue is now DERIVED from the library-pack registry
 *   (src/data/library-packs.ts, Library Acceleration Program Phase 1) instead of a hardcoded
 *   list — same fields (name/url/description/size_estimate/include/requires), plus a
 *   packs_index pointer to GET /v1/library-packs (per-lib AI docs + changelogs). Lib routes
 *   themselves unchanged.
 * v1.36.0 - 2026-07-14 - New library aimeat-agentface.js (Agent Face phase 2): publish the app's
 *   markdown read-surface (the public apps.{filename}.agentface record, served on the app URL for
 *   Accept: text/markdown) in one call — AIMEATAgentFace.publish(markdown | { title, sections }),
 *   filename from an explicit { app } option / <meta name="aimeat-app"> / the /v1/apps path.
 *   Registered as a route, in the /v1/libs catalogue, and in the dev test-harness.
 * v1.35.0 - 2026-07-14 - New library aimeat-commerce.js (TARGET-033): checkout sessions over
 *   /v1/commerce/*, offer price reading, money formatting in 6-decimal micro-units (same
 *   convention as utils.js fmtMoney), x402-style 402 accepts surfaced on thrown errors, and the
 *   TARGET-034 app-tool draft convention (manifest read + forward-compatible invoke). Registered
 *   as a route, in the /v1/libs catalogue, and in the dev test-harness.
 * v1.34.0 - 2026-07-13 - aimeatAuthLib source extracted to src/routes/libs/auth-lib*.ts
 *   (max-file-lines); libsRouter routes + /v1/libs catalogue unchanged.
 * v1.33.0 - 2026-07-10 - aimeat-auth.js: first-social-login dead ends explained. The username-choice
 *   modal handles the new pending mode 'link_existing' (an account claims the email but never verified
 *   it — a notice explains the one-time password sign-in that verifies + links, instead of dead-ending
 *   at "username taken"); an expired/missing pending (?aimeat_signup=1 with no cookie) shows a "click
 *   Continue with Google again, no password needed" notice instead of silently falling to the password
 *   form. New modal i18n keys: signupLinkTitle/Intro/Hint/SignInBtn, signupExpiredTitle/Body/OkBtn.
 * v1.32.0 - 2026-07-08 - aimeat-auth.js: recover legacy/unverified accounts during sign-in. api() now
 *   preserves error.code/error.details on thrown errors; the sign-in modal catches EMAIL_NOT_VERIFIED
 *   (correct password but no verified email) and opens a complete-account flow — enter/confirm an email
 *   (POST /v1/ghii/login/attach-email), enter the code (POST /v1/ghii/verify-email), then it re-runs the
 *   password login for a normal owner session. New modal i18n keys: completeAccountTitle/Desc/DescResend,
 *   sendVerificationCode, enterCodeTitle/Desc, confirmAndSignIn, emailVerifiedSigningIn, errEmailInvalid,
 *   errCodeRequired (and verificationCodeLabel since 2026-12-23). Fixes legacy pre-email-mandate accounts being locked out with no way to add an email.
 * v1.31.0 - 2026-07-07 - New library aimeat-live.js (TARGET-012): a served, app-facing realtime
 *   helper wrapping the node SSE transport (POST /v1/events/ticket -> GET /v1/events) behind
 *   AIMEAT.live.subscribe(domains, fn) — one shared owner-scoped connection, selective re-fetch,
 *   no polling/F5. Integrates with the aimeat-auth session (ticket via session.fetch). Listed in /v1/libs.
 * v1.30.0 - 2026-07-07 - aimeat-auth.js: loginWithPassword exposes session._keyCredentials (first-login
 *   durable creds, TARGET-011); logout() on an app origin now ends the SHARED apex session via the
 *   same-site bridge (?mode=logout) so EXIT sticks across the M-ROOM / LOOM / DROP family.
 * v1.29.0 - 2026-07-02 - New libraries: aimeat-organism.js (normalized workspace read + draft/publish
 *   client) and aimeat-editor.js (CodeMirror 6 markdown editor with toolbar + split live preview);
 *   aimeat-markdown gains renderRich/renderToString. Catalogue now lists aimeat-markdown (route
 *   existed but the /v1/libs listing omitted it) + the two new libraries.
 * v1.28.0 - 2026-07-02 - aimeat-auth.js owner-session refresh() now reconciles `owner` + `ghii` from the
 *   refreshed (authoritative) JWT when it is for a different owner than the persisted session — fixes a
 *   stale identity after an OAuth sign-in as a different user without a clean logout (boot restored the
 *   old session, refreshed the token/displayName, but left owner/ghii showing the previous account).
 * v1.27.0 - 2026-07-02 - First-time social-signup modal now lets the user pick their DISPLAY NAME too
 *   (editable, pre-filled from the provider claim), not just the permanent username; finalize POST
 *   sends { username, displayName } and the backend falls back to the provider name when blank. New
 *   modal i18n keys: signupDisplayNameLabel, signupDisplayNameHint.
 * v1.26.0 - 2026-07-01 - aimeat-auth.js sign-in modal renders one social-login button per enabled OIDC
 *   provider (Google + Casdoor + Microsoft Entra ID), baked from config via AUTH_PROVIDERS/PROVIDER_ICONS
 *   instead of the single GOOGLE_LOGIN_ENABLED flag; a delegated handler navigates to
 *   /v1/ghii/login/<id>. The one-time username-choice modal + finalize are now provider-aware (reads
 *   `provider` from /v1/ghii/login/pending, POSTs /v1/ghii/login/<provider>/finalize). New modal i18n
 *   keys: casdoorSignIn, entraSignIn.
 * v1.25.0 - 2026-06-29 - aimeat-auth.js createSession() also coerces `ghii` to a string (or null) at the
 *   session boundary — some writers persisted the server's whole ghii object ({ghii,username,display_name})
 *   instead of the canonical string, which re-hydrated on every boot and broke ghii.split('@') (workspace
 *   createdBy → "request access to your own workspace"). Same one-funnel fix as the owner coercion.
 * v1.24.0 - 2026-06-29 - aimeat-auth.js createSession() coerces `owner` to a string (or null) at the
 *   session boundary — a non-string owner (from an object login payload / stored value) crashed views
 *   that call owner.split (the identicon avatar). Defense-in-depth with the per-call minidenticon guard.
 * v1.23.0 - 2026-06-28 - aimeat-auth.js: (1) owner session refresh() adopts the display_name the
 *   server now returns from /v1/auth/refresh, so the apex login pill picks up profile edits without a
 *   re-login. (2) new auth.updateSessionMeta(patch) + a 'session-updated' event re-render the pill
 *   live after a profile save. (3) the light/dark THEME TOGGLE now lives inside the pill (both
 *   signed-in and signed-out states) so every embedding app inherits it for free; self-contained
 *   (data-theme + 'aimeat-theme' localStorage) and fires 'aimeat-theme-change' to sync the SPA.
 *   New pill i18n keys: themeToDark/themeToLight.
 * v1.22.0 - 2026-06-26 - aimeat-auth.js login pill shows the owner's DISPLAY NAME, falling back to
 *   the GHII when none is set. The H-2 silent bridge now returns display_name, threaded through
 *   restoreSessionFromAppOrigin → _buildAppSession so an app-origin pill (e.g. Pesupossu) reads a
 *   human label instead of the raw "owner@node-id".
 * v1.21.0 - 2026-06-25 - aimeat-auth.js: apps can declare the scopes they need via
 *   <meta name="aimeat-scopes" content="…">. The H-2 silent bridge + consent popup now request the
 *   declared set (falling back to APP_DEFAULT_SCOPES), so e.g. an AI app adds "ai:use" to spend the
 *   owner's AI budget while non-declaring apps are unchanged. authorize still validates every scope.
 * v1.20.0 - 2026-06-25 - aimeat-auth.js: one-time username choice for first-time Google users. A
 *   brand-new Google account is no longer auto-created from the email local-part; the callback bounces
 *   back with ?aimeat_signup=1 and showGoogleSignupModal() prompts for a username (suggested, editable,
 *   live-validated) with a permanence warning, then POSTs /v1/ghii/login/google/finalize. New modal
 *   i18n keys: signupTitle/Intro/EmailNote/UsernameLabel/SuggestedHint/PermanentWarning/Available/
 *   Taken/Invalid/CreateBtn/Creating/CancelBtn.
 * v1.19.0 - 2026-06-20 - aimeat-auth.js seamless SSO on app origins (H-2): when the SDK runs on a
 *   *.apps.<domain> host (where the host-only cookie is unreachable), AIMEAT.auth.login() + refresh()
 *   pull a scoped grant token via the same-site silent bridge (hidden iframe → apex), so an app like
 *   Sanomat is logged in with no separate login. The bridge targets the baked-in APEX_URL (NOT
 *   NODE_URL, which is location.origin = the APP origin on http/https). mountLoginButton re-renders on
 *   the 'login'/'logout' events so the button updates after the async silent login (no opts.onLogin to
 *   avoid a reload loop), and on an app origin with no session it kicks off the silent bridge ITSELF
 *   (so an app that only calls mountLoginButton, never auth.login(), still auto-logs-in). Concurrent
 *   callers share one in-flight bridge. isAppOrigin / silentAppToken / restoreSessionFromAppOrigin.
 * v1.18.0 - 2026-06-20 - Sign-in modal submits on Enter from any field (username/password/
 *   display name), unless the button is mid-request.
 * v1.17.0 - 2026-06-20 - Sign-in modal shows a "Continue with Google" button when the node
 *   has Google sign-in configured (GOOGLE_LOGIN_ENABLED baked in from config). The button
 *   navigates to /v1/ghii/login/google; the node sets a refresh cookie on callback and the
 *   SPA boots logged-in. New modal i18n keys: orLabel, googleSignIn.
 * v1.16.0 - 2026-06-09 - Sign-in modal (showLoginModal) gains a self-contained EN/FI
 *   language switcher. The modal now loads its own translations (same 'aimeat-lang'
 *   key + cookie as the header) and re-renders in place on switch, so it shows/lets
 *   you change the language even when shown standalone without the canonical header.
 * v1.15.0 - 2026-06-03 - aimeat-auth.js boot restores a session from the httpOnly refresh
 *   cookie alone (no localStorage) so a browser an agent authenticated with an owner access
 *   token shows as logged in. (Agent access tokens, Phase 3b.)
 * v1.14.0 - 2026-06-03 - mountLoginButton: add hook classes (aimeat-auth-pill/-dot/
 *   -label/-ghii/-logout) so the logged-in pill can go compact on mobile (theme.css
 *   hides label+ghii, keeping the dot + Logout). Pill markup/styles otherwise unchanged.
 * v1.13.0 - 2026-06-03 - aimeat-auth.js owner sessions now refresh via the httpOnly
 *   refresh cookie (POST /v1/auth/refresh) instead of owner-key signing: single-flight
 *   refresh, refresh-on-boot, logout revokes server-side. Cross-device login no longer
 *   breaks other sessions. Agent/federated paths unchanged. (Phase 3 of refresh-tokens.)
 * v1.12.0 - 2026-06-03 - Session resilience: aimeat-auth.js now refreshes the
 *   JWT on tab focus/visibilitychange (timers don't fire while the machine sleeps
 *   or the tab is frozen, so the proactive setTimeout was unreliable). loginWithPassword
 *   sends request_owner_key only when this device holds no key, so password login
 *   no longer rotates the owner key and breaks other devices' refresh.
 * v1.11.0 - 2026-05-31 - Add aimeat-agents.js — apps commission & observe the
 *   owner's agents (list, createTask/run, watch via SSE, deliverables,
 *   option-prompt answer loop). Registered as a route + in the /v1/libs catalogue.
 * v1.10.0 - 2026-05-29 - Add aimeat-ai.js — AI completion using the user's
 *   OpenRouter key (apps reach /v1/ai/complete; budget + per-app quotas
 *   enforced server-side). Registered both as a route and in the /v1/libs
 *   catalogue.
 * v1.9.8 - 2026-05-28 - Modal submit button now reads "Sign In / Register" to surface upsert behavior.
 * v1.9.7 - 2026-05-28 - Disable browser caching for generated helper libraries.
 * v1.9.6 - 2026-05-28 - Handle dev-mode auth reset responses in browser auth registration.
 */
import { Router, type Response } from 'express';
import { success } from '../middleware/envelope.js';
import { besideEnvelope } from '../middleware/flat-answer.js';
import type { AimeatConfig } from '../config.js';
import { mailIsOn } from '../config/smtp.js';
import type { Storage } from '../storage/interface.js';
import { sdkLibSource, configPrelude, headerPrelude, readSdkBundle } from './libs/sdk-serve.js';
import { listEnabledProviderMeta } from '../services/sign-in/oidc-providers.js';
import { buildLibsCatalogue } from '../data/library-packs.js';
import { logger } from '../utils/logger.js';

// The migrated SDK libraries, served from committed esbuild-IIFE bundles (src/static/sdk-libs/dist/)
// + a per-node config prelude. Route path is /v1/libs/aimeat-<name>.js; sdkLibSource(config, name)
// reads dist/aimeat-<name>.js. `auth` (OIDC-provider prelude) + `portfolio-standalone` (non-aimeat
// URL) are wired explicitly below; everything else is this list. Sources: src/static/sdk-libs/<name>/.
const SDK_LIB_NAMES = [
  'calendar', 'print', 'voice',
  'speech', 'data', 'wallet', 'ai', 'decide', 'capabilities', 'agents', 'agentface', 'intake', 'organism',
  'workflows', 'header', 'editor', 'live', 'storage', 'social', 'work', 'commerce', 'exchange',
  'webmcp', 'markdown', 'audio', 'tunnel', 'game', 'iam', 'connect', 'datapackage', 'events',
  'atelier', 'living', 'phaser', 'assets',
  // aimeat-atelier-2.js — the whole kit and the app made from its data model (2026-12-28).
  'atelier-2',
  // aimeat-refinery.js — an app's side of the mail refinery the node runs (2026-09-29).
  'refinery',
  // aimeat-labels.js — the classification of content, its policy, audit and scan (TARGET-082 V5).
  'labels',
  // aimeat-validate.js — what a person typed, checked against a JSON Schema, with messages per field.
  'validate',
  // aimeat-datafile.js — a person's data out as JSON or CSV, and a file back in, checked first.
  'datafile',
  // aimeat-picture.js — a picture picked or taken, made smaller with its location data dropped, stored.
  'picture',
  // aimeat-rows.js — an app's door to an organism row space (the two-hand rule). Built by
  // scripts/build-sdk-libs.ts since 2026-08-29; this list is the second place a lib is named,
  // and a lib missing here is a 404 that the publish gate turns into APP_ARTIFACT_BROKEN.
  'rows',
  // aimeat-app-space.js — an app's own space: the content every user of the app shares (2026-12-08).
  'app-space',
  // aimeat-onto.js — what a record MEANS. Registered in scripts/build-sdk-libs.ts on 2026-09-08 and
  // not here, so the same 404 as rows: the packs table named it and e2e-library-packs went red.
  'onto',
  // aimeat-push.js — an installed app receives notifications on its own origin, under its own name
  // and icon. It registers the app-origin worker (src/static/app-sw.js, served at /sw.js there) and
  // needs the `push:receive` app grant on the two /v1/push/subscribe doors.
  'push',
  // aimeat-prompt.js — the prompt-driven workflow as one component: show a prompt, copy it, take
  // the answer back. No node calls of its own.
  'prompt',
  // aimeat-webhook.js — an app POSTs a JSON payload to an owner-allowlisted URL, or reads one,
  // through the living-hooks extension (the same code path the living library uses).
  'webhook',
  // aimeat-parties.js — an app's own users without an account sign up and in (plan doc-mvwxcas3dom3,
  // D4.2). Built and in the packs table since D4 and missing here, so it answered 404 (found in WP9d).
  'parties',
  // aimeat-offline.js — an app keeps working, and opens, with no connection: the kept page (the
  // app origin's /sw-offline.js), a copy of data on the device and the changes that wait.
  'offline',
  // aimeat-embed.js — an app frames an application that runs on its own address (a public application
  // of Microservices Central) and answers its host-bridge requests with the person's permission.
  'embed',
  // aimeat-tour.js — the kit's guided tour alone, for a page that does not load the whole kit: the
  // node's own pages (components/PageTour.js) and an app that is not on the Atelier kit.
  'tour',
] as const;

/**
 * Sends one library. `no-cache` lets a browser keep the file and makes it ask on every use whether
 * it changed: Express answers 304 with no body when the ETag it computes over the source still
 * matches, so a deploy or a changed setting in the prelude reaches the next page load, and an
 * unchanged library is not downloaded again. Until 2026-12-19 the header was `no-store`, and every
 * page load of every app downloaded every library whole.
 */
function sendJavascriptLibrary(res: Response, source: string): void {
  res.set('Cache-Control', 'no-cache');
  res.type('application/javascript').send(source);
}

/**
 * The operator's sign-in dialog texts (auth.sign_in_title_* and auth.sign_in_line_*), as
 * { title: { fi: '…' }, line: { fi: '…' } } with only the languages that have one.
 */
function dialogTexts(config: AimeatConfig): { title: Record<string, string>; line: Record<string, string> } {
  const pick = (en: string, fi: string, es: string): Record<string, string> => {
    const out: Record<string, string> = {};
    for (const [lang, text] of [['en', en], ['fi', fi], ['es', es]] as const) if (text && text.trim()) out[lang] = text.trim();
    return out;
  };
  return {
    title: pick(config.signInTitleEn, config.signInTitleFi, config.signInTitleEs),
    line: pick(config.signInLineEn, config.signInLineFi, config.signInLineEs),
  };
}

/**
 * Serves helper JavaScript libraries at /v1/libs/*
 * These are self-contained scripts that AI-generated apps include via <script> tag.
 * The app files are served from the AIMEAT node itself — zero CORS issues.
 */
export function libsRouter(config: AimeatConfig, _storage: Storage): Router {
  const router = Router();

  // ── Migrated SDK libraries: one route per lib, each serving its committed esbuild-IIFE bundle
  // (src/static/sdk-libs/dist/aimeat-<name>.js) + a per-node config prelude. Sources live under
  // src/static/sdk-libs/<name>/. The two exceptions (auth's OIDC-provider prelude, portfolio's
  // non-aimeat URL) are wired explicitly after the loop.
  for (const name of SDK_LIB_NAMES) {
    router.get(`/v1/libs/aimeat-${name}.js`, (_req, res) => {
      // The header draws the shell's bar, so it also gets what the shell knows about this node.
      if (name === 'header') { sendJavascriptLibrary(res, configPrelude(config) + headerPrelude(config) + readSdkBundle('header')); return; }
      sendJavascriptLibrary(res, sdkLibSource(config, name));
    });
  }

  // GET /v1/libs/portfolio-standalone.js — portfolio-origin bridge shim (non-aimeat-prefixed URL).
  router.get('/v1/libs/portfolio-standalone.js', (_req, res) => {
    sendJavascriptLibrary(res, sdkLibSource(config, 'portfolio-standalone'));
  });

  // GET /v1/libs/aimeat-auth.js — Auth library. Prepends the standard config prelude PLUS an
  // auth-specific one carrying the node's enabled OIDC providers (server-computed — the generic
  // prelude only has nodeId/baseUrl), which auth/config.js reads as window.__AIMEAT_AUTH_CFG__.providers.
  router.get('/v1/libs/aimeat-auth.js', async (_req, res) => {
    // OIDC providers from config, plus the LISTED SSO connections (BR-04 R12) — hidden ones share
    // a direct login link instead, so a shared node's sign-in modal never publishes its customers.
    const providers: Array<{ id: string; label: string; i18nKey?: string }> = [...listEnabledProviderMeta(config)];
    if (config.ssoEnabled) {
      try {
        for (const c of await _storage.listSsoConnections()) {
          if (c.loginVisibility === 'listed' && c.saml) providers.push({ id: `saml:${c.id}`, label: c.name });
        }
      } catch (err) {
        logger.warn('listing SSO connections for the auth lib failed; the modal shows OIDC only', { error: String(err) });
      }
    }
    const authCfg = `window.__AIMEAT_AUTH_CFG__=${JSON.stringify({
      providers,
      // Whether this node's registration gate demands an email. The modal's Register tab shows the
      // email field up front when it does, instead of asking for it only AFTER the create attempt
      // fails with EMAIL_REQUIRED (which read as the form losing the person's work).
      emailRequired: config.emailConfirmationRequired === true,
      // Whether this node sends mail. The modal offers "Email me a sign-in link" only then: on a
      // node without SMTP the request would answer 200 and nothing would ever arrive.
      emailLogin: mailIsOn(config),
      // A node bought from the store (site.purchase_plan): its buyer has no password and was promised
      // none, so the sign-in dialog opens on the emailed link (v28 #7).
      linkFirst: !!(config.siteLinks.purchasePlan ?? '').trim(),
      // The operator's sign-in policy (services/sign-in/sign-in-policy.ts): with password sign-in off the
      // dialog shows no password form, with `operators` it shows it as the operators' way in; and
      // whether a sign-in may stop at the two-step enrolment step.
      passwordSignIn: config.passwordSignIn,
      twoStepRequired: config.twoStepRequired,
      // The operator's own headline and line for the dialog's sign-in side, per language
      // (auth.sign_in_title_* and auth.sign_in_line_*). A language left empty is left out, and the
      // dialog shows its built-in text for it.
      signInTexts: dialogTexts(config),
      // The vertical band beside the dialog that names this server (auth.sign_in_band*: DEMO, STORE or
      // the organisation's name, its two colours, or a picture on this node); null when the operator set
      // neither a word nor a picture, and no band shows.
      signInBand: config.signInBand.trim() || config.signInBandImage
        ? { text: config.signInBand.trim(), background: config.signInBandBackground, color: config.signInBandTextColor, image: config.signInBandImage }
        : null,
      // The address the reset step names for an account without an email: the first public contact
      // with an email (site.contacts), the same one every "talk to us" control on the public pages
      // mails. Already printed to every anonymous visitor there; '' when the node publishes none.
      operatorContact: config.siteLinks.contacts.find((c) => c && typeof c.email === 'string' && c.email !== '')?.email ?? '',
      // Whether the usage watch runs (usage_watch.mode). The dialog then says so where an account is
      // made, with a link to the privacy notice's section about it, before anyone signs up (G1).
      usageWatch: config.usageWatchMode === 'shadow' || config.usageWatchMode === 'live',
      // Whether this node refuses sign-in and registration from an app's own address
      // (auth.app_origin_sign_in_refuse). The library then refuses the password calls on an app's page
      // too and opens the node's own window instead of its in-page dialog (auth/app-sign-in.js).
      appSignInRefused: config.appOriginSignInRefuse === true,
    })};
`;
    sendJavascriptLibrary(res, configPrelude(config) + authCfg + readSdkBundle('auth'));
  });

  // GET /v1/libs/ — List available libraries. Derived from the library-pack registry
  // (src/data/library-packs.ts) so this catalogue can never drift from the other AI-facing
  // surfaces (build-app prompt, bootstrap sdk_libraries, llms.txt). The two fields beside the
  // envelope are where a client read them until 2027-01-02.
  router.get('/v1/libs', (_req, res) => {
    const catalogue = { libraries: buildLibsCatalogue(config.baseUrl), packs_index: '/v1/library-packs' };
    res.json({ ...besideEnvelope(res, catalogue), ...success(config.nodeId, catalogue) });
  });

  // GET /v1/libs/test-harness — HTML page that loads all libraries (dev mode only)
  if (config.devMode) {
    router.get('/v1/libs/test-harness', (_req, res) => {
      const nonce = res.locals.cspNonce as string;
      res.type('text/html').send(`<!DOCTYPE html>
<html><head>
<meta charset="utf-8">
<title>AIMEAT Libraries Test Harness</title>
<script src="/v1/libs/aimeat-auth.js"></script>
<script src="/v1/libs/aimeat-data.js"></script>
<script src="/v1/libs/aimeat-storage.js"></script>
<script src="/v1/libs/aimeat-social.js"></script>
<script src="/v1/libs/aimeat-wallet.js"></script>
<script src="/v1/libs/aimeat-workflows.js"></script>
<script src="/v1/libs/aimeat-work.js"></script>
<script src="/v1/libs/aimeat-tunnel.js"></script>
<script src="/v1/libs/aimeat-audio.js"></script>
<script src="/v1/libs/aimeat-speech.js"></script>
<script src="/v1/libs/aimeat-commerce.js"></script>
<script src="/v1/libs/aimeat-agentface.js"></script>
</head>
<body>
<h1 id="title">AIMEAT Test Harness</h1>
<pre id="log"></pre>
<script nonce="${nonce}">
window.__testLog = [];
window.tlog = function(msg) {
  window.__testLog.push(msg);
  document.getElementById('log').textContent = window.__testLog.join('\\n');
};
window.tlog('Libraries loaded: auth=' + !!AIMEAT.auth + ' data=' + !!AIMEAT.data + ' storage=' + !!AIMEAT.storage + ' social=' + !!AIMEAT.social + ' wallet=' + !!AIMEAT.wallet + ' work=' + !!AIMEAT.work + ' tunnel=' + !!AIMEAT.tunnel + ' audio=' + !!AIMEAT.audio + ' speech=' + !!AIMEAT.speech + ' commerce=' + !!AIMEAT.commerce + ' agentface=' + !!AIMEAT.agentface);
window.__ready = true;
</script>
</body></html>`);
    });
  }

  return router;
}
