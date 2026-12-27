/**
 * @file src/services/incident-record/person-names.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Where an incident names a person, and the same incident with a pseudonym there. Pure: the
 *   erasure (incident/erasure.ts) and the writer of an incident whose account went meanwhile
 *   (security-incident.ts) read and write the store. What is replaced:
 *   - every full identity of theirs, the account's and its agents', ecosystem apps' and incoming
 *     webhooks', in any text;
 *   - the bare account name in the fields that hold an account, where a sentence quotes it, as the
 *     account of `name/thing` and of `agent#name`, and in the sentences the node's own writers put it
 *     in (NAMED_IN). A word of any other text stays, because an account can have the name of an
 *     ordinary word. So do an extension's name before its action (`weather/forecast`) and the quoted
 *     name of another kind of thing (`the extension "weather"`).
 *   A new incident type that writes a bare account name anywhere else adds its place here.
 * @structure renamer(person, pseudonym) -> { names, incident, record } · RESERVED_NAME_TYPE
 * @usage const next = renamer({ name, ghii }, pseudonym).incident(value);
 * @version-history
 *   v1.3.0 — 2026-12-26 — The lists of accounts are split once instead of matched by a pattern that read the
 *     whole list for each account (F-ddc5b42ad9). A refused upload keeps its code and no name of a file in
 *     the archive (F-b62b4dcc14; security review portion 72).
 *   v1.2.2 — 2026-12-23 — Who asked for a peer whose key was not proven (peer/incidents.ts).
 *   v1.2.1 — 2026-12-24 — The name and the pseudonym are escaped before they go into a pattern (CodeQL js/regex-injection).
 *   v1.2.0 — 2026-12-23 — The account of an extension's address (`alice/weather/forecast`) and of an app whose
 *     file name starts with a capital; the members a write role incident names; `record` for the records
 *     of the start steps. The name of a space, an organism or a run stays (change-prover, security
 *     review portion 45, round 3).
 *   v1.1.0 — 2026-12-23 — The places of every writer of an incident, read one by one: the EXCHANGE
 *     listings and contracts, the installer of a shipped name, the holder of a schema lock, the maker of
 *     a schedule or a knowledge link, a hook binding, and a grant's target without a file. An
 *     extension's name before its action stays (change-prover, security review portion 45, round 2).
 *   v1.0.0 — 2026-12-23 — Initial: moved from incident/erasure.ts, with the bare names of the stop report,
 *     the incoming webhook and the start steps (change-prover, security review portion 45).
 */
import type { SecurityIncidentValue } from '../security-incident.js';

/** The incident type of services/owner/erasure-pending.ts; a literal, because that module imports the incidents. */
export const RESERVED_NAME_TYPE = 'erasure_name_reserved';
/** The fields of an incident whose whole value is an account. */
const ACCOUNT_FIELDS = new Set(['actor', 'actor_name', 'owner', 'account', 'user', 'username', 'holder', 'maker']);
/** The fields that list accounts, as an array or as a sentence's list (`alice, bob and 2 more`). */
const ACCOUNT_LISTS = new Set(['writers']);
/** The fields a decision finds its case by: no sentence, so only a full identity is replaced in them. */
const CASE_FIELDS = new Set(['id', 'where']);
/** What stands before and after a bare account name in the node's own sentences, as patterns. Both
 *  sides, because "the account that" with an account named "that" is not about that account. */
const NAMED_IN = [
  ['every agent of ', '[ .]'], // agent/stop-report.ts
  ['the account ', ' that holds the name'], ['held by ', ', was set on '], // csm/erased-lock-holders.ts
  ['granted by ', '\\)'], // app-space/id-migration.ts
  ['the listing \\S+ of ', ', which names '], // exchange/offering-source-check.ts
  ['the (?:grant|contract) of ', ' with '], ['the (?:grant|contract) of \\S+ with ', ' on '],
  ['was installed by ', '\\. '], ['(?:extension|cortex)-name:[^\\s@]+@', '$'], // the two seeders of shipped names
  ['made by ', ' for '], // erasure-leftover-schedules.ts
  ['linked by ', '; held by '], // knowledge/link-owner-keep.ts
  ['under its current key by ', ' \\('], // packages/sale/package-grant-key-migration.ts
  ['Asked by ', '\\. A copied key'], // peer/incidents.ts
];
/** What stands before and after the list of members in the sentence of workspace/operations/write-role-hold.ts. */
const MEMBERS_BEFORE = 'write it, and ';
const MEMBERS_AFTER = ' wrote there as members';
/** What stands after the account at the start of a line of one start step's record (app/tools-key.ts). In an
 *  incident and in the other steps' records such a line can start with the name somebody gave a thing. */
