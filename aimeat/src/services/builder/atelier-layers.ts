/**
 * @file src/services/builder/atelier-layers.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The Atelier build specification in parts a chat can actually receive.
 *
 *   WHY THIS EXISTS. Until 2026-09-19 the Atelier specification had ONE door, GET
 *   /v1/prompts/build-app-atelier, and it is 68 kB of text inside a 207 kB answer. An AI connected
 *   over MCP with no HTTP tool of its own, which is what a chat client is, could not read it at
 *   all; the Classic specification it could, in four parts through aimeat_handbook_get. So the
 *   track this node wants every app built on was the one whose guide a chat could not open, and
 *   the easy road led to Classic. A model said exactly that to the developer on the day this was
 *   written: it started on Atelier, was pointed at a separate guide, and changed to the template
 *   it could begin from at once.
 *
 *   Same rule as build-app-layers.ts: the finished text is CUT at its `## ` headings and never
 *   rewritten, so the whole-document door and these parts can never say different things. There
 *   are no on-demand sections here. The Atelier text is one argument about how a page is made, and
 *   a builder who skips the genre or the patterns builds the stacked default-look page this track
 *   exists to prevent; so every part is listed, and the first says in which order and why.
 * @structure ATELIER_PARTS · ATELIER_HEADING_PART · atelierPiece() · atelierPieceIds()
 * @usage
 *   const piece = atelierPiece(buildAtelierPrompt(config, { mode: 'new' }).full, 'genre', config.baseUrl);
 * @version-history
 *   v1.11.0 — 2026-12-28 — Part `model` is the only part read before any code. Part `components` holds the
 *     catalogue (moved from `start`) and the data model in detail (moved from `patterns`); every other index
 *     line says when the part is read. Six parts said "REQUIRED before any code", 165 000 characters, and the
 *     builders lost the one thing they were to start from.
 *   v1.10.1 — 2026-11-28 — Re-exports HARD_PART_CHARS beside the recommended MAX_PART_CHARS.
 *   v1.10.0 — 2026-11-27 — "The frame, the moments and the owner's templates" (atelier-moments.ts)
 *     goes to part `screens` (wish-atelier-contextual-templates-pyynt-lohko-ask).
 *   v1.9.0 — 2026-11-20 — Part `screens` (atelier-screens.ts): the phone and the desktop, read
 *     before any code beside `libraries` and `patterns`.
 *   v1.9.0 — 2026-12-04 — "Cultivar: a part is copied between two marks" goes to part `book`.
 *   v1.8.1 — 2026-11-20 — "How the person's own AI uses the app" goes to part `libraries`.
 *   v1.8.0 — 2026-11-19 — The platform sections (atelier-platform.ts): part `start` names the index
 *     `platform` in one line, and atelierPiece answers `platform` and each section id with text cut
 *     from the build text. They are not in the full text, so the parts still rebuild it exactly.
 *   v1.7.0 — 2026-11-09 — "The pattern shelf" moved from `genre` to `look`, and "Finishing" from
 *     `start` to `libraries` (pure moves; every level reads `libraries`): the genre part needed room
 *     for the one-top-bar rule a real build met as a contradiction, and `start` stood 16 characters
 *     under its limit.
 *   v1.6.0 — 2026-11-08 — Reading by level: `libraries` and `patterns` before any code on every level,
 *     `genre` and `book` on `fine` (a prototype read 36 000 characters of genres and Design Book it is
 *     told not to use, in a real build on aimeat.io).
 *   v1.5.1 — 2026-11-08 — The `genre` index line and the parts index in `start` say the genre fork and
 *     the register refusal hold on the level `fine` (and on a page that states no level), and that a
 *     `proto` or `plain` app starts from `shell-atelier`, as app-artifact-lint.ts enforces it
 *     (instruction audit re-check, round 2: both read as rules for every level).
 *   v1.5.0 — 2026-11-07 — "A COMPONENT THAT IS NEARLY RIGHT IS CUSTOMISED, NEVER COPIED" moved from
 *     `start` to `book`, and "An introduction, when the owner asked for one" is served in
 *     `libraries`: the interview's introduction question and the three-to-five designs line
 *     (build-introduction-step.ts) took `start` past the 24 000 a result holds. Text unchanged.
 *   v1.4.0 — 2026-11-04 — The motion section is a part of its own: the look table grew past one tool
 *     result when the office and corporate looks arrived.
 *   v1.3.0 — 2026-10-29 — "The structure page: the person follows the build" (build-structure-step.ts)
 *     is served in `libraries`, and that part's index line names it: `start` has no room for it.
 *   v1.2.0 — 2026-10-17 — "Data, in short" and "What the review always catches" moved from `start`
 *     to `libraries`: the interview's data map questions (build-data-map-step.ts) took `start` past
 *     the 24 000 a result holds. The text of both is unchanged.
 *   v1.1.0 — 2026-10-01 — "AI inside the app" moved from `start` to `libraries`: the kit's library
 *     blocks (members, workspaceTeam, intakeForm, connections) took `start` to 24 057 characters
 *     against the 24 000 a result holds, and the section is about a library (AIMEAT.ai, the aide block).
 *   v1.0.0 — 2026-09-19 — Initial.
 */
