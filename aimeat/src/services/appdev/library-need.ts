/**
 * @file src/services/appdev/library-need.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The need search: an AI that builds an app says what the app must do, in the person's
 *   own words, and gets the libraries of this node that do it, each with its include lines and its
 *   smallest working example.
 *
 *   WHY. The registry has held the words a need is said in for every library since the packs were
 *   made (`interviewTriggers`: "calendar", "ajanvaraus", "print", "leaderboard"), and no code path
 *   compared them with a request: only GET /v1/library-packs served them, to a reader who already
 *   knew which library to open. Measured on 283 public apps on 2026-12-19, among the apps made
 *   after each library existed: 9 of 10 that print call window.print(), 5 of 5 that speak use the
 *   browser's own API, 8 of 12 that show markdown render it themselves. The library list in the
 *   build specification is one line per library, 83 000 characters in.
 *
 *   HOW IT MATCHES. No model and no index: the need's words against each pack's trigger words,
 *   title, description and prompt line. A trigger said in the need weighs most; a word that begins
 *   as a one-word trigger does counts too (wordMatch), which is what carries an inflected
 *   Finnish word (kalenteriin, lomakkeella) to its trigger. A pack needs a trigger hit to be
 *   answered, and one that scores a third of the best match or less is left out, so a need that names
 *   nothing answers nothing rather than six guesses.
 *   Deprecated packs are never answered.
 * @structure NEED_MAX_CHARS · NEED_MAX_MATCHES · needWords · wordMatch · scoreWords · scoreLibraries · librariesForNeed
 * @usage const { items } = librariesForNeed('the app prints a weekly report', config.baseUrl);
 * @version-history
 *   v1.2.0 — 2026-12-25 — scoreWords and scoreLibraries are exported for the search over every kind of part
 *     (part-need.ts). What librariesForNeed answers is unchanged.
 *   v1.1.0 — 2026-12-19 — An item says when to use the library and when not (use_when, not_when), and
 *     points at the core of a long guide.
 *   v1.0.0 — 2026-12-19 — Initial (wish-tarvehaku-teko-ly-kertoo-tarpeen-node-vastaa-sopivat-kirjast).
 */
import { getLibraryPacks, renderPackText, type LibraryPack } from '../../data/library-packs.js';
import { guideParts } from '../../data/library-packs/guide.js';

/** The longest need text that is read; the rest is cut. */
export const NEED_MAX_CHARS = 600;
/** How many libraries one answer holds. */
export const NEED_MAX_MATCHES = 6;

/** Words that say nothing about what an app does. */
const STOP = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'into', 'have', 'has', 'can', 'app', 'apps', 'application', 'should', 'must',
  'will', 'want', 'wants', 'need', 'needs', 'user', 'users', 'person', 'people', 'their', 'they', 'when', 'where', 'what', 'which',
  'work', 'works', 'make', 'makes', 'show', 'shows', 'every', 'each', 'some', 'like', 'also', 'then', 'them', 'itself', 'able',
  'sovellus', 'sovelluksen', 'sovellukseen', 'että', 'joka', 'jossa', 'jolla', 'kun', 'sen', 'voi', 'pitää', 'tai', 'käyttäjä', 'käyttäjän',
  'una', 'los', 'las', 'que', 'para', 'con', 'del', 'aplicación',
]);

/** The words of a text, lower case, without the ones that say nothing. */
export function needWords(text: string): string[] {
  return [...new Set(text.toLowerCase().normalize('NFKC').split(/[^a-z0-9åäöáéíóúñü-]+/).filter(w => w.length > 2 && !STOP.has(w)))];
}

/**
 * How strongly a word of the need answers to a one-word trigger: 3 when they are equal or one is
 * the start of the other, five letters or more (prints and print, kalenteriin and kalenteri), 1 when
 * the shorter is the start of the longer but for its last letter and the longer has at most six
 * letters more (lomakkeella and lomake, where the stem changes), else 0. The weak match is what a
 * compound gives too (tulostaa and tulostaulu), which is why it counts a third of a real one.
 */
export function wordMatch(a: string, b: string): 0 | 1 | 3 {
  if (a === b) return 3;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  // Under five letters only the same word counts: list is not listing, text is not texture.
  if (short.length < 5 || long.length - short.length > 6) return 0;
  if (long.startsWith(short)) return 3;
  return long.startsWith(short.slice(0, short.length - 1)) ? 1 : 0;
}

