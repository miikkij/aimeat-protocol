/**
 * @file src/services/appdev/internal/part-need.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One search for everything an app can be composed of. The builder's AI says what the app
 *   must do, in the person's own words, and gets one ordered list: the components of the Atelier kit,
 *   the components people published in the Design Book, the parts of Cultivar and the served libraries.
 *
 *   WHY. Each of the four had a search of its own, and a builder asked one or none of them. Reading 293
 *   published apps on 2026-12-25 found 485 parts written by hand that the node already had.
 *
 *   ORDER. A component of the kit wins an equal score: it takes the app's data model and wears its look.
 *   Then the Design Book, Cultivar and the libraries. Each source keeps its own rule for what matches
 *   (library-need.ts, cultivar/search.ts), so a part is answered for the same reason as in its own search.
 *
 *   NO WORD MATCHED is an answer too: `choose_from` says what each component of the data model does. The words
 *   of a need name its subject (a vaccination, a rota), which no word list holds, and the asking AI knows
 *   which of the components does it.
 *
 *   A SOURCE THAT CANNOT BE READ leaves its parts out and is named in `unread`, and the others answer.
 * @structure PARTS_MAX · kitForNeed(need) · partsForNeed(deps, need) → PartNeedAnswer
 * @usage
 *   const found = await partsForNeed({ storage, config, caller }, 'bookings on a map');
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (wish-atelier-taso-2-perusta-koosteille).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import type { CallerContext } from '../../caller-context.js';
import { KIT_DOES, KIT_NEED_WORDS } from '../../../data/kit-need-words.js';
import { ATELIER_COMPONENTS } from '../../builder/atelier-prompt.js';
import { KIT_REFERENCE } from '../../builder/atelier-kit-reference.generated.js';
import { DesignBookService } from '../../design-book/service.js';
import { searchParts } from '../../cultivar/service.js';
import { situationWords, scoreCard } from '../../cultivar/search.js';
import { logger } from '../../../utils/logger.js';
import { scoreLibraries, scoreWords, NEED_MAX_CHARS } from '../library-need.js';

/** How many parts one answer holds. */
export const PARTS_MAX = 10;
/** The most parts one source gives, so a source with many small parts does not fill the list. */
const PER_SOURCE = { component: 6, 'design-book': 3, cultivar: 3, library: 4 } as const;
type Source = keyof typeof PER_SOURCE;
const SOURCES = Object.keys(PER_SOURCE) as Source[];

export interface PartMatch {
  source: Source;
  id: string;
  what: string;
  /** The words of the need it answered to. */
  matched: string[];
  /** It takes `from: model.<kind>` and then reads, stores and follows the records by itself. */
  takes_model?: true;
  /** A call to start from. */
  example?: string;
  /** When it is the wrong part, where its maker said so. */
  not_when?: string;
  /** Where its whole guide is read, or how it is taken. */
  guide: string;
}

export interface PartNeedAnswer {
  need: string;
  items: PartMatch[];
  note: string;
  /** When no component matched by its words: what each one of the data model does, to choose from. */
  choose_from?: Record<string, string>;
  /** Sources that could not be read this time. */
  unread?: string[];
}

interface Scored extends PartMatch { score: number }

/** The described components by id: a fixed table of the source, the same in every process. */
const DESCRIBED: Readonly<Record<string, typeof ATELIER_COMPONENTS[number]>> = Object.fromEntries(ATELIER_COMPONENTS.map((c) => [c.id, c]));

function firstSentences(text: string): string {
  const lead = text.split(/\n\s*@/)[0]!.replace(/\s+/g, ' ').trim();
  return lead.length > 240 ? lead.slice(0, lead.lastIndexOf(' ', 240)) + ' …' : lead;
}

/** The kit's components that do what the need says, best first. */
export function kitForNeed(need: string): Scored[] {
  const out: Scored[] = [];
  for (const [id, entry] of Object.entries(KIT_NEED_WORDS)) {
    const about = DESCRIBED[id];
    const what = about?.summary ?? firstSentences(KIT_REFERENCE[id]?.doc ?? '');
    const s = scoreWords(need, entry.words, what);
    if (s.score < 3) continue;
    out.push({
      source: 'component', id, what, matched: s.matched, score: s.score,
      ...(entry.model ? { takes_model: true as const } : {}),
      ...(about ? { example: about.example } : {}),
      guide: `aimeat_handbook_get { tier: "build-app-atelier/kit-${id}" }`,
    });
  }
  return out;
}