import { MAX_PART_CHARS, HARD_PART_CHARS } from './internal/app-layers.js';
import { ATELIER_PLATFORM_PART_LINE, atelierPlatformIds, atelierPlatformPiece } from './atelier-platform.js';

export type AtelierPartId = 'start' | 'model' | 'components' | 'genre' | 'libraries' | 'book' | 'patterns' | 'screens' | 'look' | 'motion';

/** In reading order. `what` is the line the first part shows for each of the others. */
export const ATELIER_PARTS: Array<{ id: AtelierPartId; what: string }> = [
  { id: 'start', what: 'The interview with its data map and introduction questions, the proposal, what the Atelier track is, the library for each need and what is never done.' },
  { id: 'model', what: 'REQUIRED before any code, and the only part that is: the order of the work, what the platform already does (the pages, the shared place, one taker for each step, the tools of the person\'s AI), when server code is needed, and the words of the data model. An app that keeps records is its data model and one call.' },
  { id: 'components', what: 'Read what you need of it when `modelApp` lacks something the owner asked for: every component with an example, and the data model in detail (row tables, documents, several workspaces, rules between records, figures, files).' },
  { id: 'genre', what: 'Read it when you give the app its look on `fine`, and first for a page that tells or shows something: on the level `fine` (and on a page that states no level) a page is forked from a genre, a complete page in a committed register, and the publish refuses it without a register; a `proto` or `plain` app starts from the shell `shell-records`, or `shell-atelier` when it keeps no records. Also the one top bar, the Design Book and the signature.' },
  { id: 'libraries', what: 'Read it when the app needs a mechanism the data model does not have, and before the publish: every library this node serves, with what it is for, AI inside the app, data (personal, team and public) and what the review always catches. Speech, audio, files, live updates, notifications, printing, calendars and decisions are already written. An address that is not in it does not exist. It also says how to start the app\'s structure page, the link you give the person first, and how an introduction is built when the owner asked for one. And how to finish and publish: the size matrix, the spec token and the four things every app owes.' },
  { id: 'book', what: 'Read it on `fine` when you give the app its look: the Design Book. How a proven part reaches a page forked from a genre (the working screen is a mosaic), the components other apps made, how a kit component that is nearly right is customised instead of copied, writing down why you took, passed over and made each thing, and the whole Book on one page, every part on a line.' },
  { id: 'patterns', what: 'Read it when you write a page of your own: how the code is written, six patterns to copy, the living record, and the mosaic that arranges a screen from outside the file.' },
  { id: 'screens', what: 'Read it when you draw a page of your own (`modelApp` has both layouts): the phone and the desktop as two layouts decided from the person\'s tasks, and the desktop rules.' },
  { id: 'look', what: 'The look presets, the pattern list (backgrounds), the one ambient layer, effects and imagery. Read it before you change anything the genre did not decide for you.' },
  { id: 'motion', what: 'What already moves, the attention gesture, and the controls that respond to input. Read it before you make anything move.' },
];

