/**
 * @file src/services/incident/person-names.ts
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
 * @structure renamer(person, pseudonym) -> { names, incident } · RESERVED_NAME_TYPE
 * @usage const next = renamer({ name, ghii }, pseudonym).incident(value);
 * @version-history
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
];
/** What stands before `extension/action` in those sentences: the word before the slash is no account
 *  (exchange/offering-source-check.ts, capabilities/extension-ref.ts). */
const BEFORE_ACTION = ['which names ', ' on ', ', ref '];

/** The replacements for one person: `names` tells whether a value is them, `incident` rewrites one. */
export function renamer(person: { name: string; ghii: string }, pseudonym: string) {
  // An account name and a node id hold only a-z, 0-9 and a hyphen, so another account whose name ends or
  // starts the same way is not matched.
  const literal = person.ghii.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const node = literal.slice(literal.indexOf('@'));
  const webhook = `receiver:${person.name}/[a-z0-9_.-]{1,64}${node}`;
  const full = new RegExp(`(?<![a-z0-9-])(?:${webhook}|(?:(?:eco:)?[a-z0-9_.-]{1,64}#)?${literal})(?![a-z0-9-])`, 'g');
  // A quoted word after the name of another kind of thing is that thing's name.
  const quoted = new RegExp(`(?<=")(?<!\\b(?:extension|cortex|schedule|address|workflow|workspace|organism) ")${person.name}(?=")`, 'g');
  const beforeSlash = new RegExp(`(?<![a-z0-9/-]|${BEFORE_ACTION.join('|')})${person.name}/(?=[a-z0-9"])`, 'g');
  // `agent#name` and a hook's `action#name`; with a node after it, it is a full identity or another node's.
  const afterHash = new RegExp(`(?<=[a-z0-9_.-]#)${person.name}(?![a-z0-9@-])`, 'g');
  const inSentence = new RegExp(NAMED_IN.map(([before, after]) => `(?<=\\b${before})${person.name}(?=${after})`).join('|'), 'g');

  const names = (id: string): boolean => id === person.name || (id !== '' && id.replace(full, '') === '');
  const text = (s: string, bare: boolean): string => {
    const swapped = s.replace(full, pseudonym);
    if (!bare) return swapped;
    return swapped.replace(quoted, pseudonym).replace(beforeSlash, `${pseudonym}/`).replace(afterHash, pseudonym).replace(inSentence, pseudonym);
  };
  const walk = (v: unknown, bare: boolean): unknown => {
    if (typeof v === 'string') return text(v, bare);
    if (Array.isArray(v)) return v.map(x => walk(x, bare));
    if (!v || typeof v !== 'object') return v;
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [
      text(k, false), bare && x === person.name && ACCOUNT_FIELDS.has(k) ? pseudonym : walk(x, bare && !CASE_FIELDS.has(k)),
    ]));
  };
  const incident = (value: SecurityIncidentValue): SecurityIncidentValue => {
    const deciding = (value.names ?? []).some(n => n.status === 'open' && n.name === person.name);
    const next = walk(value, !deciding) as SecurityIncidentValue;
    if (deciding) return next;
    return {
      ...next,
      // The caller's display name of the account, which can differ from the account name.
      ...(names(value.actor) && value.actor_name ? { actor_name: pseudonym } : {}),
      ...(next.names ? { names: next.names.map(n => (n.name === person.name ? { ...n, name: pseudonym } : n)) } : {}),
      ...(next.entries ? { entries: next.entries.map((e, i) => (isPlaceOf(value.entries?.[i], person.name) ? { ...e, id: `${e.id.slice(0, -person.name.length)}${pseudonym}` } : e)) } : {}),
      // The report of the person's own stop of their agents names the account in the page's values.
      ...(value.report?.reach === 'own' && value.report.owner === person.name && value.params?.name === person.name
        ? { params: { ...next.params, name: pseudonym } } : {}),
      ...(value.type === RESERVED_NAME_TYPE ? reserved(next, person.name, pseudonym) : {}),
    };
  };
  return { names, incident };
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
