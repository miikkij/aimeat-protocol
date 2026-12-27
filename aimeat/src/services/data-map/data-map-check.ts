/**
 * @file src/services/data-map/data-map-check.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Summarise a data map for a list, and say what is still missing from it.
 *
 *   THIS FILE NEVER INVENTS A MAP. The node's whole job here is to read what somebody wrote, fold it
 *   into one line, and name the holes. The previous version derived a map from the app's permission
 *   words when the app said nothing, which produced the same confident row on 114 apps — `kansi.*`,
 *   "you named it", "nobody has said why this is here" — sitting exactly where the answer belonged
 *   and reading like one. A missing map now says it is missing.
 *
 *   PURE. No storage, no clock: the caller passes `at`, so the same map always yields the same
 *   summary and a unit test can assert it.
 * @structure summariseMap · checkMap · statesInvites · statesRegisters · stampFor · FINDING_CODES
 * @usage import { summariseMap, checkMap } from './data-map-check.js';
 * @version-history
 *   v1.13.0 — 2026-12-26 — The stamp has a fixed largest size: the form, the summary and the gap are cut,
 *     and a finding names at most NAMED_MAX rows in its message, because the stamp is a part of the app's
 *     row that every app list reads. A map whose fields are of another type is checked and stamped, and
 *     rows nobody can read are said, not counted as "stores nothing" (security review portion 72,
 *     F-760228e523).
 *   v1.12.1 — 2026-12-24 — DATAMAP_PERSONAL_NO_DOMAIN reads the personal mark through map-read.ts, so it
 *     names the same rows as the compliance reads (security review portion 52, coherence C2).
 *   v1.12.0 — 2026-12-22 — A finding names the rows it is about in `entries`, so a page can say it in its
 *     reader's language.
 *   v1.11.0 — 2026-12-22 — DATAMAP_READS_UNSTATED: the app asks for datapackage:read:<name> and `reads`
 *     does not name that package.
 *   v1.10.0 — 2026-12-22 — DATAMAP_READS_INCOMPLETE: a `reads` entry that names no data package, or
 *     whose `fields` is no list of names. After the `elsewhere` one, and never a refusal.
 *   v1.9.2 — 2026-12-08 — The location `app-space` has its words.
 *   v1.9.1 — 2026-12-07 — A `leaves` or `elsewhere` entry without `what` is named by its own content in
 *     the finding; it threw, and the map write answered INTERNAL_ERROR.
 *   v1.9.0 — 2026-11-22 — DATAMAP_ROW_BAD_VALUE (a held row's value outside the closed vocabulary),
 *     DATAMAP_LEAVES_INCOMPLETE (a `leaves` entry without what, to and recallable, such as a plain
 *     sentence) and DATAMAP_ELSEWHERE_INCOMPLETE (an `elsewhere` entry without a known status, where,
 *     controlledBy and deletion). After the publishable one and before the classification one, and
 *     never a refusal: the write keeps the map
 *     as written, and the page showed these as raw words and empty lines.
 *   v1.8.2 — 2026-11-15 — The summary says a thing "is sent elsewhere", not that it "leaves the house".
 *   v1.8.1 — 2026-11-01 — DATAMAP_FORM_CONTRADICTED does not fire for a static page whose rows are files
 *     somebody else writes (writtenByThePage; Varoituskartta, WP10e C3).
 *   v1.8.0 — 2026-11-01 — DATAMAP_REGISTERS_UNSTATED: an app whose party signup is open (checkMap's
 *     `registersParties`) and whose map has neither `registers-parties` nor a `registers` statement is a
 *     finding, after the invites one, and never a refusal (plan doc-mvwxcas3dom3, D4.4).
 *   v1.7.0 — 2026-11-01 — DATAMAP_ROW_BAD_PUBLISHABLE: a row's optional `publishable` that is not a
 *     boolean is a finding, after the agent one, and never a refusal (plan doc-mvwxcas3dom3, D9.1).
 *   v1.6.0 — 2026-10-28 — DATAMAP_AI_ACT_UNANSWERED: the map says the app uses AI and its `aiAct`
 *     answers none of the EU AI Act questions. Last in the order and never a refusal.
 *   v1.5.0 — 2026-10-28 — DATAMAP_ROW_BAD_DOMAIN (a row names a data domain the node does not know)
 *     and DATAMAP_PERSONAL_NO_DOMAIN (a personal row says no domain at all), last in the order and
 *     never a refusal. TaskGrid on orgnode.example kept colleagues' competence ratings and sent
 *     them to a model, and nothing on the node could tell that this was employment data.
 *   v1.4.0 — 2026-10-18 — DATAMAP_INVITES_UNSTATED: an app whose declared scopes cover
 *     organism:invite and whose map has neither the machinery word `invites-people` nor an `invites`
 *     statement is a finding, after DATAMAP_NO_ROWS, also beside DATAMAP_MISSING. checkMap and
 *     stampFor take the app's declared scopes; without them nothing is asked
 *     (wish-datakarttaan-ja-agentin-kuvaukseen-tieto-kutsuista-ja-tilien).
 *   v1.3.0 — 2026-10-11 — DATAMAP_ROW_BAD_AGENT: a row's optional `agent` that cannot be an agent's
 *     name is a finding, after the missing `why` and before the classification one, and never a
 *     refusal.
 *   v1.2.0 — 2026-09-29 — DATAMAP_ROW_BAD_CLASSIFICATION: a row's optional `classification` that
 *     cannot be a label id is a finding, last in the order, and never a refusal (TARGET-082 V5).
 *   v1.1.0 — 2026-08-26 — `organism-rows` gets its own words, and counts as being in an organism for
 *     the form contradiction — without that, an app whose only shared space is a row store would be
 *     accused of keeping the team's data in one person's memory.
 *   v1.0.0 — 2026-08-25 — Replaces data-map-derive.ts and data-map-lint.ts.
 */
