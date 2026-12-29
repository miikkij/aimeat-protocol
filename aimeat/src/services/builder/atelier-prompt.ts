/**
 * @file src/services/builder/atelier-prompt.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The Atelier track's build spec (TARGET-074) — the OTHER canonical app-building
 *   prompt, beside Classic's build-app-prompt.ts and deliberately separate from it. The two
 *   tracks have their own guides that never teach each other's mechanics; the only shared ground
 *   is the platform's general rules (data shapes, scopes, publishing).
 *
 *   GENERATED, NOT WRITTEN. The component catalogue and the look tables below are DATA, and the
 *   prompt text renders from them — the surface-layout lesson: a hand-written list drifts, and
 *   the builder then reads the resulting refusal as "the AI is broken". When the app-ui
 *   declaration registry lands (phase 2 of the target), these arrays move into it and this file
 *   renders from that instead; the exported names are the seam.
 *
 *   WHY THIS PROMPT IS SMALL where Classic's is ~40 kB of prose: everything the Classic spec has
 *   to TEACH (mobile safety, theme restore, chrome reserve, ARIA, animation discipline, designed
 *   states) the Atelier kit CARRIES structurally, so the spec only has to hand over the
 *   vocabulary and the few rules the structure cannot enforce.
 * @structure
 *   - ATELIER_COMPONENTS / ATELIER_FEATURE_POINTERS — the catalogue data the prompt renders from
 *   - the recipe half (the four doors, the living record, the six patterns) is
 *     build-atelier-recipe.ts
 *   - ATELIER_LOOKS / PALETTE_COLOR_WORDS — the look picker + the imagery pipeline's style words
 *   - composeAtelierPrompt(config, opts) — { full, body }
 *   - buildAtelierSpecToken(config) — digest of the body, for the publish spec gate
 * @usage
 *   import { buildAtelierPrompt, buildAtelierSpecToken } from './atelier-prompt.js';
 *   const { full, body } = buildAtelierPrompt(config, { lang: 'en', mode: 'new' });
 * @version-history
 *   v1.62.0 — 2026-12-29 — ADDITIVE: "Never" names a password field of the app's own. ATELIER_SPEC_COVERS
 *     names the learned pitfalls the specification says (services/appdev/internal/pitfall-covers.ts).
 *   v1.61.1 — 2026-12-28 — The body answered with a pasted text is the one in that text.
 *   v1.61.0 — 2026-12-28 — The data model, its components and its first step are in the specification of Atelier 2
 *     (atelier-2-prompt.ts) and no longer here: this one gets repairs only (Jouni, 2026-12-28).
 *   v1.53.0 — 2026-12-24 — ADDITIVE: the section "The data model comes before the code" (part `patterns`),
 *     its line in "Data, in short", and records and detail in the catalogue (atelier-data-model.ts).
 *   v1.60.0 — 2026-12-21 — ADDITIVE: Finishing gains "The accessibility statement": the keyboard
 *     walk's findings set as format statement (services/app/internal/accessibility-statement.ts).
 *   v1.59.1 — 2026-12-21 — The app component's summary names the sign-in card's own button and
 *     signInWhy (kit 0.77.0); the words it quoted changed.
 *   v1.59.0 — 2026-12-20 — ADDITIVE: Finishing gains "The keyboard", the keyboard walk before publish
 *     (focus order, a dialog that keeps and gives back the focus, names, one h1), in step with
 *     VERIFY_SECTION step 7 and skill aimeat-frontend-verify.
 *   v1.58.0 — 2026-12-20 — ADDITIVE: the platform paragraph names the one home of an app's words on
 *     the kit (AIMEAT.atelier.i18n) and says AIMEAT.fmt and AIMEAT.id() are on the page already.
 *   v1.57.0 — 2026-12-19 — ADDITIVE: the section "What this node already does: find the need
 *     before you design" after "The Atelier track", in part `start`: one line per need a person
 *     says, with the library that does it (buildNeedTable, from the registry). The library list was
 *     83 000 characters into the text, and most apps wrote by hand what a library does.
 *   v1.56.0 — 2026-12-04 — ADDITIVE: the section "Cultivar: a part is copied between two marks"
 *     after the Design Book's mosaic section (atelier-cultivar.ts), in part `book`: how a working
 *     part is found, copied between its marks and never loaded from an address, and that an app
 *     which changes its copy writes the reason.
 *   v1.55.0 — 2026-11-28 — ADDITIVE, under the game shell: the play-field rule is about the
 *     picture and holds inside the canvas too (a published adventure drew a side column, a
 *     heading band, a framed scene and button strips in Phaser), `pixelArt` is for real pixel art
 *     only, and a Text is never scaled to fit. A game is drawn sharp (the default
 *     under 'fit', the design size still the unit), its level fills the view, it has a world behind it and
 *     sound from its first version, and recorded audio is only what the owner may publish.
 *   v1.54.0 — 2026-11-28 — ADDITIVE, under the game shell: in a game the play field is the page
 *     (the stage frame, the HUD, menus and controls drawn over it, no page parts beside the canvas).
 *     Two games built from the shell read as a web page with a game in it (Jouni, 2026-11-28).
 *   v1.53.0 — 2026-11-28 — ADDITIVE, the interview: who the app is for and whose each kind of data
 *     is are said first, also on an order that says to decide, and asked when the order does not
 *     say (Jouni, 2026-11-28). Interview mode only; the body and its spec token are unchanged.
 *   v1.52.1 — 2026-11-28 — "Data, in short" names the platform sections `lib-auth`, `lib-data`,
 *     `lib-i18n` and `lib-fmt`: in the first measured round after they shipped, two of five builders
 *     found them and the other three still searched the libraries' source.
 *   v1.52.0 — 2026-11-27 — The interview: one line for an order that already carries its answers
 *     and says to decide (no questions, no drawn layouts, the plan written once). The genre fork:
 *     one sentence that the fork is made on the node (aimeat_app_draft_seed with `template`) and
 *     changed in place. Both additive.
 *   v1.51.0 — 2026-11-27 — "The frame, the moments and the owner's templates" (atelier-moments.ts,
 *     part `screens`) after "The phone and the desktop": optional for the builder, and no existing
 *     sentence changes (wish-atelier-contextual-templates-pyynt-lohko-ask).
 *   v1.50.1 — 2026-11-25 — Finishing reads the size matrix from app-record/publish-finish.ts, the text the
 *     handbook, the skills and the publish answer read; it called its four sizes "these three" and
 *     said every app owes all four items, where the owed items depend on the level (skill step 9).
 *     The part `libraries` is at MAX_PART_CHARS, so face_set is named in step 9 and next_steps only.
 *   v1.50.0 — 2026-11-20 — The level is the finest unless the owner chose a lower one (item 0 is no
 *     longer a question). "The phone and the desktop" (atelier-screens.ts, part `screens`): the two
 *     layouts decided from the tasks. Finishing's size matrix gains 1920×1080.
 *   v1.49.0 — 2026-11-20 — "How the person's own AI uses the app" (atelier-ai-path.ts) after "Data,
 *     in short": the build style the proposal recommends, the path into the app, what the bound
 *     skill holds. The text named no app tools and no skill content until now.
 *   v1.48.0 — 2026-11-19 — "The Atelier track" and "Never" say this is the one build guide and the
 *     Classic one is retired, with section from-classic for an app built on it.
 *   v1.48.0 — 2026-11-19 — `delivery: 'paste'` (atelier-platform.ts atelierPasteDelivery): the text an
 *     AI that cannot connect reads, with a preface that skips the tool steps and the publish-by-hand
 *     section at the end. The body and its token are unchanged.
 *   v1.47.0 — 2026-11-15 — ADDITIVE: Finishing gains "Installing the app, and its home-screen icon"
 *     (icon_upload, who can install), the same text as build-app-prompt.ts
 *     (wish-kirjautumista-vaativa-sovellus-asentuu-puhelimeen-ja-agentti).
 *   v1.46.1 — 2026-11-15 — Words only (Jouni: the prompts work better when they explain the thing):
 *     "an admin or monitoring screen" for the machine room, "the log view" for the log vane, "the one
 *     colour you set" for the one colour door.
 *   v1.46.0 — 2026-11-11 — ADDITIVE (Jouni approved it): Finishing gains one paragraph with
 *     two checks. The console is read with the browser's own warnings while the app works, and an
 *     app that computes every frame is run with the JavaScript compiler off. An app built from this
 *     spec went out with frames of 59 ms in a browser without its JIT and then with a WebGL warning
 *     that counted to 256; both times "no console errors" had been checked and was true.
 *   v1.45.0 — 2026-11-08 — Jouni asked for it (B): the level is the interview's question 0 and decides
 *     the rest (a prototype asks three questions, draws no layouts, no introduction, the data map only
 *     for shared data, reads `libraries` and `patterns`; an ordinary page skips the introduction and
 *     the genre and book parts; the finest is unchanged). Measured before and after with the
 *     cold-agent tasks build-proto-timer and build-family-list.
 *   v1.44.0 — 2026-11-08 — ADDITIVE (Jouni approved the instruction audit's fixes): the genre fork
 *     and the register are scoped to the level `fine` where the text said "every app", matching the
 *     publish gate (app-artifact-lint.ts, 2026-09-19); "Finishing" names the four things every app
 *     owes after a publish (step 9 of the Atelier skill) and asks published, checked and accepted
 *     to be reported apart.
 *   v1.44.1 — 2026-11-08 — ADDITIVE: "Finishing" names its three sizes as the one size matrix and
 *     the two that are put beside the genre on `fine`, matching skill steps 7 and 8. The register
 *     section's scope moves into its first sentence, shorter: the part `genre` had reached 24 040
 *     characters on a node at http://localhost:<port>, past the 24 000 a part may carry
 *     (e2e-mcp-orientation 17c).
 *   v1.43.0 — 2026-11-07 — ADDITIVE: the interview's introduction question after the data map, and the section "An introduction, when the owner asked for one" after "Data, in short" (build-introduction-step.ts); the spec token moves with the body.
 *   v1.42.0 — 2026-10-30 — ADDITIVE: THE STYLE KIT COMES BEFORE THE GENRE, first in "The Design Book first" (KIT_PROMPT_PARAGRAPH in design-book/kit.ts).
 *   v1.41.0 — 2026-10-30 — The structure page's first write carries two or three layouts the AI drew
 *     (proposals.layout), and the steps stay off the chat (cold runs drew the whole step table there).
 *   v1.40.0 — 2026-10-30 — ADDITIVE: ORNAMENT SETS beside the single figures; the paragraph moved to ornamentsPromptPart() in data/atelier-ornaments.ts.
 *   v1.39.0 — 2026-10-29 — ADDITIVE: ORNAMENTS in the genre part, the kit's ornament figures named from data/atelier-ornaments.ts.
 *   v1.38.0 — 2026-10-29 — ADDITIVE: the interview starts the structure page before its first question
 *     and points the look question there. The section itself is served in part `libraries`, which an
 *     agent reads after the interview, so on orgnode.example the first real build never opened the
 *     page and sent Design Book links instead (Jouni's test, 2026-10-29).
 *   v1.37.0 — 2026-10-29 — ADDITIVE: the structure page section after the data map step (build-structure-step.ts): start the app's plan, give the person the page, read their layout and look choices. Interview mode only; the body and its spec token are unchanged.
 *   v1.36.0 — 2026-10-17 — ADDITIVE: the data map step after the interview's five questions (unchanged) and its team branch at the end of "Data, in short" (build-data-map-step.ts, plan V7); the spec token moves with the body. To stay under 800 lines, "What the review always catches" moved verbatim to build-atelier-review.ts.
 *   v1.35.0 — 2026-10-17 — The mosaic section says block ids are a contract like source names: a renamed block needs ui_set in the same change.
 *   v1.34.0 — 2026-10-11 — EVENTS FIRST, A TIMER LAST follows LIVE BY DECLARATION in the mosaic section (build-events-first.ts): the `live` map's `domains` field, agent work as events, the domains an app may hear, and the three places a timer belongs.
 *   v1.33.0 — 2026-10-01 — The interview opens, on any model but Claude Opus or Fable, with one sentence telling the person those build the better app (cold-agent build-app 2026-10-01: Sonnet 5.5 1/3, Opus 5.5 3/3). Outside the token body, so the spec token does not move.
 *   v1.32.0 — 2026-09-28 — The motion parts follow the motion section, each with its call (build-atelier-motion-parts.ts); they sit in the `look` part because `start` is at its size limit.
 *   v1.31.0 — 2026-09-28 — The workbench pieces join the component catalogue (ATELIER_WORKBENCH_COMPONENTS).
 *   v1.30.0 — 2026-09-28 — Twelve layout rules for a settings page and a queue page follow "COMPOSE" (build-atelier-layout-rules.ts).
 *   v1.29.0 — 2026-09-20 —The mosaic section ends with the working screen of a genre fork being a
 *     mosaic inside the genre (build-atelier-people.ts), which is what lets a Design Book part land.
 *   v1.28.0 — 2026-09-19 — "The Design Book first" says where the list of what the Book holds is:
 *     at the end of part `libraries`, joined when the part is served (build-atelier-book.ts).
 *   v1.27.0 — 2026-09-19 — Two sections about the PERSON (build-atelier-people.ts): after the
 *     interview the owner is shown two or three genres, the languages and the first screen, and
 *     answers before any code; and after the genre section, how a fork signs people in and speaks
 *     two languages, which the specification never said although a genre carries neither. `en fi`
 *     is the default, and one language is the owner's decision.
 *   v1.26.0 — 2026-09-05 — A LIVING DOCUMENT joins the recipe, between the four doors and the
 *     patterns (the living document, stage 3a): a sheet whose numbers stand on each other is ONE
 *     record on aimeat-living, mounted with one line, and the sixth pattern is such a sheet in
 *     full. Rendered by renderLiving(base) from build-atelier-recipe.ts.
 *   v1.25.0 — 2026-09-05 — THE RECIPE (wish-atelier-always-excellent, part 4): a component that is
 *     nearly right is customised through the kit's four doors (named parts, slots, variants,
 *     per-component tokens) with the fork priced and the dialog family kept whole, and five
 *     copy-paste patterns that run as written — a list that arrives, a panel that changes, a
 *     screen that switches, a form that lands, a nearly-right row. The variant table is the one
 *     describe-data.js actually carries, so the prompt cannot promise a shape the kit refuses.
 *   v1.24.0 — 2026-09-05 — MOTION IS ALREADY ON, said first in the motion section: what arrives,
 *     what a change looks like row by row, which components are matched up by id, where a view
 *     crossing happens, and the two switches — the app's and the block's — with the viewer over
 *     both. The attention gesture keeps its paragraph beneath it
 *     (wish-atelier-always-excellent, part 2).
 *   v1.23.0 — 2026-09-05 — THE EFFECTS, taught after the ambient (wish-atelier-post-process-
 *     effects): the nine rendered from the effects registry (feel, evokes, where each lands, how
 *     it may move, its knobs with bounds), the three motions and where each may run, the hosts
 *     and the hero's picture, the matrix numbers an author can rely on, backdrop, and the Book's
 *     EFFECTS shelf; the Book section says eight kinds. The ambient shelf renders nine presets.
 *   v1.22.0 — 2026-09-05 — THE REGISTER IS REQUIRED: the first move of a build is the genre fork,
 *     the shell paragraph says the shell is a frame that the publish refuses as served, and the
 *     genre section names the `aimeat-register` meta every genre carries and `custom:<name>` for
 *     a page that commits to its own look.
 *   v1.21.0 — 2026-09-05 — THE AMBIENT: the one layer allowed to move at idle, taught after the
 *     look (wish-atelier-ambient-visuals) — the six presets rendered from the ambient registry
 *     (feel, evokes, fits, the whisper rule), app({ ambient }) and the stored arrangement's
 *     field, the physics exception with its stops, and the Book's AMBIENT shelf; the genre
 *     section's zero-idle sentence names the exception; the Book section says seven kinds.
 *   v1.20.0 — 2026-09-02 — A game starts from shell-phaser-game; the prompt says so under the
 *     shell line.
 *   v1.19.0 — 2026-09-02 — The motion paragraph names the spring hand: a look carries its own
 *     stiffness, damping and mass in --ak-spring-*, and the primitives read them off the
 *     element, so an author tunes the look rather than every call.
 *   v1.18.0 — 2026-09-02 — The kit's motion primitives (spring, stagger, inView, scrollLink,
 *     drag) named beside the recipes, and the three vendored animation packs (motion, anime,
 *     lenis) pointed at with the read-the-doc-first rule, because each changed its API after
 *     the version a model knows (wish-atelier-motion-libraries-and-parts).
 *   v1.17.0 — 2026-09-01 — The materials and the motion recipes named beside the scenic props,
 *     with the physics they keep (kit v0.41.0).
 *   v1.16.0 — 2026-08-29 — "A map" means the REAL map: the `map` block (Leaflet + OSM) taught
 *     as the answer to the word, the atlas demoted to its narrow choropleth truth.
 *   v1.18.0 — 2026-08-30 — Radar, steps and rating taught.
 *   v1.17.0 — 2026-08-30 — The approved expansion taught: chart kinds funnel/treemap/flow,
 *     the work-planning family (kanban/plan/schedule), scene3d kind "globe".
 *   v1.16.0 — 2026-08-30 — The grown chart family taught (stacked, horizontal, scatter, note
 *     bubble, tooltips, donut delta) and scene3d kind "model" (a .glb by URL as a product shot).
 *   v1.15.0 — 2026-08-29 — THE DEMO TRAP named in the genre section: a block stack wearing a
 *     look is never a statement — subject first, genre fork, components serving the page
 *     (learned the hard way twice in one day).
 *   v1.14.0 — 2026-08-29 — The machine room taught: the ops family (health / queue / gauge /
 *     console), the chart family (kind + area + trend sparklines), the offline atlas, and
 *     LIVE BY DECLARATION (the mosaic's `live` map over aimeat-live).
 *   v1.13.0 — 2026-08-29 — scene3d taught beside the mural: the one-per-layout showpiece
 *     (orb / sky / bars-as-terrain) on the three-world bundle, a statement rather than a
 *     default.
 *   v1.12.0 — 2026-08-29 — THE PATTERN SHELF: every patterns.css recipe rendered from the
 *     registry (atelier-patterns.ts) with what it looks like, what it evokes and which volume
 *     it belongs in — a pattern is chosen by intent, never by trying them all.
 *   v1.11.0 — 2026-08-29 — THE GENRE MENU: thirteen complete committed registers rendered from
 *     the template registry — "fork a genre, swap the words, keep the physics" becomes the
 *     first move whenever the owner wants the app to look like something.
 *   v1.10.0 — 2026-08-29 — The next-level vocabulary: the choreography field (scroll as the
 *     camera), the chart mural, and the note that the loud looks throw their masthead in one
 *     letter at a time on their own — nothing for the builder to call.
 *   v1.9.0 — 2026-08-29 — A MOTION section: entrances and the hover greeting stay the
 *     components' work, and the one call a builder makes is the attention gesture (pulse /
 *     shake / flash / rise), with its rules — one element, never decoration, never instead of
 *     words.
 *   v1.8.0 — 2026-08-28 — The signature section teaches the COLOUR PAIR (--ak-accent as
 *     "#light/#dark", matrix-proven per mode) and the Design Book section names the five part
 *     kinds and the replace-vs-merge adopt rule.
 *   v1.7.0 — 2026-08-28 — "Two details" grows into "What the review always catches": the second
 *     AEB round's app-level root causes as rules (say a number once, content before the form,
 *     listDetail always, one top bar, filters apply on change, the tagline, no storage internals
 *     on screen) — stated once here instead of re-found per app.
 *   v1.6.0 — 2026-08-28 — "AI inside the app": the aide block over declared sources and
 *     actions, explain() from declarations, and the viewer's overlay (TARGET-074 phase 6).
 *   v1.5.0 — 2026-08-28 — The signature section: bounded token overrides, the design pass
 *     (compose three, dry-run, the owner picks) and reference-derived shape reading — colour
 *     explicitly excluded until the contrast bench can prove it (TARGET-074 phase 4).
 *   v1.4.0 — 2026-08-28 — "Two details the review always catches": edit mode says so, and counters
 *     share their source with the lists beside them. Both are the first AEB review's app-level
 *     findings, stated once here instead of waiting to be re-found per app.
 *   v1.3.0 — 2026-08-27 — Composition: per-block `span` and the `rail` nav mode reach the
 *     generated guide — compose a page, never pile cards.
 *   v1.2.0 — 2026-08-27 — The first move is a layout preset: the catalogue's `layouts` are the
 *     starting shapes, filled rather than composed (TARGET-074, leiskat v1).
 *   v1.1.0 — 2026-08-27 — The mosaic section: apps render through AIMEAT.atelier.mosaic() and
 *     declare sources; the arrangement is the stored layout record (TARGET-074 phase 2). The
 *     spec token moves with the body, as designed.
 *   v1.0.0 — 2026-08-27 — Initial (TARGET-074 phase 2 pulled forward: the track's own spec).
 */
