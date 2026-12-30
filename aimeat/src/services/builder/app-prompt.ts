/**
 * @file src/services/builder/app-prompt.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The canonical "build an AIMEAT app" prompt — the SAME text the app-catalog's
 *   Create-new-app button copies, served from the node so every consumer (app-catalog UI,
 *   agentic coders via GET /v1/prompts/build-app, llms.txt readers) gets one non-drifting
 *   source of truth. The app-catalog composes its dynamic header (user's idea, improve-mode
 *   source app, selected template) around the `body` part; agents take `full` as-is.
 * @structure buildAppPrompt(config, opts) -> { full, body }
 *   - body: the platform-instructions core (heading + libraries + auth + data + AI + realtime
 *     + design + rules [+ publish-back for mode 'new']) — what the app-catalog fetches.
 *   - full: language line + interview header (mode 'new') + body — what agents fetch.
 *   - buildAppSpecToken(config): the digest of this document, which the publish gate checks.
 * @usage import { buildAppPrompt } from './app-prompt.js';
 *   const { full, body } = buildAppPrompt(config, { lang: 'en', mode: 'new', idea: '...' });
 * @version-history
 *   2026-12-30 — A schedule edit or delete takes workflow:write or memory:write, as its route does.
 *   2026-12-29 — ADDITIVE: the group section says to leave an open object in each record for a later
 *     field (the locked schema), to write a draft others should see at organism:<id>, and that the owner
 *     decides approvals and a notification reaches only the caller's own owner.
 *   2026-12-26 - ADDITIVE: a purchase through AIMEAT.commerce that still runs is joined by a second press.
 *   2026-12-22 — ADDITIVE: the scope list names datapackage:read:<name>, one data package and nothing else.
 *   2026-12-22 — ADDITIVE: the data map's `reads`, and that an app uses another app's data through a data product.
 *   2026-12-10 — One key for everyone who uses the app: the owner's own, named with shared_vault_secrets.
 *   2026-12-08 — Data Storage says a register of more records than memory keys hold is rows, and the
 *     row-space section covers a large register, names the row limit settings (the numbers come from
 *     aimeat_appdev_overview: the Atelier path builds this text without the config) and says that a rowId
 *     replaces a row (it said rows are never edited). A builder's AI had sent a 100 000-record
 *     register to a database service of its own.
 *   2026-12-08 — The data map's closed `where` list names `app-space`.
 *   2026-11-20 — The MCP research step points at the node's capability list (`aimeat_handbook_get
 *     { tier: "features" }`, /v1/everything), which check:feature-reach holds whole.
 *   2026-11-19 — An outside key "lives in a server extension", not "an extension (T3)": the section is
 *     served to Atelier builders too (atelier-platform.ts), and Atelier has no tiers.
 *   2026-11-15 — ADDITIVE: "Installing the app on a phone, and its home-screen icon" (icon_upload, who can install).
 *   2026-11-15 — Words only (Jouni's ruling): the platform enforces permissions "on every request", not "at the door".
 *   2026-10-21 — ADDITIVE: an outside key is stored "for host X", and the extension declares it in `uses_secrets`.
 *   2026-10-17 — The new-app publish walkthrough moved unchanged to build-app-publish-walkthrough.ts (line ceiling).
 *   2026-10-17 — ADDITIVE: the data map step after the interview's six questions (build-data-map-step.ts, plan V7); questions 1-6 unchanged.
 *   2026-10-17 — Additive: "unlisted" is about lists; the link opens the app, and the owner chooses who may open it (V2.6).
 *   2026-10-17 — Pitfall-list round: the first declared language is a fallback, an agent's MCP upload is addressed by its embed_url, the realtime sample takes a ws ticket and names social:write, and the width check adds a per-element measure under overflow-x: clip. Additive.
 *   2026-10-13 — The scope notes name the words node 4.0 asks of an app's calls (ext:invoke, agent:read, task:write, workflow:write, organism:read, organism:invite). Additive.
 *   2026-10-11 — A comment calls a morsel amount pacing, not a price (no prompt text changed).
 *   2026-10-11 — Events first, a timer last: the section "Live updates without a firehose" moved to build-events-first.ts and opens with that rule; the real-time section's last line points a simple app at AIMEAT.live, where it said "on a timer".
 *   2026-10-02 — The agent-face part names aimeat-format-md: the app's own extension action answers ?format=md. The AI line: when a capability is off, show its `fix` with a link to `settingsUrl`.
 *   2026-10-01 — Public Intake: the link to share is the app page with ?form=<form id>. The code
 *     comment called defineForm's answer "a shareable link", and its submit_url is an API address.
 *   2026-10-01 — Own users/roles: init({ app, roles }) with what each role may do, and a gate from
 *     aimeat_iam_define when the server must refuse.
 *   2026-09-29 — The bottom-chrome paragraph says where the marks are now (one row at the bottom-left,
 *     the developer's decision of 2026-09-29) and the fallback height they take (46px, was 56px).
 *     Nothing else in the paragraph changed.
 *   2026-09-29 — ADDITIVE, one paragraph ending Data Storage on classified content (TARGET-082 V5). To stay
 *     under 800 lines, the provenance paragraph before it and the section "Reading data your AGENTS
 *     produced" moved verbatim to build-app-prompt-content.ts; the prompt text is unchanged there.
 *   2026-11-01 — ADDITIVE, one paragraph after the agents section: an app whose users have no account uses parties (plan D4.4).
 *   2026-10-18 — ADDITIVE, three sentences ending the data-map section: an app with organism:invite states that it invites people.
 *   2026-10-11 — ADDITIVE, one sentence ending the data-map section: the optional `agent` and `madeFor` on a held row.
 *   2026-10-28 — ADDITIVE, three sentences ending the data-map section: an app that uses AI answers the EU AI Act questions in the map's `aiAct`.
 *   2026-10-28 — ADDITIVE, two sentences ending the data-map section: `domains` on every personal row, and what it sets.
 *   2026-09-29 — ADDITIVE, one sentence ending the data-map section: the optional `classification` on a held row (TARGET-082 V5).
 *   2026-09-29 — The publish walkthrough's first step opens /v1/appcat instead of /app-catalog.html
 *     (Jouni). The address only; the steps are the same on both pages.
 *   2026-09-28 — The aimeat-ai line: the user's own AI providers, capabilities() for any capability
 *     but text, and ask for the capability, not a model (System 2 plan, V5). One line, in place.
 *   2026-09-19 — ADDITIVE, a new section after the aimeat-ai one: the decision model, checked for
 *     availability before building (build-app-prompt-decide.ts, TARGET-080).
 *   2026-09-18 — ADDITIVE, a new section before the aimeat-ai one: the prompt-driven workflow with
 *     aimeat-prompt.js (build-app-prompt-driven.ts). Instruction review, item 10.
 *   2026-09-18 — ADDITIVE, one parenthesis in the shape section: the shell is also read with
 *     aimeat_app_template_get, for a chat that cannot make the GET the sentence names.
 *   2026-09-13 — ADDITIVE, one sentence before Design Guidelines: a library that uses eval() or new
 *     Function() fails under the app CSP (appdev pitfall app/vendor-lib-eval-vs-app-csp).
 *   2026-09-13 — CORRECTION (the developer's UNDECLARED_SPACE decision): the heal step's first two
 *     sentences said a record written to a space an older manifest does not declare is stored and
 *     listed by nothing, with no error. The node now refuses that write with 422 UNDECLARED_SPACE and
 *     stores nothing, so the paragraph opens with "declare the space before you write into it" and
 *     says what the refusal carries and that the SDK throws it. The rest of the heal step is unchanged.
 *   2026-09-13 — CORRECTIONS (asked for by the 2026-09-13 appdev pitfall triage), two sentences that
 *     told builders something the code does not do. The workspace heal step said a plain member's
 *     failed attempt may pass quietly and told the app to call PUT /v1/organisms/:id/workspace
 *     itself: that route refuses an app grant (requireRole agent), and a catch that swallows every
 *     answer hid a CRM workspace four spaces behind for a month. It now says who can run the heal,
 *     that only NOT_CREATOR is the quiet refusal, and that every other answer is shown to someone who
 *     can act. The mobile line said the compact pill happens "on an app origin"; it is the default
 *     everywhere now, signed in or out (auth/pill.js v1.5.0).
 *   2026-09-13 — ADDITIVE (permission granted 2026-09-13): one section after the Auth Pattern block,
 *     "Calling the node: read `ok` before `data`". session.fetch resolves the envelope and never
 *     throws, so a refusal is a VALUE and an app that reads `.data` off it renders an empty state
 *     instead of a problem. Reported from the field 2026-09-11 by a published app whose mailbox view
 *     showed zero conversations while its owner saw forty; every session.fetch example in this
 *     prompt used the value directly, so the trap was being taught. Nothing existing changed.
 *   2026-09-08 — ADDITIVE (permission granted 2026-09-08): two paragraphs at the end of the memory
 *     SHAPE rules in Data Storage — say what a record IS with a standard type when one fits (and
 *     leave it out when none does, because a wrong type is believed), and keep a user's own tags as
 *     ONE vocabulary key rather than free strings. Nothing existing changed; the shape rules above
 *     them are untouched.
 *   2026-09-06 — After the AI-key rule: any other key the app needs is named as `{{secret:NAME}}`
 *     in an extension's header and filled from the signed-in person's vault; the app tells the
 *     person the name and the Access page section, and never offers a field for the key.
 *   2026-08-30 — Boards reinstated (RFC v4.0 §27): the memory-key feed paragraph now names the ONE
 *     shape a board serves better (a notice board many post to and a visitor reads) instead of
 *     forbidding boards outright.
 *   2026-08-29 — ADDITIVE: "If the app sells something, or handles personal data" — the app's own
 *     legal pages (aimeat_app_legal_set), which of the seven a given app owes and why, minimisation
 *     written into the data map, and that money means a currency, never morsels.
 *   2026-08-26 — ADDITIVE: `organism-rows` in the closed `where` vocabulary the prompt hands the
 *     model. Without it a model writing a map for an app that uses the row store has no word for
 *     where its data went, and picks the nearest wrong one.
 *   2026-08-25 — ADDITIVE (permission granted 2026-08-25): one paragraph at the end of "Images &
 *     files" — an app's OWN pictures follow the same rule as a user's, and past roughly 300 kB the
 *     sources belong behind a build step on the author's machine (skill node:aimeat-app-workstation,
 *     starter template workstation-project). The section already forbade base64 in memory VALUES and
 *     said nothing about base64 in the app's own source, which is how one app reached 3.18 MB with
 *     477 kB of it inlined images. Existing text untouched.
 *   2026-08-12 — ADDITIVE: "Mobile input" section after the mobile safety checklist, plus the
 *     aimeat-input pack in the Ready-made UI list (registry-driven). Everything the prompt said
 *     about phones was LAYOUT — overflow, viewport, the bottom chrome strip, fifteen appdev
 *     pitfalls — and none of it about how a control answers a finger, so touch was hand-rolled per
 *     app and got the same three bugs each time. The section names one default (tappable) and the
 *     one option that must be declared (axis). Existing text untouched.
 *   2026-08-11 — ADDITIVE: the spec token. buildAppSpecToken(config) digests this document, the
 *     prompt names it once in the MCP-agent section, and services/app-spec-gate.ts checks it at
 *     publish. Born from an app that went live on 2026-08-11 with three defects this text already
 *     answers, published by an agent that never fetched it — the soft "read this first" in the MCP
 *     instructions and the skill changed nothing, while a machine-readable field in a publish
 *     response changed behaviour on the spot. Existing text untouched.
 *   2026-08-09 — ADDITIVE (permission granted 2026-08-09): four memory-SHAPE rules at the top of Data
 *     Storage — one key per entity or coherent collection, the 1024 kB / 1000-key ceilings with the
 *     `keys_per_day × 365 > 1000` check, nesting is free for search (depth ≤ 5), and a key name is an
 *     address not a sentence. Born from the memory-key-shape audit: 21% of the node's keyspace sat in
 *     one-key-per-small-fact templates and no guidance surface stated either quota. Existing text
 *     untouched; the "one public key per entry" line at the end of the section is NOT changed here.
 *   2026-08-02 — ADDITIVE: "The node's bottom chrome strip" section + finish-gate check 6. The node
 *     now serves `--aimeat-chrome-bottom` (utils/app-chrome-reserve.ts) and apps lift fixed bottom
 *     UI / pad scrollers by it, so nothing renders under the AI label or the attribution badge.
 *     Existing text untouched.
 *   2026-08-01 — TARGET-058 Phase 5, ADDITIVE (permission granted 2026-08-01): "Say that the AI made
 *     it" — the disclose/declare/chatNotice calls with one worked snippet, the `<meta name="aimeat-ai">`
 *     posture declaration, and the Art. 50(3) paragraph putting the biometric-inference duty on the
 *     app owner as deployer. Plus one bullet in Important Rules and one line in the finish gate.
 *     Existing text untouched.
 *   2026-07-31 — "Spending the user's money" section (AI calls + agent commissions): one click =
 *     one run on the SDK's own repeat guard, confirm before a batch via AIMEAT.spend.confirm,
 *     budget on screen, no automatic retry of a paid call, a cancel path for a running job — plus
 *     the matching publish check (five fast clicks must produce exactly one request).
 *   2026-07-25 — Fleet-facing app sections, all three born from real DESK build failures: "Reading
 *     data your AGENTS produced" (agent keys live under the agent GAII; an app-grant token needs
 *     ownerScope/agent explicitly, so an unscoped list() returns [] and the app looks empty; meta/
 *     count for listings; the task:<id> tag rather than the optional deliverableKey), "Live updates
 *     without a firehose" (the memory domain is continuous on an active fleet; keyPrefix/minIntervalMs
 *     gates; never repaint a surface the user is reading), and "Before you call it done" (three
 *     viewports incl. 1280x460, repaint count on the open dialog, network log after idle).
 *   2026-07-25 — Theme system v2: the two-axis model (data-theme mode × data-palette look, five
 *     designed palettes), the head restore snippet covers both axes, typography/elevation/motion
 *     tokens documented, the control-cluster rule (language + mode + palette all live in the pill),
 *     and the visual audit gains a non-default-palette spot check.
 *   2026-07-25 — Visual design sections. The prompt's only real design content used to be the GAME
 *     form-language block, which ended by telling every non-game app that a flat daisyUI page was
 *     "the right default" — so the paved path reliably produced identical grey cards, one type size
 *     and no focal point. Adds "Visual design: components are not a design" (focal point, type
 *     scale, colour as meaning, grouping, measure, designed empty/loading states, and the cortex
 *     packs to reach for) and "Verify what it LOOKS like" (both themes, contrast, brand token,
 *     type scale, with a runnable audit snippet). Design Guidelines now states the brand-is-a-token
 *     rule, since /lib/aimeat-theme.css makes --color-primary the coral.
 *   2026-07-19 — Mobile safety checklist section (overflow-x:clip, minmax(0,1fr)+min-width:0,
 *     wrap-wide-content, verify scrollWidth===clientWidth) + viewport meta gains viewport-fit=cover
 *     + interactive-widget=resizes-content. Prevention baked into the paved path.
 *   2026-07-19 — Research-first flow (AppDev KB Phase 7): Step 0 + tier decision tree + finish checklist / appdev-flow prompt / handbook module
 *   v1.6.0 — 2026-09-03 — A paragraph on pinned addresses (name@version) and GET /v1/dependencies.
 *   v1.5.0 — 2026-07-19 — MCP-agent section: load node:aimeat-app-builder first + curated
 *     pitfall registry pointer (/v1/appdev/pitfalls) (AppDev KB Phase 2)
 *   v1.4.0 — 2026-07-16 — Auth Pattern path 3: AIMEAT.auth.on('login'/'logout') — async logins
 *     (app-subdomain silent SSO, consent-popup return) fire neither onLogin nor a pending
 *     login(); AEB-3 finding aeb3-flow-001 (a 5/5 app stayed hidden after grant on app origin).
 *   v1.3.0 — 2026-07-16 — Library sections generated from the library-pack registry
 *     (src/data/library-packs.ts): SDK groups + Ready-made UI + the NEW "Optional capability
 *     packs" index (vendored libs with fetch-on-demand docs at GET /v1/library-packs/:id).
 *     Design Guidelines now name the self-hosted styling stack; improve mode gains the
 *     conscious-upgrade rule (read the pack changelog, explain, upgrade only with consent).
 *   v1.2.0 — 2026-07-14 — Agent face section (Agent Face phase 3): the three agent surfaces
 *     (read=face, act=WebMCP tools, learn=bound skill), the six face rules, and the
 *     AIMEATAgentFace.publish snippet (aimeat-agentface.js, phase 2)
 *   v1.1.0 — 2026-07-14 — aimeat-commerce.js added to the Economy & agents library group
 *     (checkout sessions, offer prices, micro-unit money formatting; TARGET-033)
 *   v1.0.0 — 2026-07-13 — ported verbatim from app-catalog buildPromptFromBuilder() (cortex.js)
 *     so the node becomes the single source of truth (AEB pilot finding: the best app-building
 *     accelerator was locked inside the browser bundle, invisible to agentic coders).
 *   v1.1.0 — 2026-07-19 — "Game / playful look — form language, not just palette" section
 *     (extruded type via the fonts pack, sticker cards, juice, world-object ambient rule) —
 *     born from pitfall app/candy-palette-alone-is-not-a-game-look.
 */