import {
  DATA_MAP_SPEC, appDataMapKey, HELD_ROW_VOCABULARY, ELSEWHERE_STATUSES,
  type DataMap, type DataMapForm, type DataMapRow, type DataMapStamp, type DataMapGap, type DataLocation,
} from '../data-map-record/data-map-types.js';
import { aiAnswersOf, cutText, entriesOf, heldRows, heldUnreadable, personalMarkOf, shownValue, textOf } from '../data-map-record/map-read.js';
import { isValidAgentName } from '../../utils/gaii.js';
import { complianceDomainById } from '../../data/compliance-domains.js';
import { scopeIsCovered } from '../../utils/scope-coverage.js';
import { packageOfReadScope } from '../../utils/package-read-scope.js';
import { appAiSignals } from '../data-map-record/app-signals.js';

/** Findings, worst first. The order is the order a reader should care. */
export const FINDING_CODES = [
  'DATAMAP_MISSING',
  'DATAMAP_NO_PURPOSE',
  'DATAMAP_NO_ARRANGEMENT',
  'DATAMAP_FORM_UNSTATED',
  'DATAMAP_FORM_CONTRADICTED',
  'DATAMAP_ROW_NO_WHY',
  'DATAMAP_NO_ROWS',
  'DATAMAP_INVITES_UNSTATED',
  'DATAMAP_REGISTERS_UNSTATED',
  'DATAMAP_ROW_BAD_AGENT',
  'DATAMAP_ROW_BAD_PUBLISHABLE',
  'DATAMAP_ROW_BAD_VALUE',
  'DATAMAP_LEAVES_INCOMPLETE',
  'DATAMAP_ELSEWHERE_INCOMPLETE',
  'DATAMAP_READS_INCOMPLETE',
  'DATAMAP_READS_UNSTATED',
  'DATAMAP_ROW_BAD_CLASSIFICATION',
  'DATAMAP_ROW_BAD_DOMAIN',
  'DATAMAP_PERSONAL_NO_DOMAIN',
  'DATAMAP_AI_ACT_UNANSWERED',
] as const;

const filled = (v: unknown): boolean => textOf(v).trim() !== '';

/** The most characters of one name or one unknown word in a finding or a stamp: a key family and a vocabulary word fit whole. */
const WORD_MAX = 60;

