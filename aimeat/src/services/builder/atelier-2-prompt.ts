/**
 * @file src/services/builder/atelier-2-prompt.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The build specification of Atelier 2, for a new app that keeps records: the data model first and
 *   the app made from it. It stands beside the first specification (atelier-prompt.ts), which keeps serving the
 *   apps made with it, pages that keep nothing, and games. The two have their own library, stylesheet, starting
 *   page, skill and token, so a change of one does not reach the other (Jouni, 2026-12-28).
 *
 *   ONE PART IS READ, THE REST IS LOOKED UP. `start` is the whole way from an order to a published app. The other
 *   sections are answers to one question each. What both generations share (the Design Book, the looks, the
 *   libraries, the platform) is served from the first specification's own text and never copied.
 * @structure buildAtelier2SpecToken() · atelier2PieceIds() · atelier2Piece(id, …) · ATELIER_2_SECTIONS
 * @usage const piece = await atelier2Piece('start', config, storage, reader);
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial.
 */
import { createHash } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { BUILD_NOTES_SECTION, INTERVIEW_STEP_SECTION, OWN_PAGES_SECTION } from '../../data/builtin-skills.app-builder-atelier-steps.js';
import { atelierPieceWithBook } from './atelier-book.js';
import { atelierPieceIds, type AtelierPiece } from './atelier-layers.js';
import { buildAtelierPrompt } from './atelier-prompt.js';
import { ATELIER_2_START } from './internal/atelier-2-start.js';
import { ATELIER_DATA_MODEL_SECTION } from './internal/atelier-data-model.js';
import { kitComponent, kitComponentNames, kitIndex } from './internal/atelier-kit.js';

const TIER = 'build-app-atelier-2';

/** The sections of this generation's own, with the moment each is for. */
const OWN: Array<{ id: string; when: string; text: () => string }> = [
  { id: 'details', when: 'The data model in detail: a word of the block, or a component you call yourself inside a page.', text: () => ATELIER_DATA_MODEL_SECTION },
  { id: 'kit', when: 'Every component on a line. `kit-<name>` is one whole: its call, options and parts.', text: () => kitIndex(2, TIER) },
  { id: 'interview', when: 'The owner wants to be asked first: what to ask, and how designs are offered.', text: () => INTERVIEW_STEP_SECTION },
  { id: 'own-pages', when: 'A page `modelApp()` does not make: the ready part for each job.', text: () => OWN_PAGES_SECTION },
  { id: 'build-notes', when: 'Finishing: why the app is made as it is, written down.', text: () => BUILD_NOTES_SECTION },
];

/** The sections both generations read, in the order the first part lists them. */
const SHARED: Array<{ id: string; when: string }> = [
  { id: 'look', when: 'The ready looks, their tokens, patterns, effects and pictures.' },
  { id: 'genre', when: 'The level `fine`: the Design Book\'s complete looks. Take the colours, the type and the feeling of one into the tokens; the pages stay the model\'s.' },
  { id: 'libraries', when: 'Every library this node serves, with what it is for. `lib-<name>` is one whole.' },
  { id: 'screens', when: 'A page of your own on a phone and on a desktop.' },
  { id: 'motion', when: 'Before you make anything move.' },
  { id: 'book', when: 'Parts other apps have made, to take into a page of your own.' },
  { id: 'platform', when: 'What only some apps need: engines, games, payments, AI in the app, schedules, uploads, publishing for others.' },
];

/** What stands before a text of the first specification: which of the two wins when they differ. */
const SHARED_NOTE = 'This section is shared with the first Atelier specification. Where it speaks of writing pages, saving, forms, app tools or a data map by hand, or of reading other parts before any code, your data model does that and `' + TIER + '/start` is what holds.\n\n';

const NOT_SHARED = new Set(['start', 'patterns']);

const digestOf = new Map<string, string>();

/** The digest of what this specification says of its own, for the publish to know which guide a build read. */
export function buildAtelier2SpecToken(): string {
  const known = digestOf.get(TIER);
  if (known) return known;
  const token = 'atelier2-' + createHash('sha256').update(ATELIER_2_START + ATELIER_DATA_MODEL_SECTION, 'utf8').digest('hex').slice(0, 12);
  digestOf.set(TIER, token);
  return token;
}

/** Every id atelier2Piece answers to. */
export function atelier2PieceIds(): string[] {
  return [...new Set(['start', ...OWN.map((s) => s.id), ...SHARED.map((s) => s.id), ...atelierPieceIds().filter((id) => !NOT_SHARED.has(id)), ...kitComponentNames(2).map((n) => 'kit-' + n)])];
}

/** What the sections are, for the list the route answers and the end of the first part. */
export const ATELIER_2_SECTIONS: ReadonlyArray<{ id: string; when: string }> = [...OWN.map(({ id, when }) => ({ id, when })), ...SHARED];

function startText(): string {
  return ATELIER_2_START.replaceAll('{{TOKEN}}', buildAtelier2SpecToken())
    .replaceAll('{{IDS}}', () => ATELIER_2_SECTIONS.map((s) => `- \`${s.id}\`: ${s.when}`).join('\n'));
}

/** One section by id, or null for an id this specification does not have. */
export async function atelier2Piece(asked: string, config: AimeatConfig, storage: Storage, reader: string | null): Promise<AtelierPiece | null> {
  // The library list names a library by its file (aimeat-organism), its section by the part apps call (organism).
  const id = asked.replace(/^lib-aimeat-/, 'lib-');
  if (id === 'start') return { id, text: startText() };
  const own = OWN.find((s) => s.id === id);
  if (own) return { id, text: own.text() };
  if (NOT_SHARED.has(id)) return null;
  if (id.startsWith('kit-')) {
    const text = kitComponent(id.slice('kit-'.length), 2);
    return text ? { id, text } : null;
  }
  const piece = await atelierPieceWithBook(buildAtelierPrompt(config, { mode: 'new', lang: 'en' }).full, id, config, storage, reader);
  if (!piece) return null;
  // A library's own reference says the same in both.
  return id.startsWith('lib-') ? piece : { id: piece.id, text: SHARED_NOTE + piece.text };
}