/**
 * How well one part answers a need: its trigger words, and up to three plain words of its description.
 * Zero without a trigger: plain words (list, text, every) are in too many descriptions, and they only
 * order what a trigger found.
 */
export function scoreWords(need: string, triggers: readonly string[], about: string): { score: number; matched: string[] } {
  const text = need.slice(0, NEED_MAX_CHARS).toLowerCase().normalize('NFKC');
  const words = needWords(text);
  let score = 0;
  const matched = new Set<string>();
  for (const raw of triggers) {
    const trigger = raw.toLowerCase();
    // A phrase is looked for whole; one word is compared with each word of the need.
    const strength = trigger.includes(' ') ? (text.includes(trigger) ? 3 : 0) : Math.max(0, ...words.map(w => wordMatch(w, trigger)));
    if (strength > 0) { score += strength; matched.add(raw); }
  }
  if (score === 0) return { score, matched: [] };
  const own = new Set(needWords(about));
  let plain = 0;
  for (const w of words) {
    if (plain < 3 && own.has(w)) { plain++; score++; matched.add(w); }
  }
  return { score, matched: [...matched] };
}

export interface LibraryMatch {
  id: string;
  kind: LibraryPack['kind'];
  title: string;
  status: LibraryPack['status'];
  /** The words of the need this library answered to. */
  matched: string[];
  what: string;
  /** The lines that load it, with this node's address. */
  include: string[];
  /** What it adds to the page (`AIMEAT.print`). */
  api?: string;
  /** Completes "Use it when ...", and "Not when ..." with what does the job then. */
  use_when?: string;
  not_when?: string;
  /** Its smallest working example, when its registry entry has one. */
  example?: string;
  /** Where its whole guide is read. */
  guide: string;
}

export interface LibraryNeedAnswer {
  need: string;
  items: LibraryMatch[];
  note: string;
}

/** The libraries that do what `need` says with how well each does it, best first, at most NEED_MAX_MATCHES. */
export function scoreLibraries(need: string, nodeUrl: string): Array<{ item: LibraryMatch; score: number }> {
  const scored: Array<{ pack: LibraryPack; score: number; matched: string[] }> = [];
  for (const pack of getLibraryPacks()) {
    if (pack.status === 'deprecated') continue;
    const s = scoreWords(need, pack.interviewTriggers ?? [], `${pack.title} ${pack.description} ${pack.promptLine ?? ''}`);
    if (s.score > 0) scored.push({ pack, ...s });
  }
  scored.sort((a, b) => b.score - a.score || a.pack.id.localeCompare(b.pack.id));
  // A library that answered to one loose word, or that is far behind the best match, is left out.
  const best = scored[0]?.score ?? 0;
  return scored.filter(s => s.score >= 3 && s.score * 3 > best).slice(0, NEED_MAX_MATCHES).map(({ pack, matched, score }) => ({ score, item: {
    id: pack.id,
    kind: pack.kind,
    title: pack.title,
    status: pack.status,
    matched,
    what: pack.description,
    include: pack.include.map(line => renderPackText(line, nodeUrl)),
    ...(pack.apiSurface ? { api: pack.apiSurface } : {}),
    ...(pack.useWhen ? { use_when: pack.useWhen } : {}),
    ...(pack.notWhen ? { not_when: pack.notWhen } : {}),
    ...(pack.example ? { example: pack.example } : {}),
    // A long guide is read as its core first; the core lists the parts (data/library-packs/guide.ts).
    guide: `GET /v1/library-packs/${pack.id}` + (guideParts(pack).parts.length ? '?view=core' : ''),
  } }));
}

/** The libraries of this node that do what `need` says, best first, at most NEED_MAX_MATCHES. */
export function librariesForNeed(need: string, nodeUrl: string): LibraryNeedAnswer {
  const items = scoreLibraries(need, nodeUrl).map(s => s.item);
  return {
    need: need.slice(0, NEED_MAX_CHARS),
    items,
    note: items.length
      ? 'These libraries of this node do what the need says. Use one before you write the mechanism yourself: load it with its include lines, start from its example, and read its guide (the ai_doc) for the rest. A library the need did not name is in GET /v1/libs.'
      : 'No library\'s words match this need. Say the need in other words (what the person does, not how it is built), or read the whole list: GET /v1/libs.',
  };
}