/** The most rows, values or packages one finding's message names. The rest is a number, and `entries` holds every row. */
const NAMED_MAX = 10;

/**
 * The most characters of a stamp's summary and of its gap message. Every known place and every machinery
 * word together make a summary of about 700, so only words the node does not know are ever cut. The stamp
 * is a part of the app's own row, which each app list reads whole; the map itself is stored as written.
 */
const STAMP_TEXT_MAX = 1000;

const word = (v: unknown): string => cutText(shownValue(v), WORD_MAX);

/** The first NAMED_MAX of a list in one text, and how many more there are. */
const named = (all: readonly string[], between = ', '): string =>
  `${all.slice(0, NAMED_MAX).join(between)}${all.length > NAMED_MAX ? `${between}and ${all.length - NAMED_MAX} more` : ''}`;

/**
 * A held row's values outside the closed vocabulary, as "field: value". A missing field is not
 * named here: the other findings and the page already say what a row leaves out.
 */
const badValues = (r: DataMapRow): string[] => {
  const out: string[] = [];
  for (const [field, allowed] of Object.entries(HELD_ROW_VOCABULARY)) {
    const v = (r as unknown as Record<string, unknown>)[field];
    if (v === undefined) continue;
    const values = field === 'writers' && Array.isArray(v) ? v : [v];
    for (const one of values) if (!(allowed as readonly unknown[]).includes(one)) out.push(`${field}: ${word(one)}`);
  }
  return out;
};

/** A `leaves` entry that does not say what goes, where to, and whether it can be called back. */
const incompleteLeave = (l: unknown): boolean => {
  const o = l && typeof l === 'object' && !Array.isArray(l) ? l as Record<string, unknown> : null;
  return !o || !filled(o.what) || !filled(o.to) || typeof o.recallable !== 'boolean';
};

/** An `elsewhere` entry without a known status, where the real one is, who decides, and what deleting does. */
const incompleteElsewhere = (e: unknown): boolean => {
  const o = e && typeof e === 'object' && !Array.isArray(e) ? e as Record<string, unknown> : null;
  return !o || !filled(o.what) || !(ELSEWHERE_STATUSES as readonly unknown[]).includes(o.status)
    || !filled(o.where) || !filled(o.controlledBy) || !filled(o.deletion);
};

/** A `reads` entry that does not name its package, or whose `fields` is not a list of column names. */
const incompleteRead = (r: unknown): boolean => {
  const o = r && typeof r === 'object' && !Array.isArray(r) ? r as Record<string, unknown> : null;
  return !o || !filled(o.package) || (o.fields !== undefined && (!Array.isArray(o.fields) || !o.fields.every(filled)));
};

/**
 * A short name for an entry in a finding: its `what`, the start of a plain sentence, or, for an entry
 * with no `what`, the entry itself. JSON.stringify(undefined) is undefined, so an entry without `what`
 * threw on `.length` and aimeat_datamap_set answered INTERNAL_ERROR instead of naming the entry.
 */
const entryName = (e: unknown): string => {
  const what = e && typeof e === 'object' ? (e as { what?: unknown }).what : e;
  return word(filled(what) ? what : e);
};

/** The rows one finding is about: their names for `entries`, and the text its message carries. */
const namesOf = (rows: readonly unknown[]): { entries: string[]; text: string } => {
  const entries = rows.map(entryName);
  return { entries, text: named(entries) };
};

/**
 * The map says the app uses AI: a model in its machinery, or something sent to an AI service. The
 * map's own words only; the register draft also reads the app's ai:use permission, which this pure
 * check does not see (compliance-app-signals.ts reads both).
 */
const mapUsesAi = (map: DataMap): boolean => appAiSignals(map, null).usesAi;

/** A row's `domains` entries this node does not know, or the whole field when it is not a list. */
const badDomains = (r: DataMapRow): string[] => {
  if (r.domains === undefined) return [];
  if (!Array.isArray(r.domains)) return [word(r.domains)];
  return r.domains.filter(d => typeof d !== 'string' || !complianceDomainById(d)).map(word);
};