import { createHash } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import { LOOKS as LOOK_REGISTRY } from '../../data/atelier-looks.js';
import { getAppTemplateIndex } from '../../data/app-templates.js';
import { PATTERNS } from '../../data/atelier-patterns.js';
import { AMBIENTS } from '../../data/atelier-ambients.js';
import { EFFECTS, EFFECT_HOSTS, POST_IDS } from '../../data/atelier-effects.js';
import { renderCustomisation, renderLiving, renderPatterns } from './internal/atelier-recipe.js';
import { ATELIER_FORK_PEOPLE_SECTION, ATELIER_MOSAIC_IN_GENRE, ATELIER_PROPOSAL_SECTION } from './internal/atelier-people.js';
import { ATELIER_CULTIVAR_SECTION } from '../design-book/atelier-cultivar.js';
import { atelierEventsFirst } from './internal/events-first.js';
import { buildAtelierLibrarySection, buildNeedTable } from '../../data/library-packs.js';
import { atelierLayoutRules, ATELIER_WORKBENCH_COMPONENTS } from './internal/atelier-layout-rules.js';
import { atelierMotionParts } from './internal/atelier-motion-parts.js';
import { ATELIER_DATA_MAP_STEER, buildDataMapStep } from './internal/data-map-step.js';
import { INTRODUCTION_QUESTION, ATELIER_INTRODUCTION_SECTION } from '../app-build/build-introduction-step.js';
import { ATELIER_STRUCTURE_STEP } from './internal/structure-step.js';
import { ATELIER_REVIEW_SECTION } from './internal/atelier-review.js';
import { ornamentsPromptPart } from '../../data/atelier-ornaments.js';
import { KIT_PROMPT_PARAGRAPH } from '../design-book/kit.js';
import { MODEL_QUALITY_ADVICE } from '../ai/model-recommendation.js';
import { atelierPasteDelivery } from './atelier-platform.js';
import { ATELIER_AI_PATH_SECTION } from './internal/atelier-ai-path.js';
import { ATELIER_SCREENS_SECTION } from './internal/atelier-screens.js';
import { ATELIER_MOMENTS_SECTION } from './internal/atelier-moments.js';
import { ATELIER_SCREENSHOT_SIZES, ATELIER_SIZE_MATRIX } from '../app-record/publish-finish.js';
import type { PitfallCover } from '../../data/appdev-pitfall-types.js';