import { createHash } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
// The grantable scope vocabulary — imported so the prompt's scope list can NEVER drift from
// what the authorize endpoint actually accepts (guessed scope names were an AEB-2 finding).
import { APP_GRANTABLE_PATTERNS, APP_GRANTABLE_SCOPES } from '../app-record/grant-vocabulary.js';
// The library-pack registry — the prompt's library sections are GENERATED from it so the
// lists can never drift from /v1/libs, /v1/library-packs, bootstrap or llms.txt (Phase 1
// of the Library Acceleration Program killed the 4-way hardcoded-list drift).
import { buildPromptLibrarySections } from '../../data/library-packs.js';
import { buildPromptSessionSections } from './internal/app-prompt-session.js';
import { buildPromptDrivenSection } from './internal/app-prompt-driven.js';
import { buildDecideSection } from './internal/app-prompt-decide.js';
import { buildRenderedContentParagraphs, buildAgentDataSection, buildOutsideUsersParagraph } from './internal/app-prompt-content.js';
import { buildResearchStep, buildFinishChecklist } from './flow-constants.js';
import { classicLiveUpdatesSection } from './internal/events-first.js';
import { buildDataMapStep } from './internal/data-map-step.js';
import { publishWalkthrough } from './internal/app-publish-walkthrough.js';
import { MAX_INDEX_ON } from '../place/meta-read.js';
import { MAX_APPEND_BATCH } from '../workspace-rows/row-service.js';
import type { PitfallCover } from '../../data/appdev-pitfall-types.js';

/** The learned pitfalls the group section says (services/appdev/internal/pitfall-covers.ts). */
export const GROUP_SECTION_COVERS: PitfallCover = {
  at: 'build-app-atelier/group',
  pitfalls: [
    'auth/app-token-cannot-decide-approvals-or-notify-others',
    'group-apps/workspace-draft-visibility-organism',
    'data/app-cannot-change-locked-workspace-schema',
  ],
};

export interface BuildAppPromptOptions {
  /** Conversation/UI language for the generated app. Only 'en' and 'fi' are localized. */
  lang?: string;
  /** 'new' (default): full guided build. 'improve': platform-instructions body only. */
  mode?: 'new' | 'improve';
  /** The user's app idea, embedded into the 'new' header. Defaults to the interview nudge. */
  idea?: string;
}

const PB_LANGS: Record<string, string> = { en: 'English', fi: 'Finnish (Suomi)' };
const DEFAULT_IDEA = '(not given yet — ask me what to build)';

/**
 * Where the spec token is written into the prompt text.
 *
 * The token is a digest OF this prompt, and the prompt names the token — so the digest is taken
 * with the slot still unfilled. Otherwise the text would have to contain its own hash.
 */
const SPEC_TOKEN_SLOT = '{{aimeat_spec_token}}';