/** A row that holds personal data and has not said which regulated domain it falls in. */
const personalWithoutDomain = (r: DataMapRow): boolean => personalMarkOf(r) === 'yes' && r.domains === undefined;

/**
 * The shape of a classification label id. The same pattern services/classification/levels.ts holds
 * a level's id to, so a row can only name something that could be a label. It checks the SHAPE and
 * not whether the level exists: the owner or an organism may add a level after the map is written.
 */
const LABEL_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;

/** True when a row's optional `classification` is present and cannot be a label id. */
const badClassification = (r: DataMapRow): boolean =>
  r.classification !== undefined && !(typeof r.classification === 'string' && LABEL_ID.test(r.classification));

/**
 * True when a row's optional `agent` is present and cannot be an agent's name (utils/gaii.ts holds
 * the grammar). It checks the SHAPE and not whether the agent exists: an agent can be removed after
 * the map is written, and the pages that read the tie say so then.
 */
const badAgent = (r: DataMapRow): boolean => r.agent !== undefined && !isValidAgentName(r.agent);

/** True when a row's optional `publishable` is present and is not true or false. */
const badPublishable = (r: DataMapRow): boolean => r.publishable !== undefined && typeof r.publishable !== 'boolean';

/** The scope that lets an app invite people into organisms, where an invitation can create an account. */
export const INVITE_SCOPE = 'organism:invite';

/**
 * True when the map says the app invites people: the machinery word `invites-people`, or an
 * `invites` statement that names at least one act or where it invites people to.
 */
export function statesInvites(map: DataMap): boolean {
  if (Array.isArray(map.machinery) && map.machinery.includes('invites-people')) return true;
  const inv = map.invites;
  if (!inv || typeof inv !== 'object') return false;
  const does = Array.isArray(inv.does) ? inv.does.filter(d => typeof d === 'string' && d.trim()) : [];
  return does.length > 0 || (typeof inv.into === 'string' && inv.into.trim().length > 0);
}

/** True when the map says the app registers people: `registers-parties`, or a `registers` statement that names who. */
export function statesRegisters(map: DataMap): boolean {
  if (Array.isArray(map.machinery) && map.machinery.includes('registers-parties')) return true;
  const r = map.registers;
  return !!r && typeof r === 'object' && typeof r.who === 'string' && r.who.trim().length > 0;
}

/**
 * The finding for an app that declares organism:invite and says nothing about it. Inviting people is
 * allowed, and a person who installs the app reads it here (Jouni, 2026-10-18). The scope is read
 * the way requireScope reads it, so `organism:*` and `*` count.
 */
function invitesFinding(map: DataMap | null, declaredScopes: readonly string[]): { code: FindingCode; message: string } | null {
  if (!scopeIsCovered(declaredScopes, INVITE_SCOPE)) return null;
  if (map && map.source !== 'none' && statesInvites(map)) return null;
  return {
    code: 'DATAMAP_INVITES_UNSTATED',
    message: `This app asks for ${INVITE_SCOPE}, so it can invite people into organisms, and an invitation `
      + 'can create a new account. The map does not say so. Add "invites-people" to `machinery`, or an '
      + '`invites` statement: { "does": ["sends-email-invitations", "mints-access-codes", "creates-accounts", '
      + '"grants-workspace-access", "manages-members"], "into": "which organisms" }.',
  };
}

export type FindingCode = typeof FINDING_CODES[number];

/** Where a row lives, in the words the surfaces use. One place, so two renderers cannot drift. */
const PLACE_WORDS: Record<DataLocation, string> = {
  nowhere: 'nowhere',
  'browser-only': 'the browser only',
  'owner-memory-private': 'your own memory',
  'owner-memory-public': 'your own memory, readable by anyone',
  'someone-elses-memory': "someone else's memory",
  'organism-workspace': 'an organism workspace',
  // The row store is a DIFFERENT answer from the workspace it sits in, and saying so is the point:
  // rows are appended rather than edited, keep no version history, and are charged to the organism
  // instead of to whichever member wrote them. A reader who sees only "an organism workspace" would
  // expect all three to be the other way round.
  'organism-rows': "an organism workspace's row store",
  'organism-shared': "an organism's shared area",
  'organism-meta': "an organism's registry",
  'extension-namespace': "an extension's own space",
  cortex: 'cortex',
  'file-storage': 'file storage',
  'app-published-record': "the app's own published record",
  'another-node': 'another node',
  'external-service': 'an outside service',
  'app-space': "the app's own space",
};