/** Slot the publish gate's token is substituted into (mirrors build-app-prompt.ts). */
const SPEC_TOKEN_SLOT = '{{aimeat_spec_token}}';

/**
 * The component catalogue the prompt renders from. One entry per component: what it is in one
 * sentence, and a copyable call that is already art-directed — copying the example IS the paved
 * path. This array is the seam the app-ui declaration registry replaces later.
 */
export const ATELIER_COMPONENTS: ReadonlyArray<{ id: string; summary: string; example: string }> = [
  {
    id: 'app',
    summary: 'The shell that handles the whole boilerplate: login pill + boot, language re-render, designed loading/empty/error/sign-in states, the only scrolling region, the bottom chrome reserve, and the ambient layer behind the frame (the look decides; `ambient` names a preset, `{ preset, alpha, speed }`, or `false`). Fill handle.main; switch states with handle.status(). SIGN-IN IS ON BY DEFAULT: a signed-out visitor sees only the sign-in card, "Sign in to continue" with its own Sign in button; `signInWhy` gives the one sentence on why the app needs an account. An app used without signing in passes `requireLogin: false`, and onReady runs at once with a null session.',
    example: "var a = AIMEAT.atelier.app({ title: 'Errands', look: 'vivid', onReady: function (s) { render(a, s); } });   // add requireLogin: false for an app anyone uses signed out",
  },
  {
    id: 'hero',
    summary: 'The ONE focal band a screen gets (two heroes is shouting, zero is flat). With no image it paints a designed gradient mesh; with an image the text sits on a mode-following scrim. data: URIs are refused — upload to storage and pass the URL.',
    example: "AIMEAT.atelier.hero({ target: a.main, title: 'Errands', sub: '3 open', actions: [{ id: 'add', label: 'Add', kind: 'primary', onClick: addOne }] });",
  },
  {
    id: 'statRow',
    summary: 'The KPI strip. On set(), a changed figure counts up — the state-change motion arrives with the data.',
    example: "var kpis = AIMEAT.atelier.statRow({ target: a.main, tiles: [{ id: 'open', label: 'Open', value: 3 }] }); kpis.set({ tiles: [{ id: 'open', label: 'Open', value: 4 }] });",
  },
  {
    id: 'list',
    summary: 'Rows keyed by id: set() adds (slides in), removes and updates (flashes) instead of rebuilding. Rows are real buttons when onPick exists; an empty list renders the designed empty state.',
    example: "var l = AIMEAT.atelier.list({ target: a.main, items: [], onPick: open, empty: { title: 'No errands yet', action: { label: 'Add one', onClick: addOne } } }); l.set({ items: rows });",
  },
  {
    id: 'listDetail',
    summary: 'The list beside a detail pane, split by a container query: a narrow box shows one pane at a time with a back affordance. You render the detail; select() drives it.',
    example: "var ld = AIMEAT.atelier.listDetail({ target: a.main, items: rows, renderDetail: function (item, body) { body.textContent = item.title; } });",
  },
  {
    id: 'cardGrid',
    summary: 'The browsing grid. Every card has an art area with zero images: deterministic monogram washes keep a pictureless grid designed, never grey.',
    example: "AIMEAT.atelier.cardGrid({ target: a.main, items: products, onPick: openProduct });",
  },
  {
    id: 'mediaCard',
    summary: 'One card on its own — a feature, a highlight — with an optional action row.',
    example: "AIMEAT.atelier.mediaCard({ target: a.main, item: { id: 'p1', title: 'Featured' }, actions: [{ id: 'go', label: 'Open', kind: 'primary', onClick: go }] });",
  },
  {
    id: 'form',
    summary: 'Fields declared as data, accessibility wired for you (labels, hints, worded inline errors, focus to the first problem). Throw { field, message } from onSubmit and the form places your rule like its own. NEVER hand-roll inputs or ARIA.',
    example: "AIMEAT.atelier.form({ target: dlg, fields: [{ name: 'title', label: 'What', required: true }, { name: 'due', label: 'When', type: 'date' }], onSubmit: save });",
  },
  {
    id: 'table',
    summary: 'Real table semantics that scroll INSIDE THEIR OWN BOX (the page never widens), sortable headers with aria-sort, tabular numerals.',
    example: "AIMEAT.atelier.table({ target: a.main, columns: [{ key: 'name', label: 'Name', sortable: true }, { key: 'n', label: 'Count', align: 'right' }], rows: rows });",
  },
  {
    id: 'searchBar',
    summary: 'Debounced search that reports the query; what it means is your business.',
    example: "AIMEAT.atelier.searchBar({ target: a.main, onChange: function (q) { l.set({ items: filter(rows, q) }); } });",
  },
  {
    id: 'timeline',
    summary: 'Events on the vertical line every history and activity view shares.',
    example: "AIMEAT.atelier.timeline({ target: a.main, items: [{ id: 'e1', ts: Date.now(), title: 'Published', tone: 'ok' }] });",
  },
  {
    id: 'tabs',
    summary: 'A tab row that reports the pick; you swap the view.',
    example: "AIMEAT.atelier.tabs({ target: a.main, items: [{ id: 'open', label: 'Open' }, { id: 'done', label: 'Done' }], onChange: show });",
  },
  {
    id: 'figure',
    summary: 'The data IS the hero: one giant numeral with its label and context line, counting up on change — use it when a single number is what the person came to see.',
    example: "AIMEAT.atelier.figure({ target: a.main, value: 48, label: 'Combined storage', sub: 'Monday looks like the wettest day.', delta: '-19% vs last year' });",
  },
  {
    id: 'section',
    summary: 'The titled card AND the escape hatch: markup the catalogue cannot express goes inside a section body, so custom work keeps the surface, the measure and the entrance. This is the ONLY place raw HTML belongs.',
    example: "var s = AIMEAT.atelier.section({ target: a.main, title: 'Custom' }); s.body.appendChild(myOwnMarkup);",
  },
  {
    id: 'emptyState',
    summary: 'The designed empty/error/notice card — spot mark, title, hint, action. Never ship a bare string or a grey box.',
    example: "AIMEAT.atelier.emptyState({ target: host, title: 'Nothing matched', hint: 'Try another word.' });",
  },
  {
    id: 'skeleton',
    summary: 'Loading placeholder rows the real content replaces; the shimmer is finite.',
    example: 'var sk = AIMEAT.atelier.skeleton({ target: a.main, rows: 3 }); load().then(function (rows) { sk.destroy(); l.set({ items: rows }); });',
  },
  ...ATELIER_WORKBENCH_COMPONENTS,
];

/**
 * The look picker + each look's imagery style words — DERIVED from the look registry
 * (src/data/atelier-looks.ts), the same source the generated stylesheet and the mosaic
 * catalogue read. The prompt's look table and the CSS cannot drift apart.
 */