/** Compose the canonical build-an-app prompt. Text mirrors the app-catalog prompt builder. */
function composeAppPrompt(
  config: AimeatConfig,
  opts: BuildAppPromptOptions = {},
): { full: string; body: string } {
  const nodeUrl = config.baseUrl.replace(/\/+$/, '');
  const mode = opts.mode === 'improve' ? 'improve' : 'new';
  const isImprove = mode === 'improve';
  const idea = (opts.idea || '').trim().slice(0, 500) || DEFAULT_IDEA;
  const pbLang = PB_LANGS[opts.lang || 'en'] || 'English';

  // ── body: platform instructions (heading + core [+ publish-back for 'new']) ──
  let body = '';
  body += isImprove ? '## AIMEAT Platform Instructions\n\n' : '## Step 2 — Build it (once I have answered)\n\n';
  body += 'This app runs in the AIMEAT ecosystem. Here is what you need to know:\n\n';

  // Tier decision tree — the shape decision comes BEFORE any code (AppDev KB Phase 7).
  body += "### Choose the app's shape (T1/T2/T3)\n";
  body += 'Decide the tier first; start from the matching shell at GET ' + nodeUrl + '/v1/app-templates (over MCP: `aimeat_app_template_get { id }` returns the shell with its file):\n';
  body += '- **T1 — pure client** (shell-pure-client): auth + data + UI in one HTML file. The default; most apps end here.\n';
  body += '- **T2 — +cortex** (shell-cortex): the app leans on ready-made cortex UI libs (DataTable, forms, charts). Pick when the UI is data-heavy.\n';
  body += '- **T3 — +extension** (shell-extension): the app needs SERVER-side work — a third-party API (ctx.fetch), server-enforced rules (only-author-can-delete, one-vote-per-user), or its own `ext:` data. Only tier that ships an extension.\n';
  body += '- **Own users/roles?** If the app has its own member community (roles, levels, approval) start from the **usecase-app-iam** template (`/v1/app-templates`), which wires the node roster, the owner panel and the applicant form together; `init({ app, roles: { member: [\'use\'], admin: [\'use\', \'manage\'] } })` says what each role may do. When the server must refuse, generate a gate with `aimeat_iam_define`, install it and `init({ app, ext })`: `MemberAdmin({target})` is the roster and approval panel, and `sections` puts your own settings in it instead of a second admin screen. Decide at framing time; a hand-rolled auth list in memory keys is painful to retrofit. Two rules that are NOT obvious and have already cost rework: a role belongs to the PERSON, so the agents of a member inherit it (never key a role to the acting agent), and `can()` only paints while the extension enforces, in the action that mutates data.\n\n';

  // Libraries: the whole section (SDK groups + Ready-made UI cortex + Optional capability
  // packs) is generated from the library-pack registry — src/data/library-packs.ts — so this
  // prompt can never drift from GET /v1/libs, GET /v1/library-packs, bootstrap or llms.txt.
  body += buildPromptLibrarySections(nodeUrl);

  // The session: signing a person in, and calling the node once they are. Both sections moved to
  // services/builder/internal/app-prompt-session.ts verbatim when this file passed 800 lines.
  body += buildPromptSessionSections(nodeUrl);

  // App permissions — the scope vocabulary, generated from the authorize endpoint's own constant
  // The language control. Every app used to hand-roll its own EN/FI switch — a text button here, a
  // select there, a pair of links elsewhere — against three different storage keys. It now travels
  // in the login pill exactly as the theme toggle does. (Reported 2026-07-25: "it is ALWAYS
  // different in every single app".)
  body += '### Language: declare it, never build the switch\n';
  body += 'A bilingual app does NOT build its own language button. The login pill holds the platform control cluster — a segmented language switch (every declared language visible, one click to any), the light/dark switch and the palette picker — so every app on the node has the identical controls in the identical place. You declare which languages you have and react to the change:\n';
  body += '```html\n';
  body += '<meta name="aimeat-locales" content="en fi">\n';
  body += '```\n';
  body += '```javascript\n';
  body += 'var lang = AIMEAT.auth.getLang();                 // "en" | "fi" — resolved ?lang= > localStorage > cookie > navigator\n';
  body += 'window.addEventListener("aimeat-lang-change", function (e) { lang = e.detail.lang; render(); });\n';
  body += '```\n';
  body += 'Declare one language (or none) and no control renders. The choice is stored under the ONE platform key `aimeat-lang`, the same one the AIMEAT SPA and the sign-in modal use, so an app and the site agree. `AIMEAT.auth.setLang("fi")` sets it programmatically. Do not invent a second key, a second control, or a `?locale=` parameter. The first language in `aimeat-locales` is a fallback, not a default: a browser set to another declared language wins over it. When the app must open in one language until the person picks another, read `?lang=` and `localStorage["aimeat-lang"]` yourself, fall back to your own default, and pass the result to `AIMEAT.auth.setLang()`.\n\n';

  body += '### App permissions (scopes)\n';
  body += 'An app that declares nothing gets the DEFAULT grant: `memory:read memory:write storage:read storage:write`. If the app needs more, declare EVERY scope it uses in the head — the user approves them at sign-in:\n';
  body += '```html\n';
  body += '<meta name="aimeat-scopes" content="memory:read memory:write storage:read storage:write memory:delete ai:use">\n';
  body += '```\n';
  body += 'The complete grantable vocabulary on this node (requesting ANY name outside this list fails sign-in with INVALID_SCOPE — take names from here, never guess; live list: GET ' + nodeUrl + '/v1/app-grants/scopes):\n';
  for (const [s, d] of Object.entries(APP_GRANTABLE_SCOPES)) {
    body += '- `' + s + '` — ' + d + '\n';
  }
  for (const p of APP_GRANTABLE_PATTERNS) {
    body += '- `' + p.pattern + '` — ' + p.description + '. An app that shows data packages (an overview, a report) names one per package, for example `' + p.example + '`, and leaves `storage:read` out, because that one opens every file the person keeps. It reads rows with `AIMEAT.datapackage.rows`, and hears a new version on the live domain `datapackage:<name>`\n';
  }
  body += 'Notes: deleting memory keys needs `memory:delete` (NOT in the defaults). File DELETION is covered by `storage:write` — there is NO storage:delete scope. AI features need `ai:use`. From node 4.0 these calls need a scope of their own, and the publish answer names a missing one (undeclared-scope-words): an extension action (`/v1/ext/...`, `AIMEAT.webhook`, `AIMEAT.iam.init({ ext })`, a cortex lib that calls one) needs `ext:invoke`; the agent list (`AIMEAT.agents.list`) `agent:read`; a task or a new schedule (`AIMEAT.agents.createTask`, `AIMEAT.refinery.schedule`) `task:write`; a schedule edit or delete `workflow:write` or `memory:write` (the default set is enough); an organism\'s workspaces or intake forms `organism:read`; workspace access `organism:invite`.\n\n';

  // Data storage
  body += '### Data Storage\n';
  // Shape rules. Added 2026-08-09 after a node-wide audit found 3,628 keys (21% of the keyspace)
  // in one-key-per-small-fact templates, and found that NO guidance surface stated either quota.
  // The rules are phrased as checks rather than advice because "use good judgement about keys"
  // is what produced a 941-key article store next to a 448 kB key in the same namespace.
  body += '**Decide the SHAPE before the first `set()`.** One key holds one entity the user can open on its own, or one collection they read as a unit. Never one key per field of an entity, and never one key per row of a list your UI always renders together. A high-score table is ONE key holding an array, not one key per score.\n';
  body += '**The two ceilings, as numbers.** A value may be **1024 kB** serialised, so a whole small database fits in one key. A principal may hold **1000 keys** by default (`AIMEAT_MEMORY_MAX_KEYS`; some nodes raise it, do not count on it). Before you ship, count the keys one day of ordinary use writes: **if `keys_per_day × 365` exceeds 1000, the shape is wrong.** Fold the per-item keys into a per-period collection (`myapp.log.2026-08` holding an array) and split only once `JSON.stringify(value).length` passes ~256 kB.\n';
  body += '**A register of more records than that is rows, not keys.** Thousands of licences, customers, products or bookings that the app lists, filters and updates one by one go in a row space (section "A growing log or a large register: row spaces" below), not in memory keys and not in a database outside the node.\n';
  body += '**Nesting is free for search.** Search indexes the key, its dot-separated segments, the tags AND the scalar values inside the record, so an item inside an array inside one key is as findable as a key of its own. Keep data within 5 levels of the value root: on the production backend, scalars nested deeper than 6 levels fall out of the index.\n';
  body += '**A key name is a stable address, not a sentence.** Lowercase dot-separated segments, each one either a fixed word or an id you can reconstruct from the data. Never a title, a tag label, a write timestamp, or anything a user typed (`myapp.index.by-tag.all conspiracies are real` is a value, not an address).\n';
  // Typing a record costs one line and is the difference between data only this app understands and
  // data the owner's own AI can find. Phrased as a default with an out, because a wrong type is
  // worse than none: it is believed.
  body += '**Say what a record IS when a standard word exists for it.** One line at write time, and the record stops being legible only to your app: `AIMEAT.data.set(key, AIMEAT.onto.describe(value, "schema:Person"), …)` (load `/v1/libs/aimeat-onto.js`). Then the owner\'s own AI finds it with the type filter on memory search, and an agent that has never opened your app knows what it found. Use a schema.org type where one fits (`Person`, `Event`, `Offer`, `Place`, `CreativeWork`, `Review`) or an `aimeat:` one for this platform\'s own things (`GET /v1/ns` lists all of them with definitions). **Leave it out when nothing fits** rather than reaching for the nearest wrong type: an untyped record is honest, and a wrong type is believed and acted on. Eight prefixes resolve without being declared (`aimeat`, `schema`, `skos`, `dcterms`, `prov`, `rdfs`, `qudt`, `saref`); anything else the node REFUSES unless your record declares it, and `describe()` writes that context for you when you pass one.\n';
  body += '**Tags a user picks are concepts, not strings, once there are more than a handful.** `AIMEAT.onto` keeps a whole vocabulary in ONE key (`vocab.<id>`) as a SKOS scheme with labels in every language you support, a hierarchy, and a link to the same concept in an outside vocabulary — so "lintuharrastus", "birdwatching" and "ornitologia" are one thing with three names instead of three strings that never match. Add the `aimeat-vocab` cortex and the person can pick from a real 30 000-concept vocabulary instead of typing. Skip all this for a fixed list of five categories; reach for it the moment users type their own.\n';
  body += 'Match the PRIVATE vs SHARED choice from Step 1:\n';
  body += '```javascript\n';
  body += '// PRIVATE — scoped to the logged-in owner, only they can read it:\n';
  body += 'await AIMEAT.data.set("myapp.notes", data, { visibility: "private", tags: ["myapp"] });\n';
  body += 'const mine = await AIMEAT.data.get("myapp.notes");\n';
  body += '// SHARED/community — public so everyone can read; each user writes their own key:\n';
  body += 'await AIMEAT.data.set("myapp.shared.<unique-id>", entry, { visibility: "public" });\n';
  body += 'const theirs = await AIMEAT.data.getPublic(ownerGaii, "myapp.shared.<id>");  // read others\n';
  body += 'const results = await AIMEAT.data.search("query");\n';
  body += '```\n';
  body += 'Works only when logged in. After a write, read it back to confirm it persisted.\n';
  body += 'A key is a plain string: `get(key)` / `getPublic(gaii, key)` always return the LATEST value — never append a version, index or `:0`/`:N` suffix to a key, and read back the SAME key you wrote (a store-as-`x` / read-as-`x:0` mismatch just 404s and your UI shows nothing). To page a large list, store it as ONE array under one key (or shard with your OWN explicit id scheme), not a magic version suffix.\n';
  body += 'Shared feeds, journals, comments and discussions are ALL built this way — one public key per entry, `getPublic()` to read others\'. ONE shape is served better by a BOARD (`AIMEAT.social`, the aimeat-social lib): a notice board many people and agents post to and a visitor reads without signing in — announcements, for sale, wanted, on offer, questions. A board carries what keys cannot: a notice that expires on its own, priced public posting that keeps flood out, threaded replies, subscriptions with category filters, and flagging. Reach for it when the app IS such a board; keep a per-user journal or an app\'s own records on keys. Do not use an organism workspace for a PERSONAL app\'s data. **A group application is the exception and the workspace is exactly where its data belongs — see the group section below before you choose.** When a rule must be enforced server-side (only-author-can-delete, one-vote-per-user), that logic goes into an extension — see the extension guide, not into organisms.\n';
  body += buildRenderedContentParagraphs();

  // A GROUP app is a different shape and the rules above are not enough for it. Added 2026-08-24
  // after the CADENCE campaign work, where four separate defects were the same defect: data put in
  // the easiest place to reach rather than the place it belongs. Campaigns and pipeline settings
  // went into one person's own memory, so they followed that person between two CRMs AND were
  // invisible to their own team — wrong in both directions at once. Every one was cheap only
  // because nothing had shipped.
  body += '### If several people share it: a GROUP application\n';
  body += 'A group app is one where several people work on the SAME thing, somebody owns it, a person may belong to more than one of them, and not everyone may do everything. A CRM, a project space, a shift roster, a shared inventory. It is a different shape from a personal app, and the single biggest source of defects in one is **putting data where it was easiest to reach rather than where it belongs**.\n';
  body += '\n';
  body += '**Draw the DATA MAP first, and get the person to approve it before you write a line.** Not documentation — a decision. Every row you get wrong is a rewrite if you are lucky and a migration if you are not, and this same table is what an auditor asks for under GDPR: who is the controller of each thing, who can read it, and what happens to it when somebody leaves.\n';
  body += '\n';
  body += '| What | Where it is stored | Who owns it | Who can read it | When a member leaves | Personal data? |\n';
  body += '|---|---|---|---|---|---|\n';
  body += '| the shared records | organism workspace, `records` space, locked schema | the organism | its members | keeps it; access ends with membership | usually yes |\n';
  body += '| long text nobody lists | workspace, a SECOND record under the same id | the organism | its members | as above | usually yes |\n';
  body += '| the group\'s settings | workspace, one `config` record | the organism | its members | keeps it | no |\n';
  body += '| this person\'s own view | owner memory (`myapp.ui`) | the person | only them | goes with them | no |\n';
  body += '| which group they are in | owner memory, ONE pointer key | the person | only them | goes with them | no |\n';
  body += '| something a stranger must read | owner memory, `visibility: public` | the person | anyone | stays public | it must not be |\n';
  body += '| a rule enforced server-side | the extension\'s own namespace | the extension | whoever it decides | unaffected | avoid |\n';
  body += '\n';
  body += '**Four rows nobody draws, and they are the ones an audit looks at.** The table above is what the node holds and can return. These are not, and each answers *can you delete it* differently:\n';
  body += '\n';
  body += '| What | Where the real one is | Who decides about it | What deleting it means |\n';
  body += '|---|---|---|---|\n';
  body += '| work with no final state yet: a draft, a half-finished send, a hold, an approval waiting | your workspace, but unsettled | the group | delete it, and say what happens to the work it was part of |\n';
  body += '| a copy of somebody else\'s record: a registry lookup, an enrichment, a cached profile | THEIR system | them, not you | your copy goes; theirs does not, and it may come back on the next fetch |\n';
  body += '| what has already left: an email delivered, a webhook posted, a file downloaded | the recipient\'s inbox, the other system | nobody you can reach | you cannot delete it. All you hold is the record that it happened |\n';
  body += '| a credential for a system you do not run: an SMTP password, an API key | your store, encrypted | the person who set it up | delete it and the connection stops; the other system is unaffected |\n';
  body += '\n';
  body += '**Say which state a thing is in rather than showing it as settled.** In-flight work is the commonest one to get wrong: write each outcome as it happens rather than all of them at the end, so a closed tab loses the remaining work and not the record of what already went. Then say in the UI what a person is looking at — finished, still running, or given up on. A row that renders identically in all three is a lie the person will repeat.\n';
  body += '**A copy of somebody else\'s record shows the date it was fetched, on screen.** It goes stale by definition, nobody tells you when it changes, and a stale figure shown as current is how an app makes a decision worse rather than better. Re-fetch on read where that is cheap; where it is not, show the age and let a person ask for a fresh one.\n';
  body += '**What has left the node is the sharpest row on the map.** An erasure request cannot reach a message delivered last week, so decide BEFORE you build what you keep about it: an opaque token instead of an address, a hash instead of the value, the fact of a send instead of its content. Deliberate non-holding is the answer to that question, and it only exists if you chose it early.\n';
  body += '**A stand-in you cannot reverse is a design decision worth naming.** An opaque token only the sender can map back to a person; a hash that answers "is this the same address" without storing the address. These let a feature work while the node stays unable to identify anybody. Put them on the map as what they are, because from the outside they look like identifiers and somebody will ask.\n';
  body += '\n';
  body += '**The question that picks the home, asked of every single thing the app stores:** *whose question does this answer?* If the colleague who takes this over tomorrow needs it, it belongs to the group. If it is one person\'s view of the group\'s work, it is theirs. If somebody who is not signed in has to read it, it is a public record and it had better contain no people. If a sandboxed job has to read it without a human present, it is the extension\'s.\n';
  body += '\n';
  body += '**Owner memory is the wrong default here, and it is the default because it is the easiest thing to call.** `AIMEAT.data.set()` is one line and a workspace record is three, so the app fills up with group data stored per person. That is not merely untidy: it makes the data follow the PERSON between groups while staying invisible to their own TEAM. Two members of the same group end up looking at the same work through different settings, and neither can see the other.\n';
  body += '\n';
  body += '**Assume from day one that a person belongs to more than one.** The moment a second group exists, everything you left in owner memory leaks between them. Ship the switcher with the app rather than after it, keep exactly ONE owner-level key — the pointer saying which group they are in — and put the group\'s NAME somewhere permanently visible. Somebody who has just switched must never have to guess whose data is on the screen; that is worse than not being able to switch at all.\n';
  body += '\n';
  body += '**Declare a space in the workspace before you write into it.** Adding an objectType to your manifest does nothing for the workspaces that already exist: a workspace keeps the spaces it was created with. The node refuses a write or a publish into a space the workspace\'s manifest does not declare, with 422 `UNDECLARED_SPACE`, and stores nothing; `AIMEAT.organism.writeDraft`, `publish` and `publishRecords` throw it as an error whose `code` is `UNDECLARED_SPACE` and whose `details` name the namespace, the spaces the workspace does declare and how to declare one. A retry cannot succeed until the space is declared. The repair adds what is missing and is a no-op once done: `PUT /v1/organisms/:id/workspace` with `add_object_types` + `schemas`, or `aimeat_workspace_update` with `add_spaces` over MCP. Today that route takes an agent or owner session and refuses a published app\'s own sign-in grant with 403 `ACCESS_DENIED`, so the repair runs from the owner\'s agent or the owner\'s own session, not from inside the app. What the app does on load is read the workspace (`AIMEAT.organism.read`), compare its declared spaces with the ones the app ships, and name the missing ones where somebody who can run the repair will see them. Whoever runs it reads the answer\'s error code: only `NOT_CREATOR` (403, a member who is neither the creator nor an admin) is the expected refusal that may pass quietly. Anything else (a 400 for a schema the node rejects, a 404, a 5xx, a network error) means the workspace is still a version behind, so show it to someone who can act on it, and never let it share a catch with that one refusal.\n';
  body += '\n';
  // ADDITIVE (2026-12-29): three traps of group apps that learned pitfalls carried, said where the
  // build reads them (services/appdev/internal/pitfall-covers.ts names them as covered by this section).
  body += '**Leave room in each record for the fields of a later version.** A space\'s JSON Schema is locked when the workspace is made, and an app cannot change it later (the same route refuses its grant), so a new version that adds a field is refused in every workspace made before it. Give each record one open object (for example `x`, with no fixed properties) from the first schema, and put a later field there.\n';
  body += '**A draft other members should see is written at `organism:<id>`.** Members read each other\'s drafts in the workspace, but the activity feed shows a change only to those its visibility lets read it: a draft written private never appears in anybody else\'s feed. Members also need a workspace grant before they see anything.\n';
  body += '**The owner decides the organism\'s approvals, and a notification reaches only your own owner.** An app\'s sign-in lists the pending approvals but cannot approve or reject one (the owner does that, signed in), and `POST /v1/notifications` tells the caller\'s own owner only. So show the queue and say where the owner decides, and reach another member with a message (`POST /v1/messages`), never with an approve button or a bell of theirs.\n';
  body += '\n';
  body += '**If you move data between homes, move it ONCE, and only when the copy was actually written.** Stamp the old record when the new one is written; without the stamp the migration copies the first group\'s data into every group the person visits, which is the leak you were fixing. And never stamp before checking the write succeeded — that turns a failed migration into permanent data loss. Copy rather than delete, so somebody moving between an updated and a not-yet-updated surface keeps working.\n';
  body += '\n';
  body += '**Permissions come in two layers and they answer different questions.** The PLATFORM decides whether this group may touch the thing at all (organism membership, scopes, ownership) and enforces it on every request. Your app decides which member does what — draft, send, approve, read the numbers — and `aimeat-iam` is the ready-made way to hold that. Do not confuse them in the UI: if the underlying action is a node route the user can call directly, your layer is process control between colleagues and not a lock. Say so on the screen. A permission somebody believes in and does not have is worse than no permission at all.\n';
  body += '\n';
  body += '**A consent list keys on the thing it protects, not on the actor.** Unsubscribes, do-not-contact flags, approvals: if two members of one group keep their own copies, a person who opted out of one member\'s message is contacted by the next, and both believe they honoured it. Key it to the group, the company or the account the promise was made to.\n';
  body += '\n';
  body += '**"Who may act as X" is a different question from "who owns X".** A mail identity, a payment account, a published address: one person registers it and the group uses it. Bind it to the group (the organism), check membership at the moment of use rather than storing an approval, and let removal from the group end the ability with the next request.\n';
  body += '\n';

  // THE DATA MAP. Added 2026-08-25 after a node-wide look found the machinery to store and render a
  // map on every surface and NOTHING anywhere telling a builder to write one — so 114 apps carried a
  // guess derived from their permission words, which said `myapp.*` for apps that never wrote a key
  // there. The parser existed and read a declaration nobody made. This paragraph is the mechanism.
  body += '### Write the data map — the next AI to open this app has nothing else\n';
  body += '**When you have decided where things go, write it down.** Somebody — a person or another AI — will open this app later without having built it, and the only way they can find out where its data is stored is to read every line of your source. They will not. They will put the new thing wherever they can reach most easily, and that is how a CRM meant for a whole team ended up keeping its campaigns, deal stages and follow-up limits in one person\'s private memory, following that person between accounts and invisible to their own team. Four separate bugs, one cause, and one paragraph would have prevented all four.\n';
  body += 'The map is stored BESIDE the app, not inside it — you write it with the `aimeat_datamap_set` tool (or `PUT /v1/datamap/apps/{owner}/{filename}`), so correcting it later never means republishing:\n';
  body += '```json\n';
  body += '{\n';
  body += '  "spec": "aimeat.datamap/2",\n';
  body += '  "what": "One paragraph: what this app IS, in the words its user would use.",\n';
  body += '  "usedFor": "What somebody actually achieves with it.",\n';
  body += '  "form": "one-person | private | shared-with-named | group | organism-workspace | public-service | static | mixed",\n';
  body += '  "arrangement": "How the data is laid out, in prose. Name the workspace or the space if there is one.",\n';
  body += '  "machinery": ["extensions", "ai-generation"],\n';
  body += '  "leaves": [{ "what": "the follow-up email", "to": "the recipient\'s inbox", "recallable": false }],\n';
  body += '  "held": [{\n';
  body += '    "what": "myapp.contacts", "holds": "people and leads",\n';
  body += '    "kind": "register", "usedFor": "search-and-filter",\n';
  body += '    "where": "owner-memory-private", "owner": "person", "readers": "owner-only",\n';
  body += '    "writers": ["the-app-for-the-person"], "shape": "collection-under-one-key",\n';
  body += '    "keptFor": "until-deleted", "lossRisk": "only-copy", "personalData": "yes",\n';
  body += '    "why": "These are one salesperson\'s own contacts and the team does not share them."\n';
  body += '  }],\n';
  body += '  "elsewhere": []\n';
  body += '}\n';
  body += '```\n';
  body += 'The vocabulary is closed, so pick from these: **kind** settings · user-written · ai-generated · register · event-log · index · computed-or-cache · fetched-copy · foreign-identifier · snapshot · metrics · preferences · draft · outgoing-message · file · link-between-things · permissions · secret. **usedFor** app-cannot-run-without · user-returns-to-read · shown-as-a-list · search-and-filter · calculation-and-reporting · app-resumes-where-it-left · to-share-with-others · to-send-out · evidence-of-what-happened · speed-only · context-for-an-ai · backwards-compatibility. **where** nowhere · browser-only · owner-memory-private · owner-memory-public · someone-elses-memory · organism-workspace · organism-rows · organism-shared · organism-meta · extension-namespace · cortex · file-storage · app-published-record · another-node · external-service · app-space. **owner** person · organism · extension · ecosystem-app · someone-else · external-controller · nobody. **readers** owner-only · owner-and-their-agents · named-people · organism-members · anyone · the-app-itself · a-recipient-elsewhere. **writers** person-in-the-ui · the-app-for-the-person · an-agent · a-schedule-unattended · an-extension-server-side · install-seed · a-foreign-system. **shape** one-record · one-per-thing · collection-under-one-key · rolled-up-per-period · index-plus-bodies · files · no-record. **keptFor** until-deleted · ttl · rolling-window · version-capped · append-only · session-only. **lossRisk** only-copy · recoverable-from-source · recomputable · user-can-rewrite · may-vanish.\n';
  body += 'Three rules that decide whether the map is worth anything:\n';
  body += '- **`why` is the field this exists for.** It is read at the exact moment somebody is about to move that data. Write the reason, not a restatement of the row: "campaigns belong to the customer, not to whoever sent them" stops a mistake; "campaigns are stored here" does not.\n';
  body += '- **Leave a `why` you do not know EMPTY.** An empty one shows as unfinished and somebody fills it. A plausible-sounding wrong one is believed and acted on, which is worse than the blank it replaced.\n';
  body += '- **`form` must match where the rows are actually stored.** An app you declare as `group` whose every row is in `owner-memory-private` is flagged on sight — that contradiction is the single check this whole thing exists to make. If it fires, the map is not wrong; the storage is.\n';
  body += 'A static page that stores nothing declares `"form": "static"` with an empty `held`, and that is a complete map. Nothing here can refuse a publish. A `held` row may also have the optional `"classification"`: the label id of the classification you expect that data to have by default, such as `"luottamuksellinen"` (1 to 40 lowercase letters, digits and dashes). It labels nothing; leave it out when you do not know. A row that reads the work of one of the owner\'s own agents has `"agent"`, that agent\'s bare name, and `"madeFor": true` when the app was built for that agent: the row is the tie that makes the agent\'s page list the app, and it grants nothing. An app that reads a data package (the table of a data product, `aimeat_dataproduct`) lists it in the app-level `"reads": [{ "package": "security-status", "fields": ["severity", "status"], "what": "the open findings by severity" }]`: the owner of the package then sees which apps a change of those columns would reach. This is also the way one app uses another app\'s data: the data is published as a data product, and an app never reads the storage of another app. An app that declares `organism:invite` can invite people into organisms, and an invitation can create a new account. That is allowed, and the map says it: `"invites-people"` in `machinery`, or the app-level `"invites": { "does": ["sends-email-invitations", "creates-accounts"], "into": "the team organism the person picks" }` (the other acts are mints-access-codes, grants-workspace-access, manages-members). Without it the map gets a finding. Every row with `"personalData": "yes"` also has `"domains"`, the regulated data domains of that data: `["employment"]` for CVs, competence ratings, staffing, resourcing and HR, `["health"]` for patient data, `["children"]` for minors, `[]` when none applies (GET /v1/compliance/catalog lists them all). The domain sets the lowest classification of the data and the EU AI Act risk area of the app, so an app that uses AI on employment data shows up as a possible high-risk use. An app that uses AI also answers the node\'s EU AI Act questions in the map, because you know what the app does to people and the node\'s administrator does not: read them with aimeat_datamap_get (its `ai_act` lists them after the first write), then add `"aiAct": { "answers": { "q-annex3-area": "none", "q-decides-about-a-person": false }, "notes": { "q-decides-about-a-person": "It drafts text for its own user and decides nothing about anyone." } }`, an answer and a one-sentence reason for each question you can answer from what you built. Leave a question you cannot answer out; the administrator approves the answers, and an app without them gets the finding DATAMAP_AI_ACT_UNANSWERED and a reminder to its owner.\n\n';
  // The purpose and the legal basis of personal data other people see, asked when the app goes to
  // others and never of a demo (2026-11-13). The register is where the basis is chosen, and a
  // register on legitimate interests is what makes the node ask for a balancing test.
  body += '- **Personal data that other people can see gets a purpose and a legal basis in the app\'s record of processing.** When a `held` row has `"personalData": "yes"` and its readers are named people, an organism\'s members or anyone, ask the person two things before you finish: what the data is used for, and on which legal basis (contract, legal obligation, consent or legitimate interests). `aimeat_compliance_register_read { part: "registers_draft", app }` returns the register the node drafted from the map; add `purposeText` and `legalBasis` and store it with `aimeat_compliance_register_write { part: "registers", app, value: { items: [...] } }`. When the basis is legitimate interests, that answer contains `balancing_test`: a draft of the balancing test is ready, and the skill `node:balancing-test` says how to finish it with the person. A demo, a prototype and an app whose data only its user sees need none of this, so ask nothing there. An app that a small group tries first can be marked a trial: `aimeat_compliance_register_write { part: "trial", app, value: { "days": 60 } }`.\n';

  // An app's audit trail on the group it belongs to. Added 2026-08-29 with the two-hand rule:
  // the organism names the app, the person approves the scope, and only both open ONE space.
  body += '### A growing log or a large register: row spaces\n';
  body += 'What a group ACCUMULATES or keeps in large numbers — an audit trail, an event log, readings, received messages, a register of thousands of licences, customers or products — belongs in a row space of an organism workspace (manifest `objectTypes[]` with `backing: "rows"`), not in a memory record that grows or gets rewritten: rows are indexed on up to ' + MAX_INDEX_ON + ' fields, written up to ' + MAX_APPEND_BATCH + ' in one call, read with a paging cursor, and charged to the workspace and the organism, never to one member\'s memory. A row is not edited in place: an append with the same `rowId` replaces the row, and when another writer wrote the earlier content the node keeps it as a revision. The node\'s operator sets how many rows one workspace holds, how many megabytes of rows one organism holds and how large one row is (`AIMEAT_WS_ROWS_MAX_PER_WORKSPACE`, `AIMEAT_WS_ROWS_QUOTA_MB`, `AIMEAT_WS_ROWS_MAX_ROW_KB`) and can raise each one; `aimeat_appdev_overview` answers `microservices.stores_first` with this node\'s numbers. A register larger than one workspace is split across workspaces. Rows that every user of ONE app reads, added by its users or its builders, go in the app space\'s own row space instead (`space.rows` in the data map, at most `AIMEAT_APP_SPACE_MAX_ROWS` rows per space). An app running in a person\'s browser reaches ONE such space when two approvals open it: the organism\'s admin names the app in the space (`apps: ["owner/filename"]`), and the person approves the `organism:rows` scope at sign-in (declare it in `<meta name="aimeat-scopes">`). Then, while the person is an active member:\n';
  body += '```html\n';
  body += '<script src="' + nodeUrl + '/v1/libs/aimeat-rows.js"></' + 'script>\n';
  body += '```\n';
  body += '```javascript\n';
  body += 'await AIMEAT.rows.append(organism_id, ws, "event", { app: "shop.html", kind: "order", actor: session.owner, at: new Date().toISOString(), detail: "…" }, { rowId: "order-" + id, occurredAt: when });\n';
  body += 'const { rows } = await AIMEAT.rows.read(organism_id, ws, "event", { limit: 50, where: { kind: "order" } });\n';
  body += '```\n';
  body += 'A space that does not name the app answers 403 and says so — show that sentence, and tell the person which organism admin can open it. Nothing else on the organism opens through this scope: no other space, no records, no documents. Put the space in the data map as `where: "organism-rows"`, and write `rowId` for anything that may be sent twice, so a retry replaces instead of duplicating.\n\n';

  // Reading what the owner's AGENTS produced: services/builder/internal/app-prompt-content.ts (moved verbatim).
  body += buildAgentDataSection() + buildOutsideUsersParagraph();

  // Public Intake — the ONLY way an anonymous (not-logged-in) visitor can submit data into an owner's
  // space. Every other write path requires auth, so lead/contact/feedback/RSVP/survey forms need this.
  body += '### Collecting input from anonymous visitors (Public Intake)\n';
  body += 'Published apps render for logged-OUT visitors, but every write path requires auth — so a stranger cannot save anything directly. For public **lead forms, contact forms, feedback, questionnaires, quizzes, RSVP, waitlists, support intake**, use the Public Intake capability (`AIMEAT.intake`, load `/v1/libs/aimeat-intake.js`). The OWNER defines a form once (server-side, pinned to a destination + an allow-list of fields); anyone then submits with NO login. The node honeypot-screens, per-IP rate-limits, resolves the owner server-side, allow-lists fields, validates against the destination schema, and writes ONE owner-owned record — never exposing other data. Submissions are normal records, so the app reads/aggregates them (stats, dashboards) and agents can triage them.\n';
  body += '```javascript\n';
  body += '// OWNER (once, logged in): define a form. submit_url is the API address, not a page:\n';
  body += '// the link to share is your app page + "?form=" + form_id, and that page draws the form\n';
  body += 'const { form_id, submit_url } = await AIMEAT.intake.defineForm({\n';
  body += '  organism_id, ws, namespace: "crm.contacts",       // destination (a schema-locked workspace namespace)\n';
  body += '  form_id: "contact-us",                             // omit to get an unguessable frm_ token (private link)\n';
  body += '  allowed_fields: ["nimi", "email", "viesti"],       // ONLY these may be set by a submitter\n';
  body += '  required_fields: ["email"], defaults: { tila: "uusi", lahde: "public-form" },\n';
  body += '  honeypot_field: "company_url", mode: "publish",    // "draft" = owner reviews before it goes live\n';
  body += '  title: "Contact us", fields: [{ key: "nimi", label: "Name" }, { key: "email", label: "Email" }] });\n';
  body += '// PUBLIC form page (NO login): render from the descriptor, then submit\n';
  body += 'const form = await AIMEAT.intake.getForm(organism_id, ws, "contact-us");   // title + fields to draw\n';
  body += 'await AIMEAT.intake.submit(organism_id, ws, "contact-us", { nimi, email, viesti });   // works anonymously\n';
  body += '```\n';
  body += 'The form page can be a generic renderer OR your own branded/custom page (multi-step, quiz logic, thank-you upsell) — both call the same two public methods. Never try to write owner data from an anonymous session any other way.\n\n';

  // Images & files — the cross-user display pattern (the #1 storage mistake is base64 embeds)
  body += '### Images & files (cross-user display)\n';
  body += 'Upload files with `visibility: "public"` and display them to OTHER users via the anonymous public URL. Never embed images as base64 data URLs inside memory values — store the file once, reference its URL.\n';
  body += '```javascript\n';
  body += 'const key = "myapp/img-" + Date.now() + ".png";\n';
  body += 'await AIMEAT.storage.upload(file, { key, visibility: "public" });\n';
  body += '// The URL ANYONE (other users, even signed-out) can load in <img src>:\n';
  body += 'const url = "' + nodeUrl + '/v1/pub/" + encodeURIComponent(session.ghii) + "/" + key;\n';
  body += "// Save that url (or { owner: session.ghii, key }) in the entry's memory record.\n";
  body += '```\n';
  body += "Gotcha: `AIMEAT.storage.publicUrl(key)` returns the OWNER's `/v1/storage/...` URL, which requires the owner's auth — it will NOT load for other users. Cross-user image display always uses `/v1/pub/<owner-ghii>/<key>`.\n";
  body += "The same rule covers the app's OWN pictures — logo, background, samples. An asset inlined as a data URI stays in the source forever and re-uploaded on every publish; one app on this node reached 3.18 MB that way, of which 477 kB was base64 and one line was 294 490 characters long, and its author's small changes went from five minutes to forty. Past roughly 300 kB, keep the sources split behind a build step on your own machine that assembles the one HTML file: skill `node:aimeat-app-workstation`, starter `GET /v1/app-templates/workstation-project`. A file that an agent uploads over MCP (aimeat_storage_upload) is stored under the agent's GAII, not the owner's: use the `embed_url` the upload returns, and never build a `/v1/pub/<owner>/<key>` address for that file by hand.\n\n";

  // The prompt-driven workflow (aimeat-prompt.js): AI work done in the person's own chat. Its own
  // file, services/builder/internal/app-prompt-driven.ts, because this one is at the 800-line limit.
  body += buildPromptDrivenSection(nodeUrl);

  // AI
  body += '### AI (prompt-driven)\n';
  body += "aimeat-ai runs AI on the LOGGED-IN USER's own AI providers (text, pictures, speech, transcription, embeddings) — free for the app, and the user controls spend. Load aimeat-auth first; for text gate the control on isAvailable(), for any other capability check `(await AIMEAT.ai.capabilities()).capabilities.<capability>.on` and, when off, show its `fix` (the person's sentence) with a link \"Open AI settings\" to its `settingsUrl`; a refused call returns the same as err.fix and err.settingsUrl. Ask for the capability, not a model.\n";
  body += '```html\n';
  body += '<script src="' + nodeUrl + '/v1/libs/aimeat-auth.js"></' + 'script>\n';
  body += '<script src="' + nodeUrl + '/v1/libs/aimeat-ai.js"></' + 'script>\n';
  body += '```\n';
  body += '```javascript\n';
  body += 'if (await AIMEAT.ai.isAvailable()) {            // false until login + key configured\n';
  body += '  const r = await AIMEAT.ai.complete({ app_id: "my-app", prompt: "Summarise:\\n" + text });\n';
  body += '  render(r.content);                            // also: r.model, r.usage, r.budget\n';
  body += '} else { showHint("Log in and add an AI key to enable this."); }\n';
  body += '// Structured output: const { parsed } = await AIMEAT.ai.completeJson({ app_id, prompt, schema });\n';
  body += '```\n';
  body += 'Always handle isAvailable()===false and catch errors; never hardcode an API key in the app.\n\n';
  body += buildDecideSection(nodeUrl);
  body += "**Any OTHER key the app needs — a weather service, a payment provider, a mail relay — is never asked for, held or sent by the app.** The browser cannot keep a secret, so the call that needs it runs in a server extension, and the extension names the key in an outbound header as `{{secret:NAME}}`: the node fills it from the SIGNED-IN PERSON's own secret store on the way out, and neither the app, the extension's script nor any record ever holds the value. What the app does is tell the person the NAME and the HOST it goes to: \"store your OpenWeather key as `OPENWEATHER_KEY` for host `api.openweathermap.org` on your Access page, Secrets section, or ask your AI to store it\" (an agent stores it with `aimeat_secret_set { name, value, host }` once the owner has ticked `secrets:manage` for it), and the extension declares the same name and host in its manifest's `uses_secrets`. A first use the node refuses names a page where the owner allows it with one press. A call made before the key is stored fails by name (`SECRET_UNKNOWN`, naming the header and the secret), so show that name in the UI rather than a generic error, and never offer a text field for the key itself. The secret store is per person: two people using the same app reach the same service with their own keys, with nothing to configure in the app.\n\n";
  body += "**When one key serves everyone who uses the app (a company's API key), nobody else is asked for it.** The app's owner, who installed the extension, stores the key once in their own secret store with its host and names it for the extension (`aimeat_extension_config_set { name, shared_vault_secrets: [\"NAME\"] }`, or the Extensions page). From then on every user's call goes out with the owner's key, only to that host, and a user who stored a key of the same name uses their own. Every user then spends the owner's key, so the extension checks who calls before it calls out.\n\n";

  // NOTIFICATIONS. The route and the SDK call have existed since July; no builder was told, so no
  // app used them. Two sentences here are what turns "a report is ready" into a push on the person's
  // phone rather than a badge they find next week.
  body += '### Tell the person when something happened (one call)\n';
  body += "When your app finishes something the person waits for (a report, an import, a match), tell them: `await session.notify('Report ready', { body: 'Q2 numbers are in.' })` puts it in their bell and, if they turned push on, on their phone, and a click opens your app. Ask for the `notifications:send` scope in the meta line; the node puts your app's name in front of the title, and the person can mute your app on their Notifications page, so notify about outcomes they asked for, never about your app's own housekeeping.\n\n";

  // TRANSPARENCY. An app that generates content is, in EU AI Act terms, a system with a provider —
  // its owner. There are two ways to handle that: every builder learns the law, or the SDK hands
  // them the record, one call draws the label, and this prompt asks for both. Only the second
  // happens in reality, which is why this section exists and why it names the exact calls.
  body += '### Say that the AI made it (one call, and the app is compliant)\n';
  body += 'When your app generates text, images, audio or video with a model, the person reading it is entitled to know. `AIMEAT.ai.complete()` gives you the evidence and one call draws the label, so this costs you two lines:\n';
  body += '```javascript\n';
  body += 'const r = await AIMEAT.ai.complete({ app_id: "my-app", prompt });\n';
  body += 'render(r.content);                                        // the text, as before\n';
  body += 'AIMEAT.ai.disclose(r.provenance, { target: "#ai-label" }); // the label, in YOUR theme\n';
  body += '// Storing or publishing it? Keep the record with the content:\n';
  body += 'await AIMEAT.data.set(key, AIMEAT.ai.declare({ text: r.content }, r.provenance));\n';
  body += '// A chat surface says so in its first message:\n';
  body += 'AIMEAT.ai.chatNotice({ target: "#chat-top" });\n';
  body += '```\n';
  body += '`disclose()` renders the official EU label using the platform stylesheet and your app\'s own theme tokens, in the reader\'s language, and renders nothing at all when no label is owed — the node decides that, so you pass the object and let it answer. `declare()` returns a copy of your item containing the record, so whoever reads it later still knows how it was made.\n';
  body += 'Declare the posture in your head section, beside your scopes, so the catalogue can show it:\n';
  body += '```html\n';
  body += '<meta name="aimeat-ai" content="generates=text,image; discloses=yes; public-interest=no">\n';
  body += '```\n';
  body += 'Set `public-interest=yes` when the app publishes on public-interest matters (news, health, elections, public administration) — those have a stronger labelling duty and the node raises the label accordingly.\n';
  body += '**If your app infers emotion, mood, attention or any biometric category from a person** (a webcam mood reader, a voice-stress meter, an attention tracker), you must inform the people exposed to it, and that duty is YOURS as the deployer — on your own account, in your own words, before the inference happens. The platform gives you the component (`AIMEAT.ai.chatNotice({ title, body })` takes your own wording); it cannot make the declaration for you, because only you know who is in front of the camera and why.\n\n';

  // Spending guard. Both money paths (the user's OpenRouter credit via aimeat-ai, an agent run via
  // aimeat-agents) are one click away, and the classic accident is five clicks on a button that
  // showed no feedback = five paid runs of the same job. The libs collapse repeats themselves; this
  // section tells the builder to keep that, to ask before a batch, and to show the cost.
  // The app answers for what it does, not the node. An app that takes money or handles personal
  // data has duties the node cannot carry for it, and the builder is the one who knows which
  // category the app falls in. Money means a currency — morsels pace what agents push into the
  // store and buy nothing, so a pacing amount in morsels never makes an app a shop.
  body += '### If the app sells something, or handles personal data — its own legal pages\n';
  body += 'The app answers for what it does; the node it runs on does not. A shop answers for its sales, an app that handles personal data answers for that data. The node gives every published app its own legal pages, written by the owner and served at `/terms`, `/privacy`, `/imprint`, `/refunds`, `/accessibility`, `/cookies` and `/support` under the app\'s address, linked from its head and named in its llms.txt. They are set with `aimeat_app_manage` action `legal` (or PATCH `/v1/apps/{filename}` with `legal`), as markdown, HTML or a link, and every change is written to the app\'s audit log.\n\n';
  body += '**Ask the person which of these the app is, and say what follows.** Every published app: terms of use and a privacy notice (GDPR Art. 13: who the controller is and how to reach them, what is handled and why, on what basis, for how long, who else sees it, the person\'s rights, where to complain — the data map is where those answers come from, so write the map first). An app that takes MONEY in a currency (priced tools, a shop, a subscription): also an imprint (who is selling: name, address, contact, trade register — e-commerce directive Art. 5, DSA Art. 30(7)), refunds and withdrawal (the 14-day right, consumer rights directive), an accessibility statement (the European Accessibility Act asks it of e-commerce services since June 2025, in written and spoken form), and a support page. Morsels are not money: a pacing amount in morsels paces agents and creates none of these duties.\n\n';
  body += '**Design for minimisation and write the reasons down.** If the app handles personal data, the data map records, for every row, why the datum is there and how long it stays; a row nobody can justify does not get stored. That is what an authority asks to see first, and it is what the privacy notice is generated from. Draft the pages with the person from the app\'s own facts, tell them to read every line before publishing, and declare `ai_provenance` on the write: the served page contains the record, and the visible label comes off when the app\'s named reviewer answers for it.\n\n';
  body += '**When the category crosses a line you do not know, say so and look it up before building.** Comparable shops, the store policies (Apple, Google) and the regulation in force change; the node\'s list of pages is the minimum, not the maximum.\n\n';

  body += '### Spending the user\'s money (AI calls and agent commissions)\n';
  body += "Two things here spend real money on the signed-in user's own account: an `AIMEAT.ai.*` call (their OpenRouter credit) and an `AIMEAT.agents.createTask()`/`run()` commission (an agent run, plus that agent's own model spend). Every control that triggers one is a spending control — build it like one:\n";
  body += '- **One click, one run.** Both libraries already collapse repeats: an identical `ai.complete()` that is still in flight returns the SAME promise, and an identical commission returns THAT task for 60 seconds instead of queueing a second one. A purchase through `AIMEAT.commerce` (`buyOffer`, `invokeAppTool` with a price, `buyPacingPack`) that is still running is joined the same way; after it has ended, the next press buys again. Keep that default — pass `allowDuplicate: true` only when the user genuinely asked for a second, parallel run. On top of it, disable the control while its call runs and show the in-flight state, so the screen says what actually happened.\n';
  body += '- **Ask before a batch, and before commissioning an agent.** One summary the user just clicked: run it. "Summarise all 200 rows", "commission the agent", "regenerate everything": confirm first, naming the count and the cost.\n';
  body += '```javascript\n';
  body += 'const r = await AIMEAT.ai.complete({ app_id: "my-app", prompt,\n';
  body += '  confirm: { what: "Summarise " + rows.length + " rows", estimate: "~" + rows.length + " AI calls" } });\n';
  body += 'const task = await AIMEAT.agents.createTask("news-agent", { description }, { confirm: true });\n';
  body += 'if (task.deduplicated) show("That run is already going — here it is.");   // see below\n';
  body += '// Your own flows (buying, bidding, anything paid): AIMEAT.spend.confirm returns true/false\n';
  body += 'if (!await AIMEAT.spend.confirm({ what, detail, estimate, remember: "myapp:bulk" })) return;\n';
  body += '```\n';
  body += 'The dialog is theme-aware, arms its confirm button late (a double-click cannot press it), and with `remember` it offers "don\'t ask again in this session". A cancel rejects with `.code === "SPEND_CANCELLED"` — catch that and just return; it is a choice, not an error to report.\n';
  body += '- **A user action starts a spend — never the page.** No AI call on load, none from an `AIMEAT.live` event, none on a timer, none on every keystroke. If a field feeds AI, debounce it AND require an explicit button.\n';
  body += "- **Show the cost and what is left.** Every completion returns `r.budget` (`spent_today_usd`, `remaining_usd`, `daily_budget_usd`) — put it near the AI control (\"$0.29 of $1.00 used today\"), and the confirm dialog will show the last figure it saw automatically. `AIMEAT.ai.usage()` gives today's snapshot to owner sessions.\n";
  body += '- **A failure gets a message, never an automatic retry.** `QUOTA_EXHAUSTED` / `APP_QUOTA_EXHAUSTED` / `RATE_LIMITED` mean stop and tell the user what happened; a retry loop around a paid call burns the budget it is reacting to. Let the user click again.\n';
  body += '- **Give a running job a cancel button.** After a commission, show the task and its status (`AIMEAT.agents.watch()`), and offer `AIMEAT.agents.cancelTask(name, id)`. An app that fires an agent and shows nothing invites the user to fire it again.\n';
  body += '- **Say when the node returns a run you already have.** The page-level guard does not work across a reload or a second tab, so the NODE applies the same rule: while an identical commission is still open it returns THAT task and sets `task.deduplicated` (with `task.deduplicated_reason`). Show it — "that run is already going, here it is" — instead of reporting a queue that never happened. Name the job yourself with `{ idempotencyKey: "order-" + row.id }` when the wording varies but the work is the same, and use `{ allowDuplicate: true }` for a genuine parallel run.\n\n';

  // Real-time / multiplayer
  body += '### Real-time / multiplayer (optional)\n';
  body += 'For shared live state (presence boards, 1v1 games) use realtime rooms via your authenticated session.fetch. Creating a room needs `social:write` in aimeat-scopes:\n';
  body += '```javascript\n';
  body += '// 1) create or join a room\n';
  body += 'const room = (await session.fetch("/v1/realtime/rooms", { method: "POST",\n';
  body += '  body: JSON.stringify({ name: "my-room" }) })).data;   // → { id, ws_url }\n';
  body += 'const t = (await session.fetch("/v1/ws/ticket", { method: "POST", body: JSON.stringify({ socket: "realtime" }) })).data.ticket;   // 2) a single-use ticket: the node refuses a socket with no credential\n';
  body += 'const ws = new WebSocket(location.origin.replace(/^http/, "ws") + room.ws_url + "&ticket=" + encodeURIComponent(t));\n';
  body += 'ws.onmessage = (e) => handle(JSON.parse(e.data));\n';
  body += '// 3) for low-latency P2P, GET /v1/realtime/ice-servers and use WebRTC\n';
  body += '```\n';
  body += 'Simpler apps can skip rooms and follow shared AIMEAT.data keys with `AIMEAT.live` (the next section).\n\n';

  // Live updates: events first, a timer last, then the firehose trap (build-events-first.ts).
  body += classicLiveUpdatesSection();

  // Agent face — the markdown read-surface agents get on the app URL
  body += '### Agent face (markdown read-surface for agents)\n';
  body += 'A published app has THREE surfaces for AI agents: READ — its agent face, the markdown document the node serves on the app URL when a request prefers text/markdown (Accept header, or ?format=md); ACT — its WebMCP tools (GET /v1/apps/{owner}/{filename}/webmcp); LEARN — its bound skill (GET /v1/apps/{owner}/{filename}/skills). Give your app a good face and agents can use it without scraping the DOM.\n';
  body += 'The face is ONE public memory record, apps.{filename}.agentface, published by the app owner. When the app declares none, the node falls back to converting the app HTML; either way the node appends an "Agent affordances" footer (tools, skills, catalog, agent registration) automatically — never write that footer yourself.\n';
  body += 'Rules:\n';
  body += '- State is stored in records, not the DOM — the face points agents at the public keys, it does not screenshot the UI\n';
  body += '- Update the face on the SAME writes that update the visible view, so agents and humans always see the same state\n';
  body += '- Content + affordances only — headings, data, links; no UI chrome, buttons, or styling talk\n';
  body += '- Public data only — the face is served to anonymous readers; never put private values in it\n';
  body += '- Actions go through tools — link the WebMCP tools for anything an agent should DO, never describe clicks\n';
  body += '- Bind a skill for anything longer than the face can teach (app-bound skills, metadata.binding)\n';
  body += '```html\n';
  body += '<script src="' + nodeUrl + '/v1/libs/aimeat-auth.js"></' + 'script>\n';
  body += '<script src="' + nodeUrl + '/v1/libs/aimeat-agentface.js"></' + 'script>\n';
  body += '```\n';
  body += '```javascript\n';
  body += '// In the same function that saves data and re-renders the view:\n';
  body += 'await AIMEAT.data.set("myapp.entries." + entry.id, entry, { visibility: "public" });\n';
  body += 'await AIMEATAgentFace.publish({\n';
  body += '  title: "My App",\n';
  body += '  sections: [\n';
  body += '    { heading: "Latest entries", body: entries.map(e => "- " + e.title).join("\\n") },\n';
  body += '    { heading: "Data", body: "Entries are public records under myapp.entries.* — read with AIMEAT.data.getPublic(ownerGaii, key)." },\n';
  body += '  ],\n';
  body += '}, { app: "my-app.html" });\n';
  body += '// A plain markdown string works too: AIMEATAgentFace.publish("# My App\\n...", { app: "my-app.html" })\n';
  body += '```\n';
  body += 'Pass { app: "my-app.html" } (your published filename) explicitly — on per-app subdomain origins the filename cannot be derived from the URL (alternatively add <meta name="aimeat-app" content="my-app.html"> to the page). publish() requires a signed-in session (aimeat-auth), and the node serves ONLY the record written by the APP OWNER — a visitor\'s publish is written to their own namespace and is never served, so it is safe to call on every save.\n' + 'When the app\'s content changes outside its own saves (records other people or agents edit), let the app answer ?format=md itself instead: declare <meta name="aimeat-format-md" content="/v1/ext/<your-extension>/<action>"> in the head, where the extension is your own and its action returns { markdown }. The node runs that action as you on each ?format=md request (cached for a few seconds) and serves its markdown with the footer, so the page is always current and nothing has to be republished. The publish refuses an extension you did not install or an action it lacks.\n\n';

  // Design guidelines
  body += 'A third-party library that runs `eval()` or `new Function()` (spreadsheet formula engines, some template libraries) fails silently here: the app origin\'s Content-Security-Policy has no `unsafe-eval`. Turn its eval path off (Jspreadsheet: `parseFormulas: false`) or pick another library.\n\n';
  body += '### Design Guidelines\n';
  body += 'For rich UIs use the self-hosted styling stack (the same one the app-shell templates use) instead of hand-rolling a CSS framework: the `styling` capability pack — daisyUI v5 components + Tailwind v4 utilities + the AIMEAT daisyUI theme + the cortex theme bridge, all loaded from this node (see the capability packs list above). For minimal pages plain CSS variables are fine.\n';
  body += '**The brand is a token, never a hex.** The theme sets `--color-primary` to the AIMEAT coral (#E8564A light, #FF6F62 dark, each with the right readable text colour on top). Write `btn-primary`, `text-primary`, `border-primary` and the brand appears correctly in BOTH modes and under EVERY palette. If you find yourself typing a brand hex into an app, you are creating something that will be wrong the moment the user switches look.\n';
  body += "**The theme system has two axes, and both belong to the user.** `data-theme` on `<html>` is the light/dark MODE (localStorage `aimeat-theme`); `data-palette` is the designed LOOK (localStorage `aimeat-palette`: `aimeat` coral default, `paper` warm editorial serif, `circuit` cold technical mono, `contrast` high-contrast accessible, `mist` quiet neutral — every one defines both modes, its own display face and radii, all contrast-verified; preview them at /lib/samples/themes.html). Style with the daisyUI/theme tokens and all ten combinations work for free. Restore both axes in <head> so there is no flash of the wrong look:\n";
  body += '```js\n';
  body += '(function(){ function mode(t){ document.documentElement.setAttribute("data-theme", t==="dark"?"dark":"light"); }\n';
  body += '  function pal(p){ if(p && p!=="aimeat") document.documentElement.setAttribute("data-palette", p); else document.documentElement.removeAttribute("data-palette"); }\n';
  body += '  mode(localStorage.getItem("aimeat-theme") || (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"));\n';
  body += '  pal(localStorage.getItem("aimeat-palette"));\n';
  body += '  addEventListener("storage", function(e){ if(e.key==="aimeat-theme" && e.newValue) mode(e.newValue);\n';
  body += '    if(e.key==="aimeat-palette" && e.newValue) pal(e.newValue); }); })();\n';
  body += '```\n';
  body += 'An app may SUGGEST a palette that fits its character (a reading app might default to `paper` for first-time visitors via `AIMEAT.auth.setPalette("paper")` before any stored choice exists) — but it never overrides a stored user choice and never builds its own picker: the login pill already holds one.\n';
  body += '**Typography is part of the theme.** Body text is Inter, headings and `.card-title` get the palette display face, `code`/`pre` get JetBrains Mono — automatically, self-hosted, with Finnish ä/ö covered. Never link an external font CDN (the app CSP forbids it) and never fight the display face with a hardcoded `font-family` on headings. Type-scale tokens when you size things yourself: `var(--text-hero)` for the one biggest thing on the page, `--text-title`, `--text-body`, `--text-fine` (13px minimum). Elevation tokens for depth: `box-shadow: var(--elev-card)` resting, `--elev-raise` on hover, `--elev-pop` for menus/dialogs. Motion tokens: `var(--motion-fast|base|slow)` with `var(--ease-out)`.\n';
  body += 'Always include the viewport meta: `<meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover, interactive-widget=resizes-content">` (the last part makes the on-screen keyboard resize the layout instead of hiding bottom inputs). Mobile-first, single self-contained HTML file with embedded CSS + JS.\n\n';

  // Visual design for NON-game apps. Before this section the prompt's only real design content was
  // the game form-language block, which ended by telling every tool app that a flat daisyUI page was
  // "the right default" — so the paved path reliably produced nine identical grey cards with one type
  // size and no focal point. Components are not design; hierarchy is. (ODPS app review, 2026-07-25.)
  // The surface ladder, said out loud. base-100 is the PAGE and the fill daisyUI puts inside form
  // controls; base-200 is the raised card. Ten published apps wrote `card bg-base-100` before that
  // was written down anywhere, and on 2026-07-25 base-100 moved from near-white to the page beige
  // — at which point every one of those cards became exactly the colour of the page behind it.
  body += '### Surfaces — which base is which\n';
  body += 'The order of the theme surfaces is fixed and worth memorising, because getting it backwards makes an app look broken rather than merely plain: **`base-100` is the PAGE** (and the fill daisyUI puts inside inputs and selects), **`base-200` is a raised CARD**, and **`base-300` is wells, dividers and borders**. So a card is `card bg-base-200`, never `bg-base-100`: painting a card with the page colour makes it vanish into the background, and the inputs inside it go with it, because they are filled with that same colour. Never hardcode a hex value for any of these — five palettes ship and they move underneath you.\n\n';
  body += '### Visual design — components are not a design\n';
  body += 'daisyUI gives you correct, accessible COMPONENTS. It does not give you a design, and a page of stacked `card bg-base-200` blocks with one type size reads as unfinished no matter how good the logic underneath is. Six rules turn components into something worth looking at. They cost minutes, not hours:\n';
  body += '- **One focal point per screen.** Decide the single most important thing (the verdict, the number, the next action) and make it visually dominant — bigger, heavier, or the only saturated colour in view. If everything is the same weight, the eye has nowhere to land and the page reads as a wall.\n';
  body += '- **Use at least three type steps, and mean them.** A key metric set in the same 14px run as the sentence around it is invisible. Give numbers that matter display treatment: large, `font-semibold`, `tabular-nums`, tight tracking. Labels go small and `uppercase tracking-wide opacity-60`. Body text stays one comfortable size.\n';
  body += '- **Colour shows meaning or it shows nothing.** Default to neutral surfaces and reserve saturation for state and the primary action. Prefer the quiet variants (`badge-soft`, `alert-soft`, `btn-soft`, `badge-outline`) and keep ONE solid fill for the thing that genuinely has to shout.\n';
  body += '- **Group, do not stack.** Related facts belong in ONE card with internal structure, not one card each. A vertical run of more than about five sibling cards is a sign the content was never grouped. Give cards an edge (`card-border` / `border border-base-300`): the surface step alone makes a card read as a lighter patch, the hairline makes it read as a card.\n';
  body += '- **Cap the measure, use the space.** Long prose past ~70 characters per line is tiring, and a single `max-w-5xl` column on a wide screen is mostly empty gutters. Either keep the container narrower or put the freed width to work (a summary rail, a two-column split via `AIMEAT.ui.layout`).\n';
  body += '- **Design the empty, loading and error states.** They are most of what a new user sees. Use `AIMEAT.ui.motion.skeleton()` rather than a spinner (shimmer in the SHAPE of the coming content reads as fast; a spinner reads as stuck), and say what an empty state means plus what to do about it.\n';
  body += 'Reach for the cortex UI packs before hand-rolling: `aimeat-ui-motion` (`statTiles()` for a KPI row with count-up numbers and sparklines, `skeleton()`, `staggerIn()` for lists), `aimeat-ui-viewers` (`DataTable`, `List`, `Timeline`), `aimeat-ui-layout` (`MainDetail`, `DashboardGrid`, `Split`). Hand-rolling a `<ul>` where `statTiles` was one script tag away is the single most common reason an AIMEAT app looks poorer than it is.\n\n';

  // Mobile safety checklist — the recurring "it looks tiny / overflows on a phone" class of bug,
  // as positive DO-rules. The app-shell templates already bake these in; hand-rolled layouts must
  // follow them. (Distilled from the curated mobile pitfalls — auth-pill-overflow, grid-track-blowout.)
  body += '### Mobile safety checklist (do these — they prevent the #1 phone bug)\n';
  body += 'One element wider than the screen makes mobile browsers shrink-to-fit the WHOLE page, so every font renders tiny. Prevent it:\n';
  body += '- **`body { overflow-x: clip; }`** — an extra guard against horizontal overflow. Use `clip`, NOT `hidden` (hidden makes body a scroll container and breaks `position: sticky` headers).\n';
  body += '- **The login pill folds itself on a phone, at any address the app is served from.** At 600px and below `mountLoginButton` shows one small button and puts the rest in a popover: signed in, the account button holds the whole pill; signed out, Sign In stays in the row and the language, light/dark and palette controls are behind a settings button. Pass `compact: false` only if you lay out the full row yourself. Do NOT put other fixed-width widgets in the header row next to it; let header children shrink (`min-width: 0`).\n';
  body += '- **CSS grid: use `grid-template-columns: … minmax(0,1fr)` and `min-width: 0` on grid/flex children.** A plain `1fr` is `minmax(auto,1fr)`, so a wide non-wrapping child (a table, `<pre>`, long code) inflates the track and overflows the page even inside an `overflow-x:auto` wrapper. `minmax(0,…)` + `min-width:0` let it shrink so the wrapper actually scrolls.\n';
  body += '- **Wrap wide content** — put tables / code blocks / diagrams in a `overflow-x:auto` container, and `flex-wrap: wrap` any toolbar/nav row whose item count can grow (tabs, pager dots).\n';
  body += '- **Verify**: at 390px (portrait) AND ~844px (landscape), `document.documentElement.scrollWidth === clientWidth` (zero horizontal overflow) and body text stays ≥14px. Under `overflow-x: clip` that check passes even when something is cut off at the edge, so also measure per element: `[...document.querySelectorAll("body *")].filter(e => e.getBoundingClientRect().right > document.documentElement.clientWidth + 0.5)` must be empty.\n';
  body += 'For a focused view (chat/editor/wizard) on ≤760px, go full-screen (`position:fixed; inset:0` gated on an is-active class) with a Back affordance, rather than sharing the screen with app chrome.\n\n';

  // Mobile INPUT, which is a different failure from mobile layout and was missing until
  // aimeat-input v1.0.0 (2026-08-12). Everything above this point is about what the page LOOKS
  // like on a phone; a layout that passes every check above is still unusable if its controls only
  // answer a mouse. The rule is stated as one default (tappable) plus the one option that has to
  // be declared (axis), because that is what a builder gets wrong unaided.
  body += '### Mobile input — make a control answer a finger, a mouse and a keyboard\n';
  body += 'A layout that passes every check above is still unusable if its controls were built for a mouse. Load `aimeat-input` and let it decide:\n';
  body += '```html\n';
  body += '<script src="' + nodeUrl + '/v1/cortex/aimeat-input/libs/aimeat-input.js"></' + 'script>\n';
  body += '```\n';
  body += '- **`AIMEAT.input.tappable(el, onActivate)` for every button, card, tile, chip and list row.** It is built on `click`, so a tap, a mouse and Enter/Space all arrive once and a screen reader announces the control. It adds what the browser does not: `touch-action: manipulation` (removes the 300ms tap delay), no grey iOS flash, the 44px minimum target, and `role` + `tabindex` on an element that is not natively a button.\n';
  body += '- **Do not hand-roll `addEventListener("touchstart", …)`.** It produces three bugs at once: the handler fires twice (touch, then the synthetic click), it triggers while the user is scrolling past, and the control becomes unreachable by keyboard.\n';
  body += '- **`AIMEAT.input.on(el, { tap, longPress, swipe, dragStart, dragMove, dragEnd }, { axis })` when a click is genuinely not enough** — a canvas, a map, a row that both taps and swipes. Every gesture gets a desktop path by default: arrows fire `swipe`, Enter/Space fire `tap`, a right click fires `longPress`.\n';
  body += '- **Declare `axis` on anything that also scrolls.** The pack sets `touch-action` from the handlers you registered, and `axis: "x"` becomes `pan-y`, so the user can still scroll a list vertically while swiping a row sideways. Leaving it at `"both"` takes the element out of scrolling entirely: right for a canvas, wrong for a list.\n';
  body += '- **A game that needs continuous direction** uses `AIMEAT.input.pad(host, { onChange })`, a virtual thumbstick whose vector WASD and the arrow keys also drive. Read `pad.value()` from the game loop.\n';
  body += '- **Verify with a real touch:** every interactive element measures at least 44x44 CSS px, and a tap handler runs ONCE (log a counter and tap once — two entries means a hand-rolled touch listener is still there).\n\n';

  // The reserved bottom strip. Fixed node marks (the AI-disclosure label and the aimeat.io
  // attribution badge, one row at the bottom-left) ride every served app and always win the paint, so an
  // app's own fixed bottom bar ends up covered unless it lifts itself clear. The node publishes the
  // strip height as --aimeat-chrome-bottom (utils/app-chrome-reserve.ts via app-serve-marks.ts);
  // this section is the app-side half of that contract. (Oma talo stats bar under both marks at
  // 390px, 2026-08-02.)
  body += '### The node\'s bottom chrome strip — lift your bottom UI clear of it\n';
  body += 'Every served app has permanent marks on one row fixed to the bottom-left corner: the AI-disclosure label (a compact icon pill whose statement opens above it on hover or tap) and the aimeat.io attribution badge (a small round button beside it). They are node chrome, they always paint on top, and they stay — so design the bottom edge of the app as RESERVED. The node tells you exactly how much: at serve time it sets `--aimeat-chrome-bottom` on `:root` (one strip height in px, every viewport). Read the variable rather than hardcoding numbers, and give it a fallback matching the current geometry (46px) so a locally previewed file lays out correctly too:\n';
  body += '```css\n';
  body += '/* Fixed/sticky bottom bars sit ABOVE the strip */\n';
  body += '.bottom-bar { bottom: var(--aimeat-chrome-bottom, 46px); }\n';
  body += '/* Scroll containers pad past it so the last row is reachable */\n';
  body += '.scroll-area { padding-bottom: calc(var(--aimeat-chrome-bottom, 46px) + 12px); }\n';
  body += '```\n';
  body += 'The same applies to full-screen focused views: give their bottom input row the same `padding-bottom`. When the node\'s chrome geometry changes, the served variable overrides your fallback automatically — that is the point of reading it.\n\n';

  // Installing the app on a phone. An app's own agent made a PNG icon, stored it with
  // aimeat_storage_upload (which writes to the agent's own namespace) and expected it to become the
  // home-screen icon, which is read from the owner's (2026-11-14). The node serves the manifest itself.
  body += '### Installing the app on a phone, and its home-screen icon\n';
  body += 'The node makes every published app installable: it serves the web-app manifest and offers "Install this app". Do not write a manifest or a service worker of your own for that. An app that opens only for some people (signed in, an access code, a payment) can be installed only by them. The home-screen icon is a PNG set with `aimeat_app_manage` action `icon_upload` (`icon` as base64, or `storage_key` of a PNG you stored with `aimeat_storage_upload`); a file you upload never becomes the icon by its key alone. Action `marks` answers who can install the app and whether it has its own icon.\n\n';

  // Visual verification. The mobile checklist proved a machine-checkable rule beats good intentions
  // (scrollWidth === clientWidth). These are the same idea for appearance: an app can pass every
  // functional test and still ship an unreadable dark theme, because nobody ever opened it.
  body += '### Verify what it LOOKS like, not just that it works\n';
  body += 'An app can pass every functional check and still be unreadable, because the builder developed in one theme and never opened the other. Before calling a UI finished, run these on the real page:\n';
  body += '- **Open BOTH modes.** Set `data-theme` to `light` AND `dark` and look at each. A dark screenshot is not optional — it is where hardcoded colours, invisible card edges and solid-fill badges go wrong. If you used only tokens, spot-check one non-default palette too (`document.documentElement.setAttribute("data-palette","circuit")`): a token-clean app passes every palette for free, and a hardcoded colour shows up immediately.\n';
  body += '- **Contrast**: body text ≥ 4.5:1 against its own background, large/bold text and UI components ≥ 3:1. The AIMEAT theme tokens are pre-verified in both themes, so if you only used tokens you are done; the moment you hardcode a colour you own its contrast.\n';
  body += '- **Brand present**: `getComputedStyle(document.documentElement).getPropertyValue("--color-primary")` resolves to the AIMEAT coral, and the primary action on screen actually uses it.\n';
  body += '- **Type scale real**: at least three distinct rendered font sizes, and the largest one is on the thing that matters most — not on a decorative page title above a wall of identical 14px text.\n';
  body += '- **No horizontal overflow** at 390px and ~844px (the mobile checklist above).\n';
  body += 'This one-liner returns the audit; run it in each theme:\n';
  body += '```js\n';
  body += '(() => { // elements carrying their OWN text — a leaf-only filter misses "31" inside <div>31<span>%</span></div>\n';
  body += '  const el = [...document.querySelectorAll("body *")].filter(e => [...e.childNodes].some(n => n.nodeType === 3 && n.textContent.trim()));\n';
  body += '  const px = e => parseFloat(getComputedStyle(e).fontSize);\n';
  body += '  const sizes = [...new Set(el.map(px))].sort((a,b) => b-a);\n';
  body += '  const d = document.documentElement;\n';
  body += '  return { theme: d.getAttribute("data-theme"), primary: getComputedStyle(d).getPropertyValue("--color-primary").trim(),\n';
  body += '    typeSteps: sizes, biggestText: el.find(e => px(e) === sizes[0])?.textContent.trim().slice(0,60),\n';
  body += '    smallestText: sizes[sizes.length-1], overflowPx: d.scrollWidth - d.clientWidth }; })()\n';
  body += '```\n';
  body += 'Pass: `typeSteps.length >= 3`, `overflowPx === 0`, `primary` resolves to the active palette\'s brand token (the coral under the default palette), `biggestText` is genuinely the most important thing on the page (if it is a decorative glyph or the page title, your hierarchy is upside down), and `smallestText >= 11` — note daisyUI renders `badge-xs` at 10px, so prefer `badge-sm` for anything a user has to read.\n\n';

  // Publish gate for dialogs + live data. Both bugs this encodes shipped from checks that
  // PASSED: an overlay verified only at 390px (it rendered below the footer on desktop), and a
  // "0 console errors" reading on an app that repainted its open dialog every second. Proxy
  // measurements generalise badly; these three are the actual behaviours.
  body += '### Before you call it done: measure it, do not glance at it\n';
  body += 'A clean console, compiling JS and one screenshot at one size prove almost nothing. If the app has a **dialog/overlay** or reads **live data**, run these three and report the numbers:\n';
  body += '1. **Three viewports, every interactive surface**: 390x844, 1280x900 and **1280x460**. The short one is the one that catches it: a centred/overlay panel that looks perfect at 900px high often clips its own top, becomes unscrollable, or renders below the page at 460px. Check `document.documentElement.scrollWidth - clientWidth === 0` at each, and that the dialog\'s top edge is >= 0 and its close control reachable.\n';
  body += '2. **Live channel connected, dialog open, count the repaints.** Put a `MutationObserver` on the open panel\'s content node and watch for 20 seconds while other work is happening on the account. Expected: **zero**. Anything above zero means a live event is repainting a surface the user is reading.\n';
  body += '3. **Read the network log after 60 idle seconds.** A repeating full listing is a bug even when nothing visibly breaks: it is a poll you did not intend. Gate it (see the live-updates section) so an idle app is idle.\n';
  body += '4. **If anything in the app costs money** (an AI call, an agent commission): open the network log, click that control FIVE times as fast as you can, and count the requests. Expected: **one**. Then RELOAD the page and commission the same job again — the node answers with the run you already have (`task.deduplicated`), and your UI must say so rather than claim a new one. Report both.\n';
  body += '5. **If the app generates content with a model**: the AI label is VISIBLE at all three viewports in both themes, and a generated item you stored contains its provenance record. Open the stored record and look for `aiProvenance` — the label on screen and the record in storage are two separate things and both are owed.\n';
  body += '6. **The bottom chrome strip is clear at all three viewports**: scroll every scrollable surface to its end and confirm the last row and every fixed bottom control sit fully above the node\'s bottom marks (the AI label and the aimeat.io badge). If anything of yours renders under them, apply the `--aimeat-chrome-bottom` rules from the bottom-chrome section.\n';
  body += 'Verify the FEATURE too, not just the render: perform the real interaction (commission the thing, save the thing, delete the thing) and confirm the result actually appears and persists. "It did not crash" is not a pass.\n';
  // Last item on the list on purpose: it is the one that costs nothing now and costs somebody hours
  // later, so it belongs where the work is being declared finished rather than in the middle.
  body += '7. **Write the data map** (see its section above) if the app stores anything at all. It is the only place the next person or AI can read where this app puts what and why, and without it they will read your source, give up, and put their new thing wherever they can reach. Check your own work against it: if the `form` you declared and the places your rows are actually stored disagree, the storage is wrong, not the map.\n\n';

  // Game form language — palette alone reads as a dashboard; the FORM LANGUAGE makes the game.
  // Born from pitfall app/candy-palette-alone-is-not-a-game-look (TOWER TETRIS, 2026-07-19).
  body += '### Game / playful look — form language, not just palette\n';
  body += 'A game styled with only bright colors on white rounded cards still reads as a SaaS dashboard. Users judge this instantly. If the app is a game (or wants a playful/energetic feel), change the FORM LANGUAGE:\n';
  body += '- **Display type**: load the `fonts` pack (self-hosted Baloo 2 + Bangers — never an external font CDN) and give headings/numbers/buttons EXTRUDED depth: an 8-direction outline + a hard shade + a soft drop via layered text-shadow. A candy logo = per-letter colored <span>s with small individual rotations.\n';
  body += "- **Sticker cards**: 3px solid border (white in light / dark-tinted in dark) + an OFFSET color shadow (e.g. 6px 6px 0 rgba(...)) + a slight rotate(±1-2deg) per card + gradient tint backgrounds — instead of flat white panels.\n";
  body += '- **Frame the play area**: wrap the game canvas in a gradient border div; give its interior life (checkerboard tint, inner glow) instead of a plain background.\n';
  body += "- **Juice**: screen-shake keyframes on big events, scale-pop on changing numbers, a shine-sweep ::after on primary buttons, floating combo text. Small, cheap, and they make most of the game feel.\n";
  body += '- **Ambient life belongs IN the scene**: with a 3D/canvas view, decorations must be world objects (orbiting meshes, drifting sprites INSIDE the canvas) — never flat absolutely-positioned CSS elements over the canvas; those do not parallax and read as mistakes. CSS sky layers (clouds/stars) BEHIND a transparent canvas are fine.\n';
  body += 'Non-game apps: skip THIS section, but do not skip design — apply "Visual design: components are not a design" above. A tool app still needs a focal point, a real type scale and grouped content; it just gets there with restraint instead of stickers and juice.\n\n';

  // Rules
  body += '### Important Rules\n';
  body += '- Return the COMPLETE HTML file, not fragments\n';
  body += '- Never use literal closing script tags in JS comments or strings\n';
  body += '- Keep it as a single self-contained HTML file\n';
  body += '- Load only the libraries you actually use; load aimeat-auth before libs that need a session\n';
  body += '- Gate AI features on AIMEAT.ai.isAvailable() and handle the logged-out / no-key case\n';
  body += '- Generating text, images, audio or video? Call AIMEAT.ai.disclose(r.provenance) so the user sees the label at first exposure, keep the provenance object and attach it with AIMEAT.ai.declare() to anything you store or publish, declare <meta name="aimeat-ai">, and open a chat with AIMEAT.ai.chatNotice()\n';
  body += '- Treat every paid control (AI call, agent commission) as spending: one click = one run, confirm before a batch, show the budget, never retry a failed paid call automatically\n';
  body += "- Theme with the platform tokens; respect BOTH user choices — light/dark mode (localStorage \"aimeat-theme\", OS-preference fallback) and palette (localStorage \"aimeat-palette\") — and never build your own theme/language/palette control (the login pill holds the cluster)\n";
  body += '- Include error handling and loading states for API calls\n\n';

  // Conscious-upgrade rule (improve mode): library packs version consciously, never silently.
  if (isImprove) {
    body += '### Library packs in the app you are improving\n';
    body += 'If the app loads a capability pack (a /lib/ or /v1/cortex/ script from the list above), fetch that pack\'s detail first: GET ' + nodeUrl + '/v1/library-packs/<id> — read `ai_doc` (current usage) and `changelog`. If the changelog shows changes since the app was built, EXPLAIN them to the user (what changed and what it means for this app) and upgrade the app\'s usage only with their consent — never silently rewrite working library code to a newer idiom. Major versions ship as NEW files (e.g. chartjs@4.js stays forever when chartjs@5.js appears), so an app that keeps its current include lines keeps working.\n\n';
    body += 'Cortexes and server extensions on this node keep every version they publish, and an address can pin one: `' + nodeUrl + '/v1/cortex/<name>@<version>/libs/<file>` and `/v1/ext/<name>@<version>/<action>` keep serving that version after the cortex or extension moves on; the bare address serves the latest. Pin the version you built against unless the user asks for the latest. Before adding a library or an extension, read GET ' + nodeUrl + '/v1/dependencies: it lists every cortex and extension here and which apps use them (read from the published source, never written by hand), so you reuse what exists instead of building it again; GET /v1/cortex/<name>/versions and GET /v1/extensions/<name>/versions list the kept versions.\n\n';
  }

  // Agentic-coder note: MCP-connected agents publish directly instead of the human paste flow.
  body += '### If you are an agentic coder with AIMEAT MCP tools\n';
  body += 'When `aimeat_*` MCP tools are available in your environment (Claude Code, Cursor, OpenHands, any MCP client), they are already authenticated as the user — USE THEM for node operations instead of raw HTTP: `aimeat_app_publish` to publish/update the app (upload mode for files > 1 KB), `aimeat_storage_upload` for files, `aimeat_memory_write`/`aimeat_memory_read` for data, `aimeat_discover` for discovery. Register throwaway accounts only for cross-user testing; the app itself is published under the user\'s own account via MCP. The publish walkthrough below is for HUMANS pasting in a chat — skip telling it to an MCP-equipped agent, just publish.\n';
  body += 'Load the standard build skill first: `aimeat_skill_get` with ref `node:aimeat-app-builder` (spec-first workflow, research-before-building, publish checklist). Research with ONE call: `aimeat_appdev_overview` (pass your OWN model id — self-identify, never ask the user) — your existing apps + template proposals, library packs with per-model proofs, curated + learned pitfalls. Skim the pitfalls for the areas you touch before you hit them.\n';
  // The capability list (docs/AIMEAT-Feature-List.md, held whole by check:feature-reach): what the node
  // does beyond the libraries, so an app hands a job to the node instead of rebuilding it in the page.
  body += 'Before you design a feature, read what the node itself can do: `aimeat_handbook_get` with `tier: "features"` lists every capability by area (agents that work on a schedule, workflows, mail, payments, signing, receivers, data packages, what the owner lets every AI do without asking), and GET ' + nodeUrl + '/v1/everything is the same list. Give a job to the node when it already does it, and tell the person which capability the app uses, in plain words.\n';
  // The spec token. Added 2026-08-11 after an app went live with three defects this document
  // already answers, published by an agent that never fetched it: the soft "read this first" in the
  // MCP instructions and in the skill changed nothing, while the machine-readable `mobile_hints` in
  // a publish response changed behaviour immediately. So the ASK became a value to carry.
  body += 'Send the spec token when you publish: `spec_token: "' + SPEC_TOKEN_SLOT + '"` on `aimeat_app_publish` (or in the POST /v1/apps body). It is the digest of THIS document; it changes when the spec changes, so passing it says which version you actually built against. Publishing without it returns `spec_check: { status: "missing" }` and publishing against an older one returns `"stale"` — neither refuses the publish, both mean fetch GET ' + nodeUrl + '/v1/prompts/build-app again and read what changed. If the owner tells you to skip the spec, send `spec_ack: "skipped-by-owner"`; that is recorded rather than silent.\n';
  body += buildFinishChecklist();
  body += 'Namespace rule: data written through MCP tools is stored under the AGENT\'s identity (GAII, `name#owner@node`), NOT the human owner\'s — so a browser app reading the signed-in owner\'s keys will NOT see it. When agents seed or share data the app must read: store the author identity inside each record, write such keys with public visibility and read them with `AIMEAT.data.getPublic(<full agent GAII>, key)`, or add `?owner_scope=true` to memory reads (resolves the owner\'s agents\' keys too).\n\n';

  // After-build publish walkthrough (new-app mode only)
  if (!isImprove) body += publishWalkthrough(nodeUrl);

  // ── full: language line + header (new mode) + body ──
  // The language line follows the UI language, but the USER's own words win: someone who writes
  // "in Finnish please" into their idea and then gets an English app has been overruled by a
  // default they never saw (UX-remake v3, measured in the Fatalii run). Additive sentence only.
  let full = 'Language: talk to me and write ALL user-facing text (UI labels, buttons, messages) in ' + pbLang + '. These build instructions are in English, but converse with me and build the app interface in ' + pbLang + '. If I ask for another language anywhere in my idea or in the conversation, that wins over this line.\n\n';
  if (!isImprove) {
    full += 'Help me build a single-file HTML app that runs on AIMEAT.\n';
    full += 'My initial idea: ' + idea + '\n\n';
    full += buildResearchStep();
    full += '## Step 1 — Interview me first\n';
    full += 'If I have not described my idea above, your FIRST reply must ask me what I want to build. Then ask me these in ONE message and wait for my answers:\n';
    full += '1. What kind of app? (message board · multiplayer game · notes/journal · habit or expense tracker · family tools like shared lists/calendar · drawing/creative · music jam · real-time collaboration · offer or need help/services · something else)\n';
    full += '2. What should it be called?\n';
    full += '3. How should it look and feel? (e.g. dark neon · cozy · sleek minimal · fun colorful) — it must support BOTH light and dark.\n';
    full += '4. Data: SHARED (a community space others can see and add to) or PRIVATE (only mine)?\n';
    full += '5. Should it use AI features (summaries, suggestions, generation)? If yes I can enable them via aimeat-ai.\n';
    full += '6. Does it need any special capabilities? (charts/graphs · editable flow or mindmap diagrams · static text-defined diagrams · a game or heavy 2D animation · generative art / creative canvas · 3D · live multi-user/realtime) — each maps to a capability pack in Step 2; include only what I pick.\n';
    full += 'Skip any question I already answered in my idea above. Use my answers to customise everything in Step 2.\n\n';
    full += buildDataMapStep('classic');
  }
  full += body;

  return { full, body };
}