/** A place in words, and a place the node does not know as the map wrote it. */
export const placeWords = (where: DataLocation): string =>
  (typeof where === 'string' && Object.hasOwn(PLACE_WORDS, where) ? PLACE_WORDS[where] : word(where));

/** The map's form, or an unknown one as written. What is no text states no form. */
const formOf = (map: DataMap): DataMapForm => (typeof map.form === 'string' ? cutText(map.form, WORD_MAX) as DataMapForm : 'unstated');

/**
 * One line for a list: where this app's data is.
 *
 * Built from the rows the author wrote, so it can only ever be as true as they are. An app with no
 * rows gets the sentence that says so rather than a blank, and rows of a type nobody can read get theirs.
 */
export function summariseMap(map: DataMap): string {
  if (map.source === 'none') return 'No data map yet.';
  const held = heldRows(map);
  const unreadable = heldUnreadable(map);
  if (held.length === 0 && !unreadable && entriesOf(map.elsewhere).length === 0) return 'Stores nothing.';

  // Group by place, biggest group first: "an organism workspace (9), your own memory (2)".
  const byPlace = new Map<DataLocation, number>();
  for (const row of held) byPlace.set(row.where, (byPlace.get(row.where) ?? 0) + 1);
  const places = [...byPlace.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([where, n]) => `${placeWords(where)} (${n})`);

  const parts = held.length === 0 && unreadable ? ['the rows of its data map cannot be read'] : [places.join(', ')];
  if (held.length > 0 && unreadable) parts.push('some rows of its data map cannot be read');
  const machinery = entriesOf(map.machinery);
  if (machinery.length > 0) parts.push(`uses ${machinery.map(word).join(', ')}`);
  const leaves = entriesOf(map.leaves).length;
  if (leaves === 1) parts.push('one thing is sent elsewhere');
  else if (leaves > 1) parts.push(`${leaves} things are sent elsewhere`);
  return cutText(parts.join(' · '), STAMP_TEXT_MAX);
}

/** Rows the form implies but that are not there, and rows it forbids. */
function formContradiction(map: DataMap): string | null {
  const held = heldRows(map);
  const inWorkspace = held.some(r =>
    r.where === 'organism-workspace' || r.where === 'organism-rows'
    || r.where === 'organism-shared' || r.where === 'organism-meta');
  const sharedForm = map.form === 'group' || map.form === 'organism-workspace'
    || map.form === 'shared-with-named';

  if (map.form === 'one-person' && inWorkspace) {
    return 'The data map says the app is for one person, but the app saves data in an organism, where other people can see it.';
  }
  if (sharedForm && !inWorkspace && held.length > 0
      && held.every(r => r.where === 'owner-memory-private')) {
    return 'The data map says several people use the app, but the app saves every row in one person\'s own memory. The others cannot see it.';
  }
  if (map.form === 'static' && held.some(writtenByThePage)) {
    return 'The data map says the app is a static page, but the same map lists stored data.';
  }
  return null;
}

/** The writers a static page cannot have: the page itself, for the person or from the screen. */
const PAGE_WRITERS: readonly string[] = ['person-in-the-ui', 'the-app-for-the-person'];

/**
 * Whether a row is the page's own storage. A static page may still READ files somebody else writes
 * (the owner's agent publishes public files and the page draws them, as Varoituskartta does), and such
 * a row names its writer: an agent, a schedule, a seed, or in the maker's own words. A row whose
 * writers are the page, or that names no writer at all, is one the page stores.
 */
export function writtenByThePage(row: Pick<DataMapRow, 'writers'>): boolean {
    const writers = entriesOf((row as { writers?: unknown }).writers).map(w => shownValue(w).trim()).filter(Boolean);
    return writers.length === 0 || writers.some(w => PAGE_WRITERS.includes(w));
}