export const ATELIER_LOOKS: ReadonlyArray<{ id: string; feel: string; imagery: string }> =
  LOOK_REGISTRY.map((l) => ({ id: l.id, feel: l.feel, imagery: l.imagery }));

/** Palette colour words for imagery prompts, matching /lib/aimeat-theme.css. */
export const PALETTE_COLOR_WORDS: Readonly<Record<string, string>> = {
  aimeat: 'coral red accents on cool slate and off-white',
  paper: 'warm cream ground with bordeaux accents',
  circuit: 'steel blue-grey ground with cyan accents',
  contrast: 'pure black and white, no midtones',
  mist: 'low-saturation sage greens, soft neutral ground',
};

function renderCatalogue(): string {
  return ATELIER_COMPONENTS
    .map((c) => `- \`${c.id}\` — ${c.summary}\n  \`\`\`js\n  ${c.example}\n  \`\`\``)
    .join('\n');
}

function renderLooks(): string {
  return ATELIER_LOOKS.map((l) => `- \`${l.id}\` — ${l.feel}. Imagery style: ${l.imagery}.`).join('\n');
}

/**
 * The ambient shelf — DERIVED from the ambient registry (src/data/atelier-ambients.ts), the same
 * source the kit's renderers are pinned to and the mosaic catalogue reads, so the prompt and the
 * layer cannot drift apart.
 */
export const ATELIER_AMBIENTS: ReadonlyArray<{ id: string; feel: string; evokes: string; fits: string[]; defaultAlpha: number; proof: string }> =
  AMBIENTS.map((a) => ({ id: a.id, feel: a.feel, evokes: a.evokes, fits: a.fitsLooks, defaultAlpha: a.defaultAlpha, proof: a.proof }));

function renderAmbients(): string {
  return ATELIER_AMBIENTS.map((a) => `- \`${a.id}\` — ${a.feel} Evokes: ${a.evokes} Fits: ${a.fits.join(', ')}. Ships at alpha ${a.defaultAlpha}${
    a.proof === 'field' ? ' (the whisper; a look that owns its ground may run it louder)' : ' (points and lines, any look)'}.`).join('\n');
}

/**
 * The effects shelf — DERIVED from the effects registry (src/data/atelier-effects.ts), the same
 * source the kit's clamp is pinned to and the validator refuses from, so the prompt cannot
 * promise a knob the node would refuse.
 */
export const ATELIER_EFFECTS: ReadonlyArray<{
  id: string; feel: string; evokes: string; volume: readonly string[]; motion: readonly string[];
  post: boolean; backdrop: boolean; knobs: string; fits: readonly string[];
}> = EFFECTS.map((e) => ({
  id: e.id, feel: e.feel, evokes: e.evokes, volume: e.volume, motion: e.motion, post: e.post, backdrop: e.backdrop,
  knobs: e.params.map((p) => (p.kind === 'number' ? `${p.name} ${p.min}..${p.max} (${p.default})` : `${p.name}: ${p.tokens.join('|')} (${p.default})`)).join(', '),
  fits: e.fitsLooks,
}));

function renderEffects(): string {
  return ATELIER_EFFECTS.map((e) => {
    const where = e.volume.includes('ground') ? 'under words or on a picture' : e.volume.includes('prop') ? 'on a picture' : 'on a band';
    const how = e.motion.includes('living') && !e.motion.includes('still') && !e.motion.includes('moment')
      ? 'living, on the layer only'
      : e.motion.join(' or ') + (e.post ? ', or living on the layer' : '');
    return `- \`${e.id}\` — ${e.feel} Evokes: ${e.evokes} Goes ${where}; ${how}${e.backdrop ? '; may run on the backdrop' : ''}. Knobs: ${e.knobs}. Fits: ${e.fits.join(', ')}.`;
  }).join('\n');
}

export interface AtelierPromptOptions {
  lang?: string;
  mode?: 'new' | 'improve';
  idea?: string;
  /** `paste`: for an AI that cannot connect, with the preface and the publish-by-hand section (atelier-platform.ts). */
  delivery?: 'mcp' | 'paste';
}

/** Where a new app that keeps records goes. An AI that cannot connect cannot read the other text, so the pasted one leaves it out. */
const RECORDS_GO_TO_2 = '**A NEW app that keeps records (tasks, projects, bookings, customers, notes, a team\'s shared work) is not built from this document.** '
  + 'It is made with Atelier 2, one short text that starts from a working app: `aimeat_handbook_get { tier: "build-app-atelier-2" }`, over HTTP `GET /v1/prompts/build-app-atelier-2?format=txt`. '
  + 'Read that one and leave this. This document is for a game, a page that keeps nothing, and every app already made with it.\n\n';