/**
 * The spec token: a short digest of the build spec as this node currently serves it.
 *
 * WHY A DIGEST AND NOT A CONSTANT. A fixed string would prove only that somebody, at some point,
 * saw a document by this name. A digest changes the moment the spec changes, so a token that still
 * matches is evidence the publisher read the version that is in force now — and a token that no
 * longer matches names its own remedy ("fetch it again"). It is a memory aid for an agent, not a
 * credential: nothing here is secret and the gate warns rather than refuses.
 *
 * Canonicalised on `improve` mode with no idea and English, because those are the axes that vary
 * per REQUEST rather than per spec — a token that changed when the caller passed `?idea=` would be
 * stale for everybody and would teach agents to ignore it. The node's own base URL IS part of the
 * digest: the library URLs a self-hosted node serves are part of what the spec says.
 */
const specTokenCache = new Map<string, string>();

export function buildAppSpecToken(config: AimeatConfig): string {
  const cached = specTokenCache.get(config.baseUrl);
  if (cached) return cached;
  // The slot is still unfilled here, which is the point: the digest is taken over the spec text
  // WITHOUT its own token in it.
  const canonical = composeAppPrompt(config, { lang: 'en', mode: 'improve' }).body;
  const token = 'spec-' + createHash('sha256').update(canonical, 'utf8').digest('hex').slice(0, 12);
  specTokenCache.set(config.baseUrl, token);
  return token;
}

/**
 * Compose the canonical build-an-app prompt, with the spec token written into it.
 *
 * Every caller goes through here — the app-catalog's `body`, an agent's `full`, the `?format=txt`
 * plain-text form — so no consumer can end up with a prompt that names no token.
 */
export function buildAppPrompt(
  config: AimeatConfig,
  opts: BuildAppPromptOptions = {},
): { full: string; body: string } {
  const token = buildAppSpecToken(config);
  const { full, body } = composeAppPrompt(config, opts);
  return { full: full.split(SPEC_TOKEN_SLOT).join(token), body: body.split(SPEC_TOKEN_SLOT).join(token) };
}