const RECORD_LINE_AFTER = ': .+ -> ';
/** What stands before `extension/action` in those sentences: with one slash after it, the word is the
 *  extension and no account (exchange/offering-source-check.ts, capabilities/extension-ref.ts). With two
 *  it is the account of an extension's address, `account/extension/action`. */
const BEFORE_ACTION = ['which names ', ' on ', ', ref '];
/** What stands before the quoted name of another kind of thing. */
const OTHER_THING = ['extension', 'cortex', 'schedule', 'address', 'workflow', 'workspace', 'organism', 'space', 'run', 'in', 'workspace \\S+ of'];

/** The text as a pattern that matches only that text. */
const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * A list of accounts in a text (`alice, bob and 2 more`) with one of them replaced; any other text comes
 * back as it is. It splits the text once: a pattern that reads the whole list on both sides of each
 * account takes time in the square of the length, and the text can be as long as an archive entry's name.
 */
function inAccountList(s: string, name: string, pseudonym: string): string {
  if (!s.includes(name)) return s;
  const more = / and \d+ more$/.exec(s)?.[0] ?? '';
  const accounts = s.slice(0, s.length - more.length).split(', ');
  if (!accounts.every(a => /^[^\s,]+$/.test(a))) return s;
  return accounts.map(a => (a === name ? pseudonym : a)).join(', ') + more;
}

/** The sentences that list the members who wrote in a space, with one of them replaced. Read once, from the start. */
function inMemberSentences(s: string, name: string, pseudonym: string): string {
  const parts = s.split(MEMBERS_AFTER);
  const last = parts.pop() ?? '';
  if (parts.length === 0) return s;
  return [...parts.map(part => {
    const at = part.lastIndexOf(MEMBERS_BEFORE);
    if (at === -1 || /\w/.test(part.charAt(at - 1))) return part;
    const from = at + MEMBERS_BEFORE.length;
    return part.slice(0, from) + inAccountList(part.slice(from), name, pseudonym);
  }), last].join(MEMBERS_AFTER);
}