/**
 * One thing still missing from a map. `message` tells the AI that corrects it what to write; a page
 * says the finding in its reader's language from `code`, and names `entries`, the rows it is about.
 */
export interface MapFinding { code: FindingCode; message: string; entries?: string[] }

export interface MapCheck {
  /** Every finding, worst first, in words a person can act on. */
  findings: MapFinding[];
  /** The worst one, which is what a stamp carries. */
  gap: DataMapGap | null;
}

/**
 * What is still missing from a map somebody wrote. Never blocks anything.
 *
 * `declaredScopes` are the words of the app's `<meta name="aimeat-scopes">` (parseAppScopes). They
 * decide only whether the map has to say that the app invites people; omitted, nothing is asked.
 */
export function checkMap(
  map: DataMap | null, at: string, declaredScopes: readonly string[] = [],
  /** The app's party signup is open (services/app-parties/): the map has to say whom it registers. */
  opts: { registersParties?: boolean } = {},
): MapCheck {
  const findings: MapFinding[] = [];
  const invites = invitesFinding(map, declaredScopes);
  const registers = opts.registersParties && !(map && map.source !== 'none' && statesRegisters(map)) ? {
    code: 'DATAMAP_REGISTERS_UNSTATED' as const,
    message: 'People without an account register to this app, and the map does not say so. Add "registers-parties" to '
      + '`machinery`, or a `registers` statement: { "who": "who registers", "keeps": ["e-mail address", "..."] }. '
      + 'The owner holds their addresses, and the records of processing list them.',
  } : null;

  if (!map || map.source === 'none') {
    findings.push({
      code: 'DATAMAP_MISSING',
      message: 'This app has no data map. Whoever builds or edits it next has to read the source to '
        + 'find out where its data goes, which is how data ends up wherever was easiest to reach.',
    });
    if (invites) findings.push(invites);
    if (registers) findings.push(registers);
    return { findings, gap: { code: 'DATAMAP_MISSING', message: findings[0].message, at } };
  }
  if (invites) findings.push(invites);
  if (registers) findings.push(registers);

  const held = heldRows(map);
  const allLeaves = entriesOf(map.leaves);
  const allElsewhere = entriesOf(map.elsewhere);
  if (!filled(map.what) || !filled(map.usedFor)) {
    findings.push({
      code: 'DATAMAP_NO_PURPOSE',
      message: 'Nobody has said what this app is for. Without it the rows are a list of keys and '
        + 'there is no way to judge whether the data is in the right place.',
    });
  }
  if (!filled(map.arrangement)) {
    findings.push({
      code: 'DATAMAP_NO_ARRANGEMENT',
      message: 'Nobody has described how this app arranges its data.',
    });
  }
  if (formOf(map) === 'unstated') {
    findings.push({
      code: 'DATAMAP_FORM_UNSTATED',
      message: 'Nobody has said whether this is a one-person app, a shared one, or a group one.',
    });
  }
  const contradiction = formContradiction(map);
  if (contradiction) {
    findings.push({ code: 'DATAMAP_FORM_CONTRADICTED', message: contradiction });
  }
  // An app that only reads data products stores nothing, and its `reads` say so.
  const saysWhatItReads = Array.isArray(map.reads) && map.reads.length > 0;
  if (heldUnreadable(map)) {
    findings.push({
      code: 'DATAMAP_NO_ROWS',
      message: 'The map lists its data in a form nobody can read. Write `held` as a list of rows, each an object with '
        + '`what`, `holds`, `where` and `why`: aimeat_handbook_get { tier: "build-app-atelier/data-map" } shows one.',
    });
  } else if (held.length === 0 && allElsewhere.length === 0 && !saysWhatItReads && map.form !== 'static') {
    findings.push({
      code: 'DATAMAP_NO_ROWS',
      message: 'The map lists nothing. If the app really stores nothing, say so by declaring it static.',
    });
  }
  const noWhy = held.filter(r => !filled(r.why));
  if (noWhy.length > 0) {
    findings.push({
      code: 'DATAMAP_ROW_NO_WHY',
      entries: noWhy.map(entryName),
      message: `${noWhy.length} of ${held.length} rows do not say why the data is there rather `
        + 'than somewhere else. That sentence is read at the moment somebody is about to move it.',
    });
  }
  const badLabel = namesOf(held.filter(badClassification));
  if (badLabel.entries.length > 0) {
    findings.push({
      code: 'DATAMAP_ROW_BAD_CLASSIFICATION',
      entries: badLabel.entries,
      message: `${badLabel.entries.length} of ${held.length} rows name a classification that cannot be a `
        + 'label id: use 1 to 40 lowercase letters, digits and dashes, such as "luottamuksellinen", '
        + `or leave the field out. Rows: ${badLabel.text}.`,
    });
  }
  const badName = namesOf(held.filter(badAgent));
  if (badName.entries.length > 0) {
    findings.push({
      code: 'DATAMAP_ROW_BAD_AGENT',
      entries: badName.entries,
      message: `${badName.entries.length} of ${held.length} rows name an agent with something that cannot `
        + 'be an agent\'s name: use the local name of one of your own agents, such as "morning-news", '
        + `or leave the field out. Rows: ${badName.text}.`,
    });
  }
  const badMark = namesOf(held.filter(badPublishable));
  if (badMark.entries.length > 0) {
    findings.push({
      code: 'DATAMAP_ROW_BAD_PUBLISHABLE',
      entries: badMark.entries,
      message: `${badMark.entries.length} of ${held.length} rows have a "publishable" that is not true or false. `
        + 'true offers the family to a data product as material; leave the field out otherwise. '
        + `Rows: ${badMark.text}.`,
    });
  }
  const unknownDomain = held.filter(r => badDomains(r).length > 0);
  if (unknownDomain.length > 0) {
    const names = namesOf(unknownDomain);
    findings.push({
      code: 'DATAMAP_ROW_BAD_DOMAIN',
      entries: names.entries,
      message: `${unknownDomain.length} of ${held.length} rows name a data domain this node does not know: `
        + `${named([...new Set(unknownDomain.flatMap(badDomains))])}. Use the ids GET /v1/compliance/catalog lists, `
        + `such as "employment" or "health", or [] for none of them. Rows: ${names.text}.`,
    });
  }
  const noDomain = namesOf(held.filter(personalWithoutDomain));
  if (noDomain.entries.length > 0) {
    findings.push({
      code: 'DATAMAP_PERSONAL_NO_DOMAIN',
      entries: noDomain.entries,
      message: `${noDomain.entries.length} of ${held.length} rows hold personal data and do not say which regulated data `
        + 'domain it falls in. Add `domains` to each: "employment" for CVs, competence, staffing and HR, "health" for '
        + 'patient data, "children" for minors, or [] when none applies. The domain decides the classification floor, '
        + `whether an impact assessment is owed and the AI Act risk area. Rows: ${noDomain.text}.`,
    });
  }
  const offVocabulary = held.filter(r => badValues(r).length > 0);
  if (offVocabulary.length > 0) {
    findings.push({
      code: 'DATAMAP_ROW_BAD_VALUE',
      entries: offVocabulary.map(entryName),
      message: `${offVocabulary.length} of ${held.length} rows use a value outside the map's vocabulary, so the page `
        + `shows it as a raw word: ${named(offVocabulary.map(r => `${entryName(r)} (${named(badValues(r))})`), '; ')}. `
        + 'Pick from the allowed values: aimeat_handbook_get { tier: "build-app-atelier/data-map" } lists every one.',
    });
  }
  const leaves = allLeaves.filter(incompleteLeave).map(entryName);
  if (leaves.length > 0) {
    findings.push({
      code: 'DATAMAP_LEAVES_INCOMPLETE',
      entries: leaves,
      message: `${leaves.length} of ${allLeaves.length} entries in \`leaves\` do not say what goes, where to, and whether it `
        + 'can be called back. Write each as { "what": "the invoice PDF", "to": "the customer\'s e-mail", "recallable": false }. '
        + `Entries: ${named(leaves, '; ')}.`,
    });
  }
  const elsewhere = allElsewhere.filter(incompleteElsewhere).map(entryName);
  if (elsewhere.length > 0) {
    findings.push({
      code: 'DATAMAP_ELSEWHERE_INCOMPLETE',
      entries: elsewhere,
      message: `${elsewhere.length} of ${allElsewhere.length} entries in \`elsewhere\` do not say their status, where the real `
        + 'one is, who decides about it and what deleting our side does. Write each as { "what": "...", "status": '
        + `"${ELSEWHERE_STATUSES.join('" | "')}", "where": "...", "controlledBy": "...", "deletion": "..." }. `
        + `Entries: ${named(elsewhere, '; ')}.`,
    });
  }
  const reads = (Array.isArray(map.reads) ? map.reads as unknown[] : []).filter(incompleteRead);
  if (reads.length > 0) {
    findings.push({
      code: 'DATAMAP_READS_INCOMPLETE',
      entries: reads.map(entryName),
      message: `${reads.length} of ${map.reads!.length} entries in \`reads\` do not name the data package they read, or name its columns `
        + 'as something other than a list. Write each as { "package": "security-status", "fields": ["severity", "status"], "what": "the open findings by severity" }. '
        + `Entries: ${named(reads.map(entryName), '; ')}.`,
    });
  }
  const stated = new Set((Array.isArray(map.reads) ? map.reads as unknown[] : []).map(r => (r as { package?: unknown } | null)?.package));
  const unstated = [...new Set(declaredScopes.map(packageOfReadScope).filter((p): p is string => p !== null && !stated.has(p)))];
  if (unstated.length > 0) {
    findings.push({
      code: 'DATAMAP_READS_UNSTATED',
      entries: unstated,
      message: `The app asks to read the data packages ${named(unstated)}, and \`reads\` does not name them, so their owner is `
        + 'not told that this app uses them before a column changes. Write each as '
        + `{ "package": "${unstated[0]}", "fields": ["the columns the app uses"], "what": "what the app shows of them" }.`,
    });
  }

  // The maker is the one who knows what an AI app does to people, so the maker answers the AI Act
  // questions, at build time, in the map they are already writing. Without it the node's
  // administrator has to ask, app by app (Jouni, 2026-10-28).
  if (mapUsesAi(map) && Object.keys(aiAnswersOf(map)).length === 0) {
    findings.push({
      code: 'DATAMAP_AI_ACT_UNANSWERED',
      message: 'This app uses AI, and the map does not answer the EU AI Act questions. You know what the app does, '
        + 'so answer them: aimeat_datamap_get lists them under `ai_act`. Add to the map `aiAct`: { "answers": '
        + '{ "<question id>": true | false | "<option value>" }, "notes": { "<question id>": "why, in one or two sentences" } }. '
        + 'The node\'s administrator approves the answers; a note is what an auditor reads beside the answer.',
    });
  }

  // Worst first, by the declared order.
  findings.sort((a, b) => FINDING_CODES.indexOf(a.code) - FINDING_CODES.indexOf(b.code));
  const worst = findings[0];
  return { findings, gap: worst ? { code: worst.code, message: worst.message, at } : null };
}

/** The stamp a list renders from, without reading the document. No part of it grows with the map (STAMP_TEXT_MAX). */
export function stampFor(map: DataMap | null, appId: string, at: string, declaredScopes: readonly string[] = []): DataMapStamp {
  const check = checkMap(map, at, declaredScopes);
  const rows = heldRows(map);
  return {
    spec: DATA_MAP_SPEC,
    form: map ? formOf(map) : 'unstated',
    summary: map ? summariseMap(map) : 'No data map yet.',
    heldRows: rows.length,
    rowsWithoutWhy: rows.filter(r => !filled(r.why)).length,
    missing: !map || map.source === 'none',
    docKey: appDataMapKey(appId),
    at,
    ...(check.gap ? { gap: { ...check.gap, message: cutText(check.gap.message, STAMP_TEXT_MAX) } } : {}),
  };
}