/**
 * Which part carries each `## ` heading of the Atelier text. A heading missing from this table
 * goes to `start`, and test/unit/build-atelier-layers.test.ts fails on it, so a section added to
 * build-atelier-prompt.ts is placed by a person and not by default.
 */
export const ATELIER_HEADING_PART: Record<string, AtelierPartId> = {
  '': 'start',
  'First, a short interview': 'start',
  'Then propose, and wait for the answer': 'start',
  'The Atelier track': 'start',
  // Since 2026-12-19 (data/library-packs.ts, buildNeedTable): read before any design, so in the first part.
  'What this node already does: find the need before you design': 'start',
  // Since 2026-12-28: the order of the work and the words of the model, the one part before the code.
  'The data model comes before the code': 'model',
  // Moved from `start` on 2026-12-28: a catalogue is looked up, and `start` was 39 000 characters.
  'The components (`AIMEAT.atelier`)': 'components',
  // Moved to `book` on 2026-11-07, when the introduction question and the designs line took
  // `start` past the limit: it is about customising a component instead of making a copy, which
  // is what `book` says about the components other apps made.
  'A COMPONENT THAT IS NEARLY RIGHT IS CUSTOMISED, NEVER COPIED': 'book',
  'Finishing': 'libraries',
  'Never': 'start',

  'Start from a GENRE — a complete committed register, and the register is required': 'genre',
  'A fork people sign in to, in two languages': 'genre',
  'The pattern list': 'look',
  'The signature: this app\'s own style': 'genre',

  'The node\'s libraries: read this list before you write a mechanism': 'libraries',
  // Moved from `start` on 2026-10-01, when the library blocks took `start` past the limit.
  'AI inside the app': 'libraries',
  // Moved from `start` on 2026-10-17, when the interview's data map questions took `start` past
  // the limit: "Data, in short" names aimeat-data, AIMEAT.organism and the kit's workspacePicker,
  // and the review list is mostly about the kit's components (listDetail, the shell's bar).
  'Data, in short': 'libraries',
  // Since 2026-11-20 (atelier-ai-path.ts): how the person's own AI uses the app follows "Data, in
  // short" and comes before "Finishing", whose bound skill it describes.
  'How the person\'s own AI uses the app': 'libraries',
  // Since 2026-11-27 (atelier-moments.ts): the frame is a phone-and-desktop decision, and this
  // part had the room; `genre` and `libraries` were at their limit.
  'The frame, the moments and the owner\'s templates': 'screens',
  // Since 2026-10-29: part `start` has no room for it (build-structure-step.ts).
  'The structure page: the person follows the build': 'libraries',
  'What the review always catches': 'libraries',
  // Since 2026-11-07 (build-introduction-step.ts): what an introduction holds and the libraries
  // that draw it (the kit's doc block over aimeat-markdown, promptPanel, copy).
  'An introduction, when the owner asked for one': 'libraries',

  // The Design Book has a part of its own since 2026-09-20: the mosaic inside a genre, the
  // components, the build notes and the one-page map outgrew what `patterns` and `libraries`
  // could carry beside their own text (24 179 characters against the 24 000 a result holds).
  'The Design Book first': 'book',
  'The Design Book in a genre fork: the working screen, components, and why': 'book',
  // Since 2026-12-04 (atelier-cultivar.ts): working parts of app code are looked at where the
  // Design Book's parts are, before any code.
  'Cultivar: a part is copied between two marks': 'book',

  'A LIVING DOCUMENT: A SHEET WHOSE NUMBERS DEPEND ON EACH OTHER IS A RECORD': 'patterns',
  'Six patterns to copy': 'patterns',
  // Moved from `patterns` on 2026-12-28, beside the components that read it (atelier-data-model.ts).
  'The data model in detail: look up what you need': 'components',
  'The mosaic: the arrangement is stored outside your file': 'patterns',
  // Since 2026-11-20 (atelier-screens.ts): a part of its own, because the desktop is where builds fail.
  'The phone and the desktop: two layouts of one app': 'screens',

  'The look': 'look',
  'The ambient: the one layer allowed to move at idle': 'look',
  'Effects: still on the words, a moment on a cue, animated only behind them': 'look',
  'Motion, and the moment something needs attention': 'motion',
  'Imagery': 'look',
};