/** The replacements for one person: `names` tells whether a value is them, `incident` rewrites one. */
export function renamer(person: { name: string; ghii: string }, pseudonym: string) {
  // An account name and a node id hold only a-z, 0-9 and a hyphen, so another account whose name ends or
  // starts the same way is not matched. The patterns read both as text whatever they hold.
  const literal = escapeRegExp(person.ghii);
  const name = escapeRegExp(person.name);
  const node = literal.slice(literal.indexOf('@'));
  const webhook = `receiver:${name}/[a-z0-9_.-]{1,64}${node}`;
  const full = new RegExp(`(?<![a-z0-9-])(?:${webhook}|(?:(?:eco:)?[a-z0-9_.-]{1,64}#)?${literal})(?![a-z0-9-])`, 'g');
  // A quoted word after the name of another kind of thing is that thing's name.
  // So is one with its place in brackets after it (`"charter" (Charter, Place)`).
  const quoted = new RegExp(`(?<=")(?<!\\b(?:${OTHER_THING.join('|')}) ")${name}(?="(?! \\())`, 'g');
  // A capability of the person's own names their extension, so its `ref` is theirs with one slash too.
  const ofAnother = `(?<=${BEFORE_ACTION.join('|')})(?<!\\(owner ${escapeRegExp(pseudonym)}, ref )${name}/[\\w.-]+(?![\\w./-])`;
  const beforeSlash = new RegExp(`(?<![a-z0-9/-])(?!${ofAnother})${name}/(?=[a-zA-Z0-9"])`, 'g');
  // `agent#name` and a hook's `action#name`; with a node after it, it is a full identity or another node's.
  const afterHash = new RegExp(`(?<=[a-z0-9_.-]#)${name}(?![a-z0-9@-])`, 'g');
  const inSentence = new RegExp(NAMED_IN.map(([before, after]) => `(?<=\\b${before})${name}(?=${after})`).join('|'), 'g');
  const recordLine = new RegExp(`^${name}(?=${RECORD_LINE_AFTER})`);

  const names = (id: string): boolean => id === person.name || (id !== '' && id.replace(full, '') === '');
  const text = (s: string, bare: boolean): string => {
    const swapped = s.replace(full, pseudonym);
    if (!bare) return swapped;
    const sentences = swapped.replace(quoted, pseudonym).replace(beforeSlash, `${pseudonym}/`).replace(afterHash, pseudonym).replace(inSentence, pseudonym);
    return inMemberSentences(sentences, person.name, pseudonym);
  };
  const list = (v: unknown): unknown => (Array.isArray(v) ? v.map(list) : typeof v === 'string' ? inAccountList(text(v, true), person.name, pseudonym) : walk(v, true));
  const field = (k: string, v: unknown, bare: boolean, ids: boolean): unknown => {
    if (bare && v === person.name && ACCOUNT_FIELDS.has(k)) return pseudonym;
    return bare && ACCOUNT_LISTS.has(k) ? list(v) : walk(v, bare && (ids || !CASE_FIELDS.has(k)), ids);
  };
  /** `ids`: the bare name is replaced in a key and in a case's fields too, in a record that decides nothing. */
  const walk = (v: unknown, bare: boolean, ids = false): unknown => {
    if (typeof v === 'string') return text(v, bare);
    if (Array.isArray(v)) return v.map(x => walk(x, bare, ids));
    if (!v || typeof v !== 'object') return v;
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [text(k, ids), field(k, x, bare, ids)]));
  };
  const incident = (value: SecurityIncidentValue): SecurityIncidentValue => {
    const deciding = (value.names ?? []).some(n => n.status === 'open' && n.name === person.name);
    const next = walk(value, !deciding) as SecurityIncidentValue;
    if (deciding) return next;
    return {
      ...next,
      // The caller's display name of the account, which can differ from the account name.
      ...(names(value.actor) && value.actor_name ? { actor_name: pseudonym } : {}),
      // The sentence of a refused upload can carry the name of a file in the person's archive, which is theirs
      // like the archive itself. The code says which check refused it, whether or not a file was kept.
      ...(value.type === 'zip_import' && names(value.actor) ? { detail: `The upload was refused by the safety check ${value.code}.` } : {}),
      ...(next.names ? { names: next.names.map(n => (n.name === person.name ? { ...n, name: pseudonym } : n)) } : {}),
      ...(next.entries ? { entries: next.entries.map((e, i) => (isPlaceOf(value.entries?.[i], person.name) ? { ...e, id: `${e.id.slice(0, -person.name.length)}${pseudonym}` } : e)) } : {}),
      // The report of the person's own stop of their agents names the account in the page's values.
      ...(value.report?.reach === 'own' && value.report.owner === person.name && value.params?.name === person.name
        ? { params: { ...next.params, name: pseudonym } } : {}),
      ...(value.type === RESERVED_NAME_TYPE ? reserved(next, person.name, pseudonym) : {}),
    };
  };
  /** The same value with the account at the start of each line replaced. */
  const lines = (v: unknown): unknown => {
    if (typeof v === 'string') return v.replace(recordLine, pseudonym);
    if (Array.isArray(v)) return v.map(lines);
    return v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, lines(x)])) : v;
  };
  /** The record of a start step, or of what it holds for a decision: then the ids stay (`ids: false`).
   *  `accountLines`: its lines start with an account (RECORD_LINE_AFTER). */
  const record = (value: unknown, ids: boolean, accountLines = false): unknown => {
    const next = walk(value, true, ids);
    return accountLines ? lines(next) : next;
  };
  return { names, incident, record };
}

/** Whether an entry is about one account's place in a group: its id is `<group>/<account>` (conversation/erased-members.ts). */
function isPlaceOf(e: { id: string; params?: Record<string, string | number> } | undefined, name: string): boolean {
  return !!e && e.params?.account === name && e.id.endsWith(`/${name}`);
}

/** The incident of a reserved name has the name as the entry's id, in its `where` and in the page's values. */
function reserved(value: SecurityIncidentValue, name: string, pseudonym: string): Partial<SecurityIncidentValue> {
  const swap = <P extends Record<string, string | number>>(p: P | undefined): P | undefined => (p?.name === name ? { ...p, name: pseudonym } : p);
  return {
    ...(value.params ? { params: swap(value.params) } : {}),
    entries: (value.entries ?? []).map(e => (e.id === name
      ? { ...e, id: pseudonym, where: e.where.endsWith(`.${name}`) ? `${e.where.slice(0, -name.length)}${pseudonym}` : e.where, params: swap(e.params) }
      : e)),
  };
}