/** The platform-instructions body (the part the spec token digests). */
function composeBody(config: AimeatConfig): string {
  const base = config.baseUrl.replace(/\/+$/, '');
  let body = '';

  body += '## The Atelier track\n\n';
  body += RECORDS_GO_TO_2;
  body += 'You are building on the ATELIER track, the one build guide on this node: THIS document and the '
    + '`node:aimeat-app-builder-atelier` skill. The Classic guide it replaced (daisyUI classes, '
    + 'hand-written boilerplate, its own shells) was retired on 2026-11-19; an app built on it is '
    + 'moved with the platform section `from-classic`. The app declares `<meta name="aimeat-track" content="atelier">`.\n\n';
  body += 'ON THE LEVEL `fine`, THE FIRST MOVE OF THE BUILD IS THE GENRE FORK. A `fine` app (and a '
    + 'page that states no level, which is held to `fine`) starts from a committed '
    + 'register, never from the bare shell: list the genres with `GET ' + base
    + '/v1/designbook?kind=genre`, fork the one that has the page\'s register with `GET ' + base
    + '/v1/app-templates/genre-<id>`, and swap the words, sources and images (the genre section '
    + 'below has the menu). COPY THE GENRE, NEVER RETYPE IT: with files, save that address with `?format=raw` and EDIT it; '
    + 'without, `aimeat_app_draft_seed { filename, template }`. '
    + 'Every Atelier app declares the register it committed to — '
    + '`<meta name="aimeat-register" content="genre-<id>">`, which every genre already has, '
    + 'or `custom:<name>` for a page that commits to a look of its own — and the publish REFUSES '
    + 'an Atelier app that names none. A `proto` or `plain` page is the one exception: it starts '
    + 'from the Atelier shell, forks no genre and declares no register, and the publish asks for '
    + 'none.\n\n';
  body += 'The shell is the frame the genres are built on — fetch it to learn the structure, '
    + 'never invent it:\n\n'
    + '```\n'
    + `GET ${base}/v1/app-templates/shell-atelier\n`
    + '```\n\n'
    + 'It has a REPLACE-ME register line on purpose, so published as it is served it is '
    + 'refused: the shell is a frame, not a page. '
    + 'A GAME starts from the game shell instead: the same frame with a Phaser canvas, a title '
    + 'menu, pause, settings and a leaderboard already wired through aimeat-phaser, and its '
    + 'register is the canvas (`custom:game`):\n\n'
    + '```\n'
    + `GET ${base}/v1/app-templates/shell-phaser-game\n`
    + '```\n\n'
    + '**In a game the play field is the page.** The game shell boots with the stage frame (`frame: \'stage\'`): the canvas fills the whole window under the bar and never scrolls. '
    + 'Everything a player needs while playing is drawn over the play field, inside the game: the HUD, the menus, the dialogue, the touch controls (aimeat-phaser has each). '
    + 'Put no heading row, caption row, row of HTML buttons or footer beside the canvas, and hold the game to no column: that is a web page with a game in it, and it does not feel like a game. '
    + 'The rule is about the picture, not about HTML: the game world covers the play field from edge to edge, and what a player needs sits over it, small. A side column, a heading band, the scene as a framed picture with margins round it and strips of buttons under it is the same web page drawn inside the canvas, and it is refused the same way. A scene picture covers the field (scale by the larger of the two ratios and crop), and panels such as an inventory, a map or a journal open over the scene and close back to it. The bar itself is drawn over the play field with no ground of its own: `P.safeTop(scene)` is how far it reaches, the library\'s HUD already stays clear of it, and you add it to anything you pin to the top edge. '
    + 'A game of another kind than the shell\'s platformer (a top-down adventure, a dungeon, a 3D scene) keeps the rule: replace the scenes, keep the frame. '
    + 'A Design Book game genre is a designed page of its own with its stage in it: fork one when the game is that kind of small arcade page.\n\n'
    + '**A game is drawn sharp, fills its view and has sound.** Under `scale: \'fit\'` and `\'resize\'` the game is drawn in the screen\'s own pixels, so text and art have clean edges in any window and on a high-density display; never pass `sharp: false`, which stretches the picture to the window and makes every edge soft or jagged. '
    + 'Your code keeps the design size (960 by 540) as its unit: lay out from `this.scale.width` and `this.scale.height`, and give a Text no resolution of its own. Art you draw in code goes through `P.textures` (it is drawn at the screen\'s density). `pixelArt: true` is only for art drawn pixel by pixel and shown at its own size or a set multiple of it; a painted or generated picture shown at whatever size the window gives is not pixel art, and with it its pixels come out uneven. Never `setScale` a Text to make it fit: set the font size. '
    + 'The level fills the view and scrolls: rows times the tile size is the view\'s height (the shell\'s twelve rows of 45), and a level smaller than the view is a picture in a corner of an empty screen. Behind it is a world (`parallaxBackdrop`, a preset and a time of day), not a flat ground colour. '
    + 'It has sound from its first version: a tune on the title and one per level (`P.chiptune`, no file) and a sound on every action a player takes (`bus.synth`). Recorded music or effects are only what the owner may publish: their own, CC0, or CC BY with the author and the source named in the app\'s About text.\n\n';
  body += 'The head is eight lines and stays that way: the boilerplate (theme restore, login boot, '
    + 'mobile guards, designed states, accessibility wiring, motion) is in the served kit, '
    + 'not in your file. Every byte you add is a byte you re-read on every edit.\n\n';

  // The need table (data/library-packs.ts): what a person asks for and the library that does it,
  // read before any design. The library list itself stays where it is, in part `libraries`.
  body += buildNeedTable(base);

  body += '## The components (`AIMEAT.atelier`)\n\n';
  body += 'Every component takes a spec and returns `{ el, set(patch), destroy() }`. Copying an '
    + 'example below yields a finished, beautiful, accessible piece — that is the standard way.\n\n';
  body += renderCatalogue() + '\n\n';

  // The recipe half — the four doors and the five patterns — lives in build-atelier-recipe.ts:
  // this file reached the 800-line ceiling when it landed, and a pure extraction keeps the words
  // together rather than shaving the version history that explains them.
  body += renderCustomisation();
  body += renderLiving(base);
  body += renderPatterns();

  body += '## The mosaic: the arrangement is stored outside your file\n\n';
  body += 'Render the screen through `AIMEAT.atelier.mosaic(...)` instead of appending components '
    + 'by hand. You declare WHAT the app has — one resolver per data source name, an `onPick`, a '
    + '`fallback` layout of blocks — and the ARRANGEMENT (order, look, navigation mode) is a '
    + 'stored record the owner\'s AI can change later with one `aimeat_app_manage` call (action `ui_set`), no '
    + 'republish. Source names are the binding contract: keep them stable across edits. Block ids are part of the same contract: the stored arrangement keeps the old ids after a publish, so a fill for a renamed block never runs. When a version renames or removes a block, replace the arrangement with `aimeat_app_manage` action `ui_set` in the same change, and read `layout: "kept-existing"` in the publish answer as that warning.\n\n'
    + '```js\n'
    + 'var m = AIMEAT.atelier.mosaic({\n'
    + '  app: a,\n'
    + "  sources: { 'errands.': loadErrandRows },   // name → rows (or a Promise of rows)\n"
    + "  live: { 'errands.': { keyPrefix: 'errands.' } },   // see below — optional\n"
    + '  onPick: function (blockId, item) { open(item); },\n'
    + "  fallback: { v: 1, blocks: [\n"
    + "    { id: 'top', component: 'hero', props: { title: 'Errands' } },\n"
    + "    { id: 'main', component: 'list', props: { source: 'errands.' } },\n"
    + '  ] },\n'
    + '});\n'
    + "m.refresh('errands.');   // after your data changed — the change paints with motion\n"
    + '```\n\n'
    + 'LIVE BY DECLARATION: load `' + base + '/v1/libs/aimeat-live.js` beside the kit and give '
    + 'the mosaic a `live` map — source name → { keyPrefix } naming the memory keys whose change '
    + 'means that source changed. When anything writes those keys (the owner\'s agent, another '
    + 'device, a schedule), the source re-resolves and the screen repaints with the components\' '
    + 'own motion — you never poll, never open a socket, never write a listener. The wiring '
    + 'refuses a memory subscription without a keyPrefix (that would re-fetch on every write '
    + 'anyone makes) and never fires more often than every few seconds. Without the live '
    + 'library on the page the declaration is inert, so it is always safe to write.\n\n'
    + atelierEventsFirst()
    + 'The layout\'s `nav` field projects the same blocks as stacked sections, a tab row, a bottom '
    + 'bar, a swipeable deck, a step-by-step flow, a pan-zoom canvas, a desktop-grade left rail '
    + '(`rail`) or a full-screen menu in display type (`overlay`) — all of them work on every '
    + 'screen size, so never build navigation by hand. On the stacked grid, blocks below the fold '
    + 'reveal as the person scrolls; that too is the kit\'s, never yours to code.\n\n'
    + 'Two more one-field decisions, both data and both optional. `choreography: "cinema"` makes '
    + 'scroll the camera: the opening band recedes as the person leaves it and each section rises '
    + 'to meet them — right for a front, a story or a report, wrong for a tool someone uses all day, '
    + 'and free at idle because it is pure CSS scroll timelines. And a chart block may have '
    + '`presentation: "mural"`: the chart is no longer in a tile and becomes the section\'s '
    + 'full-bleed ground — the data as the decor, one mural per screen.\n\n'
    + 'AN ADMIN OR MONITORING SCREEN IS AN ARRANGEMENT, NOT APP CODE. Four blocks make any such '
    + 'screen: `health` (one row per watched thing — lamp, name, latest reading), '
    + '`queue` (work items with states, counted in a strip), `gauge` (ONE value on a dial, '
    + 'bands turning the tone) and `console` (the log view — monospace, capped, follows the '
    + 'tail only while the reader is at the tail). Their tones use the theme\'s ok/warn/err '
    + 'colours, so a status screen reads at a glance in every look and mode.\n\n'
    + 'CHARTS ARE A FAMILY on one block: `chart` with `kind: "axes"` (bars, lines and filled '
    + 'areas — a series may be kind "area"; `stacked: true` piles the bars into one column per '
    + 'label, `horizontal: true` turns ranked things sideways, and a `note` puts a one-line '
    + 'story bubble on the point that matters — every axes chart answers touch with a tooltip '
    + 'on its own), `"donut"` (parts of a whole — the total in the middle, and a `delta` puts '
    + 'its change there too), `"calendar"` (a stretch of days as a heat grid, months named) or '
    + '`"scatter"` (points on two measures with an honest trend line), `"funnel"` (stages '
    + 'losing people — the survival rate written at each step), `"treemap"` (shares as area '
    + 'when the donut\'s slices would not fit), `"flow"` (where the quantity went — ribbons '
    + 'as wide as their sums) or `"radar"` (profiles on spokes — one polygon per series, for '
    + '"strong where, weak where"). A statRow tile with '
    + '`trend: [numbers]` draws its short history as a filled sparkline under the figure.\n\n'
    + 'WORK AGAINST PEOPLE AND TIME is its own family: `kanban` (work as columns by state — '
    + 'queue shows the same work as a list, this is the board, and with onMove wired the '
    + 'cards actually move), `plan` (stretches on a shared time axis with today drawn as a '
    + 'line — timeline tells what happened, this tells what is running) and `schedule` (a '
    + 'week as a grid, bookings as blocks — chart kind "calendar" is the year at a distance, '
    + 'this is next week). And two small display blocks: `steps` (where a process stands — '
    + 'done behind, current lit, the rest ahead) and `rating` (a score as stars, display '
    + 'only — collecting one is a form\'s job).\n\n'
    + 'WHEN THE OWNER SAYS "A MAP", THEY MEAN THE REAL ONE: the `map` block is Leaflet over '
    + 'OpenStreetMap street tiles — pins with popups at real addresses, the view framing the '
    + 'markers on its own, the licence\'s attribution built in, dark mode re-toning the tiles. '
    + 'The `atlas` block is the different, narrower thing: an offline choropleth of countries '
    + 'for data-by-country, no streets on it. Choosing atlas when the owner asked for a '
    + 'map is a wrong answer with a confident face.\n\n'
    + 'And when a screen has earned a SHOWPIECE, the `scene3d` block gives it real depth: '
    + '`kind: "orb"` (a signature object turning under the pointer), `"sky"` (a procedural '
    + 'atmosphere band), `"bars"` (the bound rows stand up as a field of columns — the 3D '
    + 'chart), `"model"` (a .glb/.gltf by URL, fitted, grounded and studio-lit like a '
    + 'product shot) or `"globe"` (the earth — places as dots, data travelling between them '
    + 'as lifted arcs). One per layout, loaded lazily, colours from the look\'s tokens, and the render '
    + 'loop stops at rest so an idle scene costs nothing. It is a statement, not a default: '
    + 'most screens want a chart, not a scene.\n\n'
    + 'COMPOSE, do not pile: a block may have `span` — `full` (default), `main` + `side` for the '
    + 'asymmetric editorial split, or `half` — and the screen becomes a laid-out page instead of a '
    + 'column of cards. Narrow screens fold every span to one column on their own.\n\n'
    + atelierLayoutRules()
    + 'THE FIRST MOVE IS A PRESET, not a blank page: `GET ' + base + '/v1/apps/ui/catalogue` '
    + 'includes `layouts` — finished, fillable shapes (cover, dashboard, browse, work-queue, '
    + 'story-deck, guided-flow). Pick the one nearest the app, replace every <angle-bracketed> '
    + 'value with the app\'s own words and source names, and use it as the fallback — and as the '
    + 'first stored layout when the owner wants one.\n\n';

  body += ATELIER_SCREENS_SECTION;
  // The frame, the moments and the owner's templates: optional for the builder, in the same part.
  body += ATELIER_MOMENTS_SECTION;

  // THE GENRES — rendered from the template registry, never hand-listed (the surface-layout
  // lesson: a hand-written menu drifts and the builder reads the refusal as a broken AI).
  const genres = getAppTemplateIndex().filter((t) => t.kind === 'genre');
  body += '## Start from a GENRE — a complete committed register, and the register is required\n\n';
  body += 'On `fine`, every Atelier app names the register it committed to, and the publish refuses one that '
    + 'does not: `<meta name="aimeat-register" content="genre-<id>">` is in every genre\'s head '
    + 'already, so a fork has it; a page that commits to a look of its own declares '
    + '`<meta name="aimeat-register" content="custom:<name>">`, where the name says what the '
    + 'register is (custom:game, custom:ledger) and is never "default". The bare shell has a '
    + 'REPLACE-ME line in that place, and the gate refuses it as served: the shell is a frame, '
    + 'not a page.\n\n';
  body += 'Whatever the app is — a poster, a console, a departure board, a ledger — do not '
    + 'assemble blocks: FORK A GENRE. Each genre is a finished free-composition '
    + 'page in a committed register; fetch it with `GET ' + base + '/v1/app-templates/<id>`, swap '
    + 'the words, sources and images for the app at hand, and KEEP THE MOTION RULES (finite entrances, '
    + 'motion only under the pointer or the scroll, zero idle repaints — the look\'s ambient layer is '
    + 'the one declared exception — reduced-motion honesty). '
    + 'The kit\'s scenic props (`flapify`, `ransom`, `vu`, `typeout`, `dealIn`, the `.ak-stamp` / '
    + '`.ak-ticker` / `.ak-torn` / `.ak-polaroid` family), the MATERIALS (one class per surface: '
    + '`.ak-mat--glass`, `--aurora`, `--grain`, `--ink`, `--signal`, `--ring`, `--spot`) and the '
    + 'MOTION RECIPES (`.ak-move--magnet`, `--sheen`, `--deal` as classes; `spotlight`, `tilt`, '
    + '`sheen`, `odometer`, `thumb`, `deal` as calls — every one answers the pointer or a change and '
    + 'rests, none loops), the kit\'s own MOTION PRIMITIVES (`spring`, `stagger`, `inView`, '
    + '`scrollLink`, `drag` — Web Animations API, no dependency, finite, a no-op under reduced '
    + 'motion; use these before a library) and the pattern list below provide the shared '
    + 'stagecraft. When an app needs a full animation library, the node serves three as packs — '
    + 'Motion (`motion`), anime.js (`anime`) and Lenis (`lenis`) — read the pack\'s doc before '
    + 'writing a line, because every one of them changed its API after the version you know.\n\n';
  // The ornaments come from their registry, so a figure or a set added there is named here the same day.
  body += ornamentsPromptPart(base);
  // Each line ends with the two things an owner chooses by: whether the page keeps its own
  // colours or follows their theme, and an address where they can LOOK at it.
  const bookUrl = config.baseUrl.replace(/\/+$/, '');
  for (const g of genres) {
    body += '- `' + g.id + '` — **' + g.title + '**: ' + g.description
      + (g.light === 'follows' ? ' LIGHT: follows the person\'s light/dark and palette.' : ' LIGHT: fixed, keeps its own colours in both modes.')
      + ' See it: ' + bookUrl + '/v1/designbook/' + g.id + '/preview\n';
  }
  body += '\n';
  const following = genres.filter(g => g.light === 'follows').map(g => '`' + g.id + '`');
  body += 'FIXED OR FOLLOWING is the owner\'s choice, and both are right. A FIXED genre is a finished object with its own colours: it looks the same at noon and at night, and the sign-in bar\'s light/dark control is turned off on it. A FOLLOWING page is drawn in the theme\'s `--ak-*` tokens and changes with the person\'s light/dark and palette, which is what a tool people work in all day usually wants. '
    + (following.length ? 'Following today: ' + following.join(', ') + '; every other genre is fixed. ' : 'Every genre is fixed today. ')
    + 'A fixed genre becomes a following one by replacing its hardcoded colours with `--ak-*` tokens and changing `<meta name="aimeat-light">` to `follows`: keep the composition, the type and the motion rules, and check it in BOTH modes beside the original, because a palette that was tuned for one ground rarely survives the other untouched. Every picture of a genre is one address away (`See it`); give the owner those links, do not describe a look in words when they can look.\n\n';
  body += 'THE TRAP THIS SECTION EXISTS TO STOP: a mosaic block stack that uses a look is a tool '
    + 'screen, never a statement — assembling components and applying a world reads as "the '
    + 'same dashboard in new paint" no matter which world. When a page must IMPRESS, start '
    + 'from the SUBJECT (whose page is this, what does it say), fork the genre that has '
    + 'that register, and let the components serve the page — they mount in any element, so a '
    + 'free-composed page can still contain a live gauge or a map. If you cannot name what the '
    + 'page is about beyond "it shows the blocks", you are building a demo, and a demo never '
    + 'looks designed.\n\n';

  // What a genre does NOT carry: sign-in, the language switch, a second language
  // (build-atelier-people.ts says why this had to be written down).
  body += ATELIER_FORK_PEOPLE_SECTION;

  // The library list. The Classic specification has always carried one; this text named four
  // libraries in passing, and its skill forbids reading the Classic one.
  body += buildAtelierLibrarySection(config.baseUrl.replace(/\/+$/, ''));

  // THE PATTERN SHELF — rendered from the registry (atelier-patterns.ts), same data the
  // catalogue serves, so the choosing guidance can never drift from what patterns.css ships.
  body += '## The pattern list\n\n';
  body += 'Backgrounds with a personality, built entirely from the `--ak-*` tokens (technique '
    + 'after Temani Afif\'s CSS-Pattern, MIT) — so they follow every look, palette and mode, and '
    + 'the contrast matrix has proven text readable on them. Class is `.ak-pat-<id>` plus ONE '
    + 'volume: `.ak-pat--ground` (a whisper the whole page stands on), `.ak-pat--prop` (one '
    + 'object\'s texture), `.ak-pat--zone` (full ink — ONE banner or divider per screen, words '
    + 'only inside solid chips; `--zone-2`/`--zone-3` take the spectrum colours, `--zone-ink` '
    + 'goes monochrome). Tile size is `--ak-pat-size` on the element. Choose by what it says:\n\n';
  for (const p of PATTERNS) {
    const uses = [
      p.use.ground ? 'as a ground: ' + p.use.ground : '',
      p.use.prop ? 'as a prop: ' + p.use.prop : '',
      p.use.zone ? 'as a zone: ' + p.use.zone : '',
    ].filter(Boolean).join(' ');
    body += '- `' + p.id + '` — ' + p.looksLike + ' Evokes: ' + p.evokes + ' ' + uses + '\n';
  }
  body += '\n';

  body += '## The look\n\n';
  body += 'One field chooses the whole art direction: `app({ look: … })`. Vivid is the default '
    + 'and flat is a choice, never an accident. Ask the owner how it should feel and map the '
    + 'answer:\n\n';
  body += renderLooks() + '\n\n';
  body += 'THE MARKER: put `<mark>` round words an AI proposed and nobody has accepted yet, and take it away when a person accepts them. Every look shows it, proven readable; on `korostus` it is the whole idea of the page, so keep that look\'s one colour for this one meaning.\n\n';
  body += 'NEVER write a colour, an animation, a theme control or a language switch: colours are '
    + 'the `--ak-*` tokens (every preset × palette × mode combination is verified arithmetically '
    + 'on this node), motion comes from the components, and the login pill owns the theme, '
    + 'palette and language controls.\n\n';

  body += '## The ambient: the one layer allowed to move at idle\n\n';
  body += 'Everything the components render repaints zero times at idle; the AMBIENT is the one '
    + 'declared exception — a single layer behind the app that moves on its own, the way the '
    + 'PlayStation 3\'s wave moved behind a menu that did nothing. THE LOOK DECIDES: each look '
    + 'names its ambient or none (lounge runs the wave, dawn the aurora, stage the dust, '
    + 'neon-dense and terminal the floor grid, broadcast the static; every other look runs none), '
    + 'and the kit mounts it for you. Override only when the owner asked for weather: '
    + '`app({ ambient: \'dust\' })` or `app({ ambient: { preset, alpha, speed } })`; '
    + '`app({ ambient: false })`, or `ambient: { preset: "none" }` on a stored arrangement, '
    + 'switches the look\'s own off. The layer earns its exception by keeping the motion rules: it '
    + 'pauses on a hidden tab and off-screen, stands still under the bar\'s Less-motion switch '
    + 'and under the operating system\'s reduced motion, and the viewer\'s weather switch (Off, '
    + 'Calm, Full) always wins. The layer is the kit\'s, chosen by preset — a background '
    + 'animation of your own would be a second exception nobody proved.\n\n';
  body += 'The six, described for choosing. A FIELD lays pigment under the words and is proven '
    + 'readable by the contrast matrix at its alpha: on a look that stands on the palette\'s own '
    + 'page it runs only at the whisper it ships at, while a look that owns its ground (lounge, '
    + 'dawn, stage, broadcast) takes it louder. Points and lines have no ground and fit any look.'
    + '\n\n';
  body += renderAmbients() + '\n\n';
  body += 'One per app, and a tool someone uses all day usually wants none. `ambientStage()` gives one '
    + 'section its own weather; `weather()` is the visible control; `attract()` dims the working '
    + 'surface and lets the layer rise after a while with no input. The Book has an AMBIENT '
    + 'list: `aimeat_designbook_search` with kind `ambient` finds proven combinations, adopting '
    + 'one merges it into the app\'s arrangement (the look stays), and a combination worth keeping '
    + 'is proposed back the same way.\n\n';

  body += '## Effects: still on the words, a moment on a cue, animated only behind them\n\n';
  body += 'A post-process EFFECT transforms what is already painted — the raster of a tube '
    + 'television, a lens vignette, a two-ink print, a colour grade, rippled glass, a tear, a worn '
    + 'tape, a drop on water, a kaleidoscope. It is a field on a block of the stored arrangement, '
    + '`effect: { id, params?, backdrop? }`, and the kit applies it for you; in your own code it is '
    + '`AIMEAT.atelier.fx(el, { id, params })`. THREE MOTIONS, AND THE RULE IS WHERE THEY MAY '
    + 'RUN: a STILL is drawn once by the compositor and may sit under words; a MOMENT plays once '
    + 'on a cue you give (`AIMEAT.atelier.fxPlay(el, id)` — a glitch when a save fails, a ripple '
    + 'where a touch landed) and is gone on finished; LIVING motion belongs behind the words only, '
    + 'as `ambient.post: [id | { id, params }]` (up to two passes over the layer\'s own field: '
    + POST_IDS.join(', ') + ') or inside an `ambientStage`. A picture effect (duotone, distort) '
    + 'applies only to a picture or a band, never on a component that bears text — the hosts are '
    + EFFECT_HOSTS.join(', ') + ', and on a hero it applies to the picture, so a hero needs an '
    + 'image for one — because it would bend or recolour the words; the validator refuses it '
    + 'with the hosts named. A colour or overlay effect under words is proven by the contrast '
    + 'matrix on the look at the numbers you set: a quarter of ink passes every look, any hue at '
    + 'saturate 1.5 or under passes every look, louder passes the worlds that own their ground '
    + '(lounge, dawn, stage, broadcast), and a duotone under body text is refused on every look '
    + 'but one, which is why it is a picture effect. Every knob has bounds and a default; give '
    + 'only what differs. `backdrop: true` (recolour alone) grades what is BEHIND a block — the '
    + 'ambient seen through a card. Under Less motion a moment does not play and a still stays; '
    + 'the viewer\'s weather is the layer\'s.\n\n';
  body += 'The nine, described for choosing:\n\n';
  body += renderEffects() + '\n\n';
  body += 'A filter of your own would be a second implementation nobody proved: the kit\'s nine '
    + 'are declared once with their bounds, and the Book has an EFFECTS list — '
    + '`aimeat_designbook_search` with kind `effect` finds each one proven where it applies (a '
    + 'moment on the hero band, a picture effect on a figure, a living pass over the layer), '
    + 'and adopting one applies it to the block it names.\n\n';

  body += '## Motion, and the moment something needs attention\n\n';
  body += 'MOTION IS ALREADY ON, and you write none of it. Everything this kit builds arrives, '
    + 'changes and leaves in front of the reader: a block and a row enter with a fade and a short '
    + 'rise, staggered and capped so a long list is finished inside half a second; on a `set()` '
    + 'the list, table, timeline, card grid and queue are matched up by row id, so a row that is '
    + 'NEW rises in, a row that LEFT fades out where it stood, a row that MOVED — a sort, a '
    + 'reorder — glides there from where it was standing, and every row that merely changed '
    + 'repaints in place instead of re-entering; a figure whose number changed counts to it; a '
    + 'tab, a bottom-bar pick, a flow step and a picked row opening its detail cross into the '
    + 'next view; a dialog, a sheet, a drawer and a toast enter AND leave; the skeleton gives way '
    + 'to the content rather than being swapped for it. The pace, the curve, the distance and the '
    + 'beat are the LOOK\'s (`--ak-motion`, `--ak-ease`, `--ak-enter-distance`, '
    + '`--ak-enter-stagger`), so a still register stays still and a springy one bounces from the '
    + 'same code you wrote — never go around the look to make a screen move more. Two switches '
    + 'exist and they are the whole surface: `app({ motion: false })` turns all of it off for an '
    + 'app, and `motion: false` in one block\'s props turns it off for that block. The viewer '
    + 'beats both: the bar\'s Less-motion switch and the operating system\'s reduced-motion '
    + 'setting collapse every move above to instant, and the screen that is left is the same '
    + 'screen.\n\n';
  body += 'The one motion call you DO make is the attention gesture, '
    + 'for the moment a thing on screen needs to be noticed: `AIMEAT.atelier.attention(el, '
    + '"pulse" | "shake" | "flash" | "rise")`. One finite gesture, no repeat, and reduced motion '
    + 'makes it a no-op (it returns false, so you can tell). USE IT FOR: a fresh row that '
    + 'arrived while the person was reading (pulse), a refused action (shake — the form '
    + 'component already shakes its own invalid fields, so this is for your own controls), the '
    + 'one control you want found after an explanation (flash), a saved or promoted item '
    + '(rise). NEVER use it as decoration, never on more than one element at a time, and never '
    + 'INSTEAD of words: a gesture is on top of the message, because a person who does not see '
    + 'motion must still be told. The pace and curve come from the look (`--ak-motion`, '
    + '`--ak-ease`), so the same call feels springy in one app and snappy in another. The SPRING '
    + 'is the look\'s too: each one has its own stiffness, damping and mass in '
    + '`--ak-spring-*`, and the kit\'s primitives (`spring`, `drag`, `stagger({ spring: true })`) '
    + 'read them off the element they move, so you tune the look and never the call.\n\n';
  body += atelierMotionParts();

  body += '## Imagery\n\n';
  body += 'Images are generated, uploaded and referenced — never inlined and never stock. The '
    + 'flow: compose the prompt as HOUSE STYLE + the look\'s imagery style (table above) + the '
    + 'palette\'s colour words (aimeat: ' + PALETTE_COLOR_WORDS.aimeat + '; the app follows the '
    + 'viewer\'s palette, so describe the DEFAULT one) + your subject → `aimeat_image_generate` '
    + '→ the returned storage URL goes in the spec. Slots and shapes: hero 7:3 with the focus in '
    + 'the middle, card 4:3, empty-state 1:1 with negative space.\n\n';
  body += 'THE COST RULE: generate at most ONE hero and ONE empty-state image without asking; '
    + 'everything beyond (per-card art, textures, regeneration) you ask the owner first, because '
    + 'generation spends their money. Before generating, check the cache: a memory record at '
    + '`atelier.img.<slot>.<look>.<subject-slug>` holding a previous URL means reuse it. A `data:` '
    + 'URI is refused by the components and by the publish gate. With zero images the app still '
    + 'looks finished — the fallbacks are designed — so imagery is polish, never a blocker.\n\n';

  body += 'Two agentness handles come with the kit too: `AIMEAT.atelier.delegate({ agent, task: { '
    + 'title, description } })` puts a "let AI handle it" button on any declared piece of work '
    + '(the agents library\'s spend guard asks the person first, and the outcome comes back to '
    + 'the same view), and `AIMEAT.atelier.agentActivity({ agent })` shows what the owner\'s '
    + 'agents have been doing as the kit\'s own timeline — ownership made visible. Both degrade '
    + 'with words when no agent is connected.\n\n';

  body += '## The signature: this app\'s own style\n\n';
  body += 'A stored layout may have a top-level `tokens` object: bounded overrides of colour, '
    + 'shape, typography, density and motion on top of the look (the catalogue\'s '
    + '`signature_tokens` lists every legal name). The one colour you set is `--ak-accent`, as a '
    + 'LIGHT/DARK PAIR "#hex/#hex" — the validator runs the full contrast matrix on each half '
    + 'against its own mode, so a pair that is accepted is proven readable everywhere, and a failing '
    + 'one refuses with the measured numbers and which direction to move. Every other colour '
    + '(text tint, gradient, spectrum, focus) derives from the accent on its own. This is how '
    + 'one app stops looking like every other app on the same look. THE DESIGN PASS, when the '
    + 'owner asks for a distinctive style: compose two or three candidate signatures as whole '
    + 'layouts (same blocks, different `tokens`), dry-run each with the validate endpoint, '
    + 'describe each in one sentence of plain words ("sharp corners, heavy masthead, deep green '
    + 'signature"), and store the one the owner picks. FROM A REFERENCE: when the owner shows a '
    + 'page or picture they like, read its shapes and its one leading colour — corner rounding, '
    + 'type weight, density, how much things move — and translate THOSE into the token '
    + 'vocabulary; a reference colour becomes a pair the matrix accepts, never a copied hex on '
    + 'trust.\n\n';

  body += '## The Design Book first\n\n';
  body += KIT_PROMPT_PARAGRAPH;
  body += 'Before composing a screen from nothing, search the Design Book '
    + '(`aimeat_designbook_search`, or GET /v1/designbook): it holds PROVEN parts — every one '
    + 'passed its own bench before it was added, and adopting one (`aimeat_designbook_adopt`) is one '
    + 'call. Eight kinds: a `layout` (a complete arrangement) or `fill` (a starting shape with '
    + '<placeholder> slots) REPLACES the app\'s arrangement; a `look` (a signature token sheet, '
    + 'colour pair included), `motion` (a motion recipe), `illustration` (art direction for '
    + 'the imagery), `ambient` (the layer behind the app, proven on its look) or `effect` (a '
    + 'post-process filter, proven where it applies) MERGES into the '
    + 'arrangement the app already has; a `genre` (a complete page in a committed register) is '
    + 'forked from its template, never adopted. A starting shape from the '
    + 'Book plus your words beats a fresh composition, and what you had to make is written '
    + 'down with its reason (the build notes, below); the Book hears of it when the '
    + 'owner is satisfied with the app, not when the build ends. WHAT THE BOOK HOLDS is listed at the end of this part when you read the '
    + 'specification in parts, every part on a line under its kind; `aimeat_designbook_search` '
    + 'called with nothing answers the same list. Read it before you compose: you cannot search '
    + 'for a part you do not know exists.\n\n';

  // Its own section, in part `book` beside "The Design Book first" (build-atelier-layers.ts).
  body += ATELIER_MOSAIC_IN_GENRE;

  // Cultivar: working parts copied between two marks, in part `book` after the Design Book (atelier-cultivar.ts).
  body += ATELIER_CULTIVAR_SECTION;

  body += '## AI inside the app\n\n';
  body += 'The `aide` block puts an AI panel on the screen whose tools are the app\'s OWN '
    + 'declarations: give the mosaic spec your `sources` and an `actions` list ({ id, summary, '
    + 'params?, run }) and the aide can read what the screen reads and PROPOSE what the '
    + 'buttons do — a person confirms every run, the platform AI notice and provenance labels '
    + 'are built in, and it runs on the owner\'s own key (it stays off when no key is '
    + 'set). A model answer may be a small mosaic panel rendered inline over the same sources — '
    + 'arrangement from the closed vocabulary, never markup. Two more affordances every mosaic '
    + 'has: `m.explain()` renders "what this screen holds" from the declarations (never '
    + 'hand-write a help text that will drift), and `m.setOverlay({ hidden, order, nav })` '
    + 'applies THIS VIEWER\'S own arrangement over the owner\'s page — store it in the viewer\'s '
    + 'own memory (`atelier.overlay.<filename>`), never in the owner\'s layout.\n\n';

  body += '## Data, in short\n\n';
  body += 'Login and data come from `aimeat-auth` and `aimeat-data` exactly as on the rest of the '
    + 'platform: the shell gives you the session in `onReady`; private data is '
    + '`AIMEAT.data.set/get` with a `<app-name>.`-prefixed key; one key holds one record a user '
    + 'opens as a unit, never one key per field; read back after writing. Declare the scopes the '
    + 'app uses in `<meta name="aimeat-scopes">`. EVERY FUNCTION OF THE TWO, with the login button\'s '
    + 'options and the fields of the session (`displayName`, `owner`), is the platform section '
    + '`lib-auth` and `lib-data` (`aimeat_handbook_get { tier: "build-app-atelier/lib-auth" }`; '
    + '`lib-i18n` and `lib-fmt` for words and formats): read those, never the libraries\' source. '
    + 'On the kit an app\'s words have ONE home, `AIMEAT.atelier.i18n` (`use({ en: {…}, fi: {…} }, { kit: false })`, `t(key)`, `onChange(repaint)`), never a word list of your own; '
    + '`AIMEAT.fmt` (dates, numbers, money) and `AIMEAT.id()` (a record\'s id) are on the page already, with nothing to install.\n\n';
  body += ATELIER_DATA_MAP_STEER + ATELIER_INTRODUCTION_SECTION;
  body += ATELIER_AI_PATH_SECTION;

  body += '## Finishing\n\n';
  body += `Before you call it done: open the app at ${ATELIER_SIZE_MATRIX} in BOTH `
    + 'themes; `document.body.scrollWidth === document.documentElement.clientWidth` at every '
    + 'width; every state (loading, empty, error, signed-out) reached through `a.status(...)`; '
    + 'no console errors. Publish with `aimeat_app_publish` and pass `spec_token: '
    + SPEC_TOKEN_SLOT + '` — the digest of this document — so the node can tell the app was '
    + 'built against the spec in force. Then read `next_steps` in the publish answer, whole: the '
    + 'app is not finished while one of the things it owes at its level is missing, and a '
    + 'successful publish does not mean they are there. They are the agent face '
    + '(`agent_face_present`), a skill bound to the app (`bound_skills_count` above zero), the '
    + 'data map (`data_map_present`, written with `aimeat_datamap_set`) and the design spec '
    + '(`design_spec_present`, written with `aimeat_app_manage { action: "spec_set" }`); step 9 '
    + 'of the skill `node:aimeat-app-builder-atelier` says what each holds, by level. These sizes '
    + 'are the one size matrix for every check, the skill\'s included; on the level `fine`, the '
    + `screenshots at ${ATELIER_SCREENSHOT_SIZES} are also put beside the genre the app forked (step 8 `
    + 'of the skill). Report published, '
    + 'checked and accepted as three separate things: a check you could not run is said, never '
    + 'counted as passed.\n\n';
  // ADDITIVE 2026-12-20 (the accessibility plan Jouni approved): the keyboard walk, in step with
  // VERIFY_SECTION step 7 and skill aimeat-frontend-verify.
  body += '**The keyboard.** Before you publish, walk the app with the keyboard alone: every control '
    + 'is reached by Tab in reading order with a visible focus; a dialog takes the focus when it '
    + 'opens, keeps Tab inside and gives the focus back when it closes; a control with no visible '
    + 'words has a name; the page has one `<h1>`. The kit\'s parts do this for you, so check what '
    + 'you wrote yourself (the platform section `verify`, step 7).\n\n';
  // ADDITIVE 2026-12-21 (wish-an-app-s-accessibility-statement-drafted-by-the-node-and-sho): the
  // keyboard walk's findings become the app's accessibility statement, which the node writes.
  body += '**The accessibility statement.** An app listed for everyone, or one that sells, has one. '
    + 'Write it from the keyboard walk: `aimeat_app_manage` action `legal`, kind `accessibility`, '
    + 'format `statement`, with `conformance` (full only when the walk found nothing), `checked` '
    + '(today), `limitations` (what did not work, one sentence each) and `language` (the owner\'s); '
    + 'the node writes the page and App Catalog shows it.\n\n';
  // An app's own agent stored a PNG with aimeat_storage_upload and expected it to become the
  // home-screen icon, which is read from the owner's storage (2026-11-14). Same text as build-app-prompt.ts.
  body += '**Installing the app, and its home-screen icon.** The node makes every published app '
    + 'installable: it serves the web-app manifest and offers "Install this app", so write no '
    + 'manifest or service worker of your own for that. An app that opens only for some people '
    + '(signed in, an access code, a payment) can be installed only by them. The home-screen icon '
    + 'is a PNG set with `aimeat_app_manage` action `icon_upload` (`icon` as base64, or '
    + '`storage_key` of a PNG you stored with `aimeat_storage_upload`); a file you upload never '
    + 'becomes the icon by its key alone. Action `marks` answers who can install the app and '
    + 'whether it has its own icon.\n\n';
  body += '**Two checks a screenshot does not make.** Read the console with the browser\'s own '
    + 'warnings as well as its errors, for several seconds while the app does its work: a WebGL, '
    + 'deprecation or policy warning is written by the browser (`Log.entryAdded` over the DevTools '
    + 'protocol, levels `error` and `warning`) and is no console call, so a check of console calls '
    + 'alone reports a clean console while the owner watches a warning count up. An app that '
    + 'computes every frame (a simulation, particles, a game, image work) is also run once with '
    + 'the browser\'s JavaScript compiler off, Chrome or Edge started with `--js-flags=--jitless`: a '
    + 'browser may run a site that way, and the arithmetic is then ten to twenty times slower. The '
    + 'app passes when it keeps the screen\'s frame rate at its full size, with no task over 50 ms '
    + 'while it works. Arithmetic that cannot pass in JavaScript goes to the graphics card (WebGL '
    + 'shaders run at the same speed either way), and work done once goes in slices of a few '
    + 'milliseconds. The app solves this itself and leaves the person\'s browser settings alone.\n\n';

  body += ATELIER_REVIEW_SECTION;

  body += '## Never\n\n';
  body += '- daisyUI/Tailwind classes outside a `section` body — the kit is the vocabulary.\n'
    + '- Hand-written ARIA, focus management or animation code — the components include them.\n'
    + '- A theme, palette or language control — the login pill owns all three.\n'
    + '- An invented script/style URL — everything the app loads is named in the shell.\n'
    + '- The retired Classic build spec or its shells — an app built on Classic is moved with section `from-classic`.\n'
    // ADDITIVE 2026-12-29, from a learned pitfall: a node's usage watch records a page that asks for a
    // password as a possible phishing page against its owner.
    + '- A password field of your own — sign-in is the node\'s (the login pill), and a key of another service is a secret the person stores with the node.\n';

  return body;
}