export interface AtelierSection { title: string; text: string; part: AtelierPartId; placed: boolean }

/** Cut the finished text at its `## ` headings. A heading inside a code fence is code. */
export function splitAtelierSpec(full: string): AtelierSection[] {
  const sections: AtelierSection[] = [];
  let title = '';
  let lines: string[] = [];
  let inFence = false;
  const close = () => {
    if (!lines.length) return;
    const part = ATELIER_HEADING_PART[title];
    sections.push({ title, text: lines.join('\n'), part: part ?? 'start', placed: part !== undefined });
  };
  for (const line of full.split('\n')) {
    if (line.startsWith('```')) inFence = !inFence;
    if (!inFence && /^## /.test(line)) { close(); title = line.replace(/^## /, ''); lines = []; }
    lines.push(line);
  }
  close();
  return sections;
}

/** What the first part says about the rest, placed right after "The Atelier track". */
function partsIndex(nodeUrl: string, specToken: string | null): string {
  let out = '### This specification comes in parts\n';
  // The token travels in the first part, though "Finishing" moved to `libraries` (2026-11-09):
  // a publish that sends it proves the build read this specification.
  if (specToken) out += 'Publish with `spec_token: ' + specToken + '`; section "Finishing" (part `libraries`) says what is owed after it.\n';
  out += 'You are reading part `start`. The others belong to the same specification and have the same authority. '
    + 'Read `model` BEFORE you write any code, and only that one. The app works after it; each of the others is read when the work reaches what it is about, as its line says. A specification read whole before the first line is forgotten when the page is written. '
    + 'On `fine` a page names its register or the publish refuses it, a mechanism you write by hand is usually one this node already serves, and a piece of page you make by hand is often one the kit or the Design Book already holds: look before you write one. '
    + 'Over MCP: `aimeat_handbook_get { tier: "build-app-atelier/<id>" }`. Over HTTP the whole text in one piece: `GET ' + nodeUrl + '/v1/prompts/build-app-atelier?format=txt`.\n';
  for (const p of ATELIER_PARTS.filter(x => x.id !== 'start')) out += '- `' + p.id + '` — ' + p.what + '\n';
  out += ATELIER_PLATFORM_PART_LINE;
  return out;
}

/** A part (`AtelierPartId`), the platform index `platform`, or one platform section by its id. */
export interface AtelierPiece { id: string; text: string }

/**
 * One part by id, or the platform index or one platform section (atelier-platform.ts), or null.
 * A part is joined the way the full text joins its sections; a platform piece is not in the full text.
 */
export function atelierPiece(full: string, id: string, baseUrl: string): AtelierPiece | null {
  if (!ATELIER_PARTS.some(p => p.id === id)) return atelierPlatformPiece(id, baseUrl);
  const mine = splitAtelierSpec(full).filter(s => s.part === id);
  if (!mine.length) return null;
  if (id !== 'start') return { id, text: mine.map(s => s.text).join('\n') };
  const out: string[] = [];
  let indexed = false;
  const token = /spec_token: (atelier-[0-9a-f]{12})/.exec(full)?.[1] ?? null;
  for (const s of mine) {
    out.push(s.text);
    if (!indexed && s.title === 'The Atelier track') { out.push(partsIndex(baseUrl.replace(/\/+$/, ''), token)); indexed = true; }
  }
  if (!indexed) out.push(partsIndex(baseUrl.replace(/\/+$/, ''), token));
  return { id: 'start', text: out.join('\n') };
}

/** Every id atelierPiece answers to: the parts in reading order, then the platform index and its sections. */
export function atelierPieceIds(): string[] { return [...ATELIER_PARTS.map(p => p.id as string), ...atelierPlatformIds()]; }

export { MAX_PART_CHARS, HARD_PART_CHARS };
