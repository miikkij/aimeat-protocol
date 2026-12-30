/**
 * @file src/services/data-map/person-answer.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description "Your data in this app": four answers a person needs before they connect an app, in their
 *   own language, made from the app's data map. Where the data is stored, who sees it, what leaves to
 *   somewhere else, and what happens when the person ends the permission.
 *
 *   The node writes finished sentences here and nowhere else, so the consent question, the app's page,
 *   the Data wallet and the person's own AI (aimeat_datamap_get) all say the same words.
 *
 *   TWO SOURCES, KEPT APART. A sentence made from the map is the maker's statement: the values of the
 *   map's own vocabulary become the node's words, and the maker's free text stands inside quotation
 *   marks. What the node knows by itself is a `facts` sentence: a permission the app asks for or holds,
 *   and what ending the permission does (services/app/grant-end.ts). A map field nobody filled gives
 *   "the maker has not told this", never a guess.
 *
 *   THE MAKER'S TEXT IS DATA. It can hold markup, control characters, quotation marks or an instruction
 *   to an AI. makerText() cuts it to one short line and takes away what could end the quotation; the
 *   pages render it as text. Record keys, addresses of organisms and workspaces and the maker's
 *   developer prose (`what` of a row, `whereExactly`, `arrangement`) are not in the answer.
 * @structure makerText() · personAnswer(input, locale) · PersonAnswer · PersonAnswerRow
 * @usage const answer = personAnswer({ app: 'alice/notes.html', name: 'Notes', map, scopes, held: false }, 'fi');
 * @version-history
 *   v1.1.0 — 2026-12-28 — An empty list of what leaves is an answer when the map says it was told (`leavesTold`).
 *   v1.0.0 — 2026-12-26 — Initial (Jouni, 2026-12-26).
 */
import { createT, type Locale } from '../../i18n.js';
import { appAiSignals } from '../data-map-record/app-signals.js';
import type { DataMap, DataMapRow } from '../data-map-record/data-map-types.js';
import { heldRows, textOf } from '../data-map-record/map-read.js';
import { trimEndOf } from '../../utils/trim-end.js';

/** One of the four rows. `stated` is false when neither the maker nor the node has anything to say. */
export interface PersonAnswerRow {
  /** The row's heading: "Where it is stored". */
  title: string;
  /** Whether the row says something the maker told, or, for the last row, what the node does. */
  stated: boolean;
  /** The sentences made from the map, or the one sentence that says the maker has not told. */
  lines: string[];
  /** What the node itself knows from the app's permissions. */
  facts: string[];
}

/** The four answers and the picture of the data's way, as every surface gets them. */
export interface PersonAnswer {
  app: string;
  name: string;
  /** Whether the maker has written a data map at all. */
  stated: boolean;
  updated_at: string | null;
  /** The account that publishes the app. */
  by: string;
  lang: Locale;
  flow: {
    you: string;
    app: string;
    /** Where the data goes; null when the maker has not told. */
    place: string | null;
    /** Who reads it there; null when the maker has not told. */
    readers: string | null;
    /** Who gets something elsewhere. Empty: nobody is named. */
    outside: string[];
    /** The picture in one sentence, for a reader who does not see it. */
    text: string;
  };
  stored: PersonAnswerRow;
  seen_by: PersonAnswerRow;
  leaves: PersonAnswerRow;
  when_you_stop: PersonAnswerRow;
}

export interface PersonAnswerInput {
  /** `owner/filename`. */
  app: string;
  name: string;
  map: DataMap | null;
  /** The words the app asks for, or the ones it holds. */
  scopes: readonly string[];
  /** True when `scopes` are what the person has granted, false when they are what the app asks for. */
  held: boolean;
}

/** How long one piece of the maker's text may be, in characters. */
const TEXT_MAX = 90;
/** How long a receiver's name may be in the picture. */
const LABEL_MAX = 40;
/** How many pieces of text one sentence names, and how many sentences one row holds. */
const ITEMS_MAX = 6;
const LINES_MAX = 8;