/** The components people published in the Design Book. Its looks, genres and motions are chosen in the look step. */
async function bookForNeed(deps: PartNeedDeps, need: string): Promise<Scored[]> {
  const words = situationWords(need);
  const rows = await new DesignBookService(deps.storage, deps.config)
    .list({ kind: 'component', status: 'published', limit: 200 }, { reader: deps.caller && !deps.caller.anonymous ? deps.caller.principal : null });
  return rows.flatMap((r) => {
    const s = scoreCard({ name: `${r.title} ${r.tags.join(' ')}`, job: r.summary, use_when: '', not_when: '', entry_points: [] }, words);
    return s.fits && s.score >= 3 ? [{
      source: 'design-book' as const, id: r.id, what: r.summary, matched: s.matched, score: s.score,
      guide: `aimeat_designbook_get { id: "${r.id}" }`,
    }] : [];
  });
}

/** The parts of Cultivar this caller may read, each with where it must not be used. */
async function cultivarForNeed(deps: PartNeedDeps, need: string): Promise<Scored[]> {
  if (!deps.caller) return [];
  const out = await searchParts({ storage: deps.storage, config: deps.config }, deps.caller, { situation: need, limit: PER_SOURCE.cultivar });
  // A hosted app or a visitor has no account here to read parts with, which is an answer and no fault.
  if (!out.ok) return [];
  const words = situationWords(need);
  return (out.data.parts as Array<Record<string, unknown>>).map((p) => ({
    source: 'cultivar' as const, id: String(p.name), what: String(p.job ?? ''), matched: (p.matched as string[] | undefined) ?? [],
    score: scoreCard({
      name: String(p.name), job: String(p.job ?? ''), use_when: String(p.use_when ?? ''), not_when: '',
      entry_points: (p.entry_points as string[] | undefined) ?? [], domain: String(p.domain ?? ''),
    }, words).score,
    ...(p.not_when ? { not_when: String(p.not_when) } : {}),
    guide: `aimeat_cultivar_get { part: "${String(p.name)}" }, then aimeat_cultivar_take for the text to copy`,
  }));
}

export interface PartNeedDeps {
  storage: Storage;
  config: AimeatConfig;
  /** Who asks: decides which Cultivar parts are answered. Without it none are. */
  caller?: CallerContext;
}

/** Said when no component matched by its words: the subject of an app can be anything, what a component does cannot. */
const START = '`choose_from` says what each component of the kit does with any kind of record: choose from it by what the person does, not by what the records are about, '
  + 'and give each `from: model.<kind>`. Read a component before you use it: aimeat_handbook_get { tier: "build-app-atelier/kit-<name>" }. Every component is in "build-app-atelier/kit".';

/** What this node already has for the need, from every source, best first. */
export async function partsForNeed(deps: PartNeedDeps, rawNeed: string): Promise<PartNeedAnswer> {
  const need = rawNeed.slice(0, NEED_MAX_CHARS);
  const unread: string[] = [];
  const read = async (name: string, get: () => Promise<Scored[]>): Promise<Scored[]> => {
    try { return await get(); } catch (err) {
      logger.warn('part search: a source could not be read', { source: name, error: String(err) });
      unread.push(name);
      return [];
    }
  };
  const [book, cultivar] = await Promise.all([
    read('design-book', () => bookForNeed(deps, need)),
    read('cultivar', () => cultivarForNeed(deps, need)),
  ]);
  const libraries: Scored[] = scoreLibraries(need, deps.config.baseUrl).map(({ item, score }) => ({
    source: 'library' as const, id: item.id, what: item.what, matched: item.matched, score,
    ...(item.example ? { example: item.example } : {}), ...(item.not_when ? { not_when: item.not_when } : {}), guide: item.guide,
  }));
  const all = [kitForNeed(need), book, cultivar, libraries].flatMap((rows, i) => rows
    .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id)).slice(0, PER_SOURCE[SOURCES[i]!]));
  all.sort((a, b) => b.score - a.score || SOURCES.indexOf(a.source) - SOURCES.indexOf(b.source) || a.id.localeCompare(b.id));
  const items = all.slice(0, PARTS_MAX).map(({ score: _score, ...part }) => part);
  return {
    need, items,
    note: items.some((i) => i.source === 'component')
      ? 'Compose the app from these before you write a part of your own. A component with takes_model gets `from: model.<kind>` and needs no code for reading, saving, filtering or drawing again. Read the guide of each one you take. Make a part of your own when none of them does the job, and say in the build notes which one you tried and what it could not do.'
      : items.length ? 'No component of the kit matches these words; the parts below come from the other sources. ' + START
      : 'Nothing matches these words. ' + START,
    ...(items.some((i) => i.source === 'component') ? {} : { choose_from: KIT_DOES }),
    ...(unread.length ? { unread } : {}),
  };
}