/**
 * The learned pitfalls the Atelier specification itself says (services/appdev/internal/pitfall-covers.ts):
 * the home-screen icon, the run without the JavaScript compiler, and the Never list.
 */
export const ATELIER_SPEC_COVERS: PitfallCover = {
  at: 'build-app-atelier',
  pitfalls: [
    'publish/app-icon-not-from-storage-upload',
    'performance/frame-work-with-no-budget-on-a-browser-without-jit',
    'auth/own-password-form-flagged-by-usage-watch',
  ],
};

/** Interview + language header around the body, for mode=new. */
function composeFull(config: AimeatConfig, body: string, opts: AtelierPromptOptions): string {
  const lang = (opts.lang || 'en').slice(0, 2);
  let full = '';
  if (lang !== 'en') {
    full += `Converse with the user in the language of tag "${lang}" (their choice); the app you `
      + 'build ships its own translations for its declared locales.\n\n';
  }
  if (opts.idea) full += `The app idea, in the owner's words: ${opts.idea}\n\n`;
  full += '## First, a short interview\n\n'
    + MODEL_QUALITY_ADVICE + '\n'
    + 'Ask, in one message, and wait for answers:\n'
    + '0. Do NOT ask the level: it is the finest unless the owner chose a lower one in their own words ("just quick", "plain is enough"); "Then propose" says how to say it.\n'
    + '1. What should the app do, in one or two sentences?\n'
    + '2. Who uses it — just you, or others too (shared data)?\n'
    + '3. How should it look and FEEL? (Map the answer to a look from the table below.)\n'
    + '4. Which languages should it speak?\n'
    + '5. Anything it must NOT do?\n\n'
    + 'THE LEVEL DECIDES THE REST. `proto`: ask 1, 2 and 4 only, draw no layouts, no introduction, the data map only for shared data, read parts `libraries` and `patterns` only. `plain`: no introduction unless asked, no `genre` or `book`. `fine` or no answer: all of it.\n\n'
    + 'BEFORE YOU SEND THESE QUESTIONS, start the app\'s structure page: call `aimeat_app_manage` action `structure_set` with a `filename`, `name`, `purpose` and, unless the level is `proto`, `proposals.layout`, two or three layouts you drew for this app. Give `page_url` from its answer in one sentence and point question 3 there: the person sees the steps and picks a layout and a look by seeing them, or says "you decide". Do not list the steps in the chat; the page shows them. After the answers, read action `structure`: a choice with `"state": "waiting"` is theirs. Section "The structure page" (part `libraries`) has the rest.\n'
    + 'AN ORDER THAT SAYS TO DECIDE: ask nothing, draw no layouts, write the plan once with `"state": "done"`.\n'
    + 'WHO THE APP IS FOR IS SETTLED FIRST, EVEN THEN: your first sentence says who opens the app (only the owner, a named group, or anyone) and whose each kind of data is (each person\'s own, one set the group shares, or public), as you read the order. '
    + 'When the order does not say who uses the app, ask that one question and wait: an app for one person and an app a group shares keep their data in different places, and changing it later means moving the data.\n\n';
  full += buildDataMapStep('atelier') + INTRODUCTION_QUESTION + ATELIER_STRUCTURE_STEP;
  // The interview ended with "Then build on the Atelier track:"; that line now closes the
  // proposal, because between the answers and the code the owner is shown what will be built.
  full += ATELIER_PROPOSAL_SECTION;
  full += body;
  return full;
}