/**
 * A piece of the maker's text as one short line: control, format and line-separator characters become a
 * space, every quotation mark an apostrophe (the text stands inside quotation marks), and a long text is
 * cut at a word. Markup stays as the characters it is; whoever shows the text shows it as text.
 */
export function makerText(value: unknown, max = TEXT_MAX): string {
  const line = trimEndOf(textOf(value).slice(0, max * 8)
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ')
    .replace(/["“”„‟«»〝〞＂]/gu, "'")
    .replace(/\s+/gu, ' ').trim(), '.,;:');
  const chars = Array.from(line);
  if (chars.length <= max) return line;
  const cut = chars.slice(0, max).join('');
  const space = cut.lastIndexOf(' ');
  return `${(space > max / 2 ? cut.slice(0, space) : cut).replace(/[\s.,;:]+$/u, '')}…`;
}

/** The map's `where` in the places a person knows. A value of its own is `other`; none is `untold`. */
const PLACE_OF: Record<string, string> = {
  nowhere: 'nowhere', 'browser-only': 'browser',
  'owner-memory-private': 'own', 'owner-memory-public': 'ownPublic', 'someone-elses-memory': 'otherPerson',
  'organism-workspace': 'workspace', 'organism-rows': 'workspace',
  'organism-shared': 'sharedPlace', 'organism-meta': 'sharedPlace',
  'extension-namespace': 'app', cortex: 'app', 'app-published-record': 'app', 'app-space': 'app',
  'file-storage': 'files', 'another-node': 'otherServer', 'external-service': 'service',
};

/** The map's `readers`, and the audiences of the app's own space, widest first. */
const READERS_OF: Record<string, string> = {
  anyone: 'anyone', public: 'anyone', 'signed-in': 'signedIn', members: 'appMembers',
  'organism-members': 'sharedPlace', 'named-people': 'named', 'a-recipient-elsewhere': 'recipient',
  'owner-and-their-agents': 'ownAgents', 'owner-only': 'own', 'the-app-itself': 'app',
};
const READERS_ORDER = [
  'anyone', 'signedIn', 'appMembers', 'sharedPlace', 'named', 'recipient', 'other', 'holder', 'ownAgents', 'own', 'app', 'untold',
];
/** The places that are the person's own, and the row owners that say the data is somebody else's. */
const OWN_PLACES = ['nowhere', 'browser', 'own', 'ownPublic'];
const NOT_THE_PERSON = ['someone-else', 'external-controller', 'ecosystem-app', 'extension', 'organism'];

/** What a permission says by itself: the row it belongs to and, for the leaves row, who gets something. */
const SCOPE_FACTS: ReadonlyArray<{ scope: string; row: 'seen_by' | 'leaves'; words: string; outside?: string; final?: boolean }> = [
  { scope: 'publish:public', row: 'seen_by', words: 'publish' },
  { scope: 'share:manage', row: 'seen_by', words: 'share' },
  { scope: 'ai:use', row: 'leaves', words: 'ai', outside: 'ai', final: true },
  { scope: 'outbound:send', row: 'leaves', words: 'mail', outside: 'mail', final: true },
  { scope: 'connections:use', row: 'leaves', words: 'accounts', outside: 'accounts', final: true },
  { scope: 'mcp:use', row: 'leaves', words: 'services', outside: 'services', final: true },
  { scope: 'messages:send', row: 'leaves', words: 'messages', final: true },
  { scope: 'social:write', row: 'leaves', words: 'boards' },
];

const known = (table: Record<string, string>, value: string): string => {
  if (!value || value === 'unstated') return 'untold';
  return Object.hasOwn(table, value) ? table[value] : 'other';
};

/** A row's place. A memory whose data the map gives to somebody else is not the person's own memory. */
function placeOf(row: DataMapRow): string {
  const key = known(PLACE_OF, textOf(row.where));
  const others = textOf(row.owner) === 'someone-else' || textOf(row.owner) === 'external-controller';
  return others && (key === 'own' || key === 'ownPublic') ? 'otherPerson' : key;
}

/**
 * A row's readers. The map's `owner-only` means the owner of the ROW: it is "only you" when the data
 * stands in the person's own place, or in a file the map gives to the person, and otherwise the account
 * that holds the data, which can be the app's maker.
 */
function readersOf(row: DataMapRow): string {
  const key = known(READERS_OF, textOf(row.readers));
  if (key !== 'own' && key !== 'ownAgents') return key;
  const [place, owner] = [placeOf(row), textOf(row.owner)];
  const persons = !NOT_THE_PERSON.includes(owner) && (OWN_PLACES.includes(place) || (place === 'files' && owner === 'person'));
  return persons ? key : 'holder';
}

type Words = (key: string, vars?: Record<string, string | number>) => string;

/** The rows' own descriptions by group, in the order the groups first appear. */
interface Group { key: string; own: string; holds: string[] }

function grouped(entries: Array<{ key: string; own: string; holds: string }>): Group[] {
  const groups = new Map<string, Group>();
  for (const e of entries) {
    const id = e.key === 'other' ? `other:${e.own}` : e.key;
    const g = groups.get(id) ?? { key: e.key, own: e.own, holds: [] };
    if (!g.holds.includes(e.holds)) g.holds.push(e.holds);
    groups.set(id, g);
  }
  return [...groups.values()];
}

/** The map's leaves as written: a pair, or the plain sentence an AI may have written. */
function leavesRows(map: DataMap | null): Array<{ what: string; to: string; final: boolean }> {
  const leaves: unknown = map?.leaves;
  if (!Array.isArray(leaves)) return [];
  return leaves.flatMap((l: unknown) => {
    if (typeof l === 'string') return makerText(l) ? [{ what: makerText(l), to: '', final: false }] : [];
    if (!l || typeof l !== 'object') return [];
    const r = l as { what?: unknown; to?: unknown; recallable?: unknown };
    const [what, to] = [makerText(r.what), makerText(r.to, LABEL_MAX)];
    return what || to ? [{ what, to, final: r.recallable === false }] : [];
  });
}

/** The parts of the app's own space people read, as entries of the readers' row. */
function spaceReaders(map: DataMap | null): Array<{ readers: string; holds: string }> {
  const space = map?.space as { parts?: unknown } | undefined;
  if (!space || !Array.isArray(space.parts)) return [];
  return space.parts.flatMap((p: unknown) => {
    const part = (p && typeof p === 'object' ? p : {}) as { audience?: unknown; holds?: unknown };
    const audience = textOf(part.audience);
    return audience === 'public' || audience === 'signed-in' || audience === 'members'
      ? [{ readers: audience, holds: makerText(part.holds) }] : [];
  });
}

/** The sentences of the four rows and the picture, from the map and the permissions. */
export function personAnswer(input: PersonAnswerInput, locale: Locale): PersonAnswer {
  const t = createT(locale);
  const w: Words = (key, vars) => t(`dataAnswer.${key}`, vars);
  const map = input.map && input.map.source !== 'none' ? input.map : null;
  const quote = (text: string): string => w('quote', { text });
  const listed = (holds: string[]): string => {
    const named = holds.slice(0, ITEMS_MAX).map(x => (x ? quote(x) : w('undescribed')));
    const rest = holds.length - named.length;
    return rest > 0 ? w('andMore', { list: named.join(', '), n: rest }) : named.join(', ');
  };
  const capped = (lines: string[]): string[] => (lines.length <= LINES_MAX ? lines
    : [...lines.slice(0, LINES_MAX - 1), w('moreLines', { n: lines.length - LINES_MAX + 1 })]);
  const row = (title: string, lines: string[], facts: string[]): PersonAnswerRow => ({
    title: w(`row.${title}`), stated: lines.length > 0, lines: lines.length ? capped(lines) : [w('notTold')], facts,
  });

  const rows: DataMapRow[] = heldRows(map);
  const places = grouped(rows.map(r => ({
    key: placeOf(r), own: makerText(r.where, LABEL_MAX), holds: makerText(r.holds),
  })));
  const readers = grouped([
    ...rows.map(r => ({ key: readersOf(r), own: makerText(r.readers, LABEL_MAX), holds: makerText(r.holds) })),
    ...spaceReaders(map).map(r => ({ key: known(READERS_OF, r.readers), own: '', holds: r.holds })),
  ])
    .sort((a, b) => READERS_ORDER.indexOf(a.key) - READERS_ORDER.indexOf(b.key));
  const named = (g: Group): { what: string; own: string } => ({ what: listed(g.holds), own: quote(g.own) });
  const seen = (g: Group): string => (g.key === 'other' || g.key === 'untold'
    ? w(`seen.${g.key}`, named(g)) : w('seen.known', { who: w(`reader.${g.key}`), what: listed(g.holds) }));

  const facts = SCOPE_FACTS.filter(f => input.scopes.includes(f.scope));
  const factLines = (which: 'seen_by' | 'leaves'): string[] => facts.filter(f => f.row === which)
    .map(f => w(input.held ? 'fact.holds' : 'fact.asks', { what: w(`may.${f.words}`) }));

  const out = leavesRows(map);
  const mapSendsToAi = !!map && appAiSignals({ ...map, machinery: [] }).usesAi;
  const mapUsesAi = !!map && Array.isArray(map.machinery) && map.machinery.includes('ai-generation');
  const leaves = out.map((l) => {
    const line = l.to ? w('leaves.toWhom', { to: quote(l.to), what: l.what ? quote(l.what) : w('undescribed') }) : w('leaves.plain', { what: quote(l.what) });
    return l.final ? `${line} ${w('leaves.final')}` : line;
  });
  if (mapUsesAi && !mapSendsToAi) leaves.push(w('leaves.usesAi'));
  // An empty list is the maker's answer only in a map somebody wrote: the one a publish makes from the
  // app's data model writes it empty without asking, unless the model says what leaves.
  if (!leaves.length && map && Array.isArray(map.leaves) && (map.fromModel !== true || map.leavesTold === true)) leaves.push(w('leaves.none'));

  const stop = [w('stop.access'), w('stop.stays')];
  if (facts.some(f => f.final)) stop.push(w('stop.sent'));
  else if (out.some(l => l.final)) stop.push(w('stop.gone'));

  const label = (family: 'place' | 'reader', groups: Group[]): string | null => {
    const told = groups.filter(g => g.key !== 'untold');
    const stays = told.filter(g => g.key !== 'nowhere');
    const names = [...new Set((stays.length ? stays : told).map(g => (g.key === 'other' ? g.own : w(`${family}.${g.key}`))))];
    if (!names.length) return null;
    return names.length > 2 ? w('andOthers', { list: names.slice(0, 2).join(', '), n: names.length - 2 }) : names.join(', ');
  };
  const place = label('place', places);
  const reader = label('reader', readers);
  const receivers = [...new Set([
    ...out.map(l => l.to).filter(Boolean),
    // The map names its receivers; a permission adds one only where the map names nobody of that kind.
    ...(mapUsesAi && !mapSendsToAi && !facts.some(f => f.scope === 'ai:use') ? [w('outside.ai')] : []),
    ...facts.filter(f => f.outside && (f.outside === 'ai' ? !mapSendsToAi : !out.length)).map(f => w(`outside.${f.outside}`)),
  ])];
  const outside = receivers.length > ITEMS_MAX
    ? [...receivers.slice(0, ITEMS_MAX - 1), w('moreReceivers', { n: receivers.length - ITEMS_MAX + 1 })] : receivers;
  const name = makerText(input.name, 60) || input.app;

  return {
    app: input.app, name, stated: !!map, updated_at: map ? textOf(map.at) || null : null,
    by: input.app.slice(0, Math.max(0, input.app.indexOf('/'))), lang: locale,
    flow: {
      you: w('flow.you'), app: name, place, readers: reader, outside,
      text: [
        w('flow.text', { app: name, place: place ?? w('flow.untold'), readers: reader ?? w('flow.untold') }),
        ...(outside.length ? [w('flow.outside', { list: outside.join(', ') })] : []),
      ].join(' '),
    },
    stored: row('stored', places.map(g => w(`stored.${g.key}`, named(g))), []),
    seen_by: row('seenBy', readers.map(seen), factLines('seen_by')),
    leaves: row('leaves', leaves, factLines('leaves')),
    when_you_stop: row('whenYouStop', stop, []),
  };
}