const tokenCache = new Map<string, string>();

/** The digest of the Atelier spec body — the publish gate's proof-of-fetch for this track. */
export function buildAtelierSpecToken(config: AimeatConfig): string {
  const known = tokenCache.get(config.baseUrl);
  if (known) return known;
  const body = composeBody(config);
  const token = 'atelier-' + createHash('sha256').update(body, 'utf8').digest('hex').slice(0, 12);
  tokenCache.set(config.baseUrl, token);
  return token;
}

/** The Atelier build prompt, token substituted. */
export function buildAtelierPrompt(
  config: AimeatConfig, opts: AtelierPromptOptions = {},
): { full: string; body: string } {
  const token = buildAtelierSpecToken(config);
  const body = composeBody(config).replaceAll(SPEC_TOKEN_SLOT, token);
  const full = (opts.mode === 'improve' ? body : composeFull(config, composeBody(config), opts).replaceAll(SPEC_TOKEN_SLOT, token));
  if (opts.delivery !== 'paste') return { full, body };
  // The token digests the whole specification, so a pasted text proves the same one. The body answered with the text is the one in it.
  const pasted = (text: string) => text.replace(RECORDS_GO_TO_2, '');
  return { full: atelierPasteDelivery(pasted(full), config.baseUrl), body: pasted(body) };
}
