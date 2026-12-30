/**
 * @file src/services/classification/internal/pseudonymise.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The protect mode of a regulated data domain (data/compliance-domains.ts RegulatedAiMode,
 *   plan doc-mwnnp9xz9814, feature audit item 1.3): before content goes to an AI model outside this
 *   server, identifying details in it are replaced with stable stand-ins.
 *
 *   WHAT IS REPLACED, BY RULE, in every text of the content: e-mail addresses, Finnish personal
 *   identity codes, phone numbers (international with +, and Finnish numbers that start with 0),
 *   IBAN account numbers and street addresses (a Finnish or Swedish street name with a number, or a
 *   number with an English street word). In a record, the whole value of a field whose NAME says it
 *   holds a person's name (name, firstName, lastName, nimi, etunimi, sukunimi and the like), and a
 *   detail inside a field's name (a map keyed by e-mail address), whose value stays under the new name.
 *   A name field whose value is an object or a list is a name all through, whatever its inner fields are
 *   called; a person's field (potilas, asiakas, tyontekija) holding an object loses the parts of the name.
 *
 *   WHAT IS NOT. A name inside free text: rules do not find names reliably, and a guess that misses
 *   one would read as protection. The structural fields of a record (its key, id, owner, scope, times,
 *   type) are left as they are, so the reader still knows what the record is.
 *
 *   STABLE WITHIN ONE CONTAINER. The same value in the same container gets the same stand-in, so a
 *   model can still tell that two records are about the same person: `[email-3f9a2c1b]`. The stand-in
 *   is an HMAC-SHA256 of the container and the value under a key this server keeps
 *   (`compliance.pseudonym-key` of system@<node>, made on first use) and never sends out, so it cannot
 *   be turned back into the value without that key.
 *
 *   THE DROP MODE finds the same details and removes them: a detail in a text becomes
 *   `[removed phone]`, and a name field is left out of its record. The model reads the rest, and
 *   nothing in it links two records to one person.
 *
 *   COST. One record read per process for the key, kept; the rules are linear regular expressions.
 * @structure PseudonymKind · Protected · ProtectOptions · protectValue()
 * @usage
 *   const key = await pseudonymKey(storage, nodeId); // services/security/pseudonym-key.ts
 *   const { value, counts } = protectValue(record.value, key, 'workspace\u0000organism:o1\u0000ws-1');
 * @version-history
 *   v1.3.0 — 2026-12-30 — A name written as an object or a list is protected and dropped as a plain one is,
 *     and `takenFrom` protects the names of a record in a text taken out of it (security review portion 98).
 *   v1.2.2 — 2026-12-27 — The key's reader is services/security/pseudonym-key.ts, unchanged.
 *   v1.2.1 — 2026-12-14 — The rules do not read a stand-in in a text: an all-digit stand-in starting
 *     with 0 was read as a Finnish phone number and replaced again.
 *   v1.2.0 — 2026-12-14 — A detail in a property name is replaced (protect) or removed (drop) as in a
 *     text, and the value keeps its place under the new name (secaudit 2026-12, F-f8f6bcb3ef).
 *   v1.1.0 — 2026-11-21 — The drop mode (`opts.drop`): the same details removed instead of replaced, and
 *     a name field left out of its record (Jouni, 2026-11-21).
 *   v1.0.0 — 2026-11-21 — Initial (plan doc-mwnnp9xz9814, feature audit item 1.3). In the classification
 *     family, because the content reader (reader.ts through regulated-gate.ts) calls it.
 */
import { createHmac } from 'node:crypto';

export type PseudonymKind = 'email' | 'person-id' | 'phone' | 'iban' | 'address' | 'name';

/** The content with its details replaced, and how many of each kind were replaced. */
export interface Protected<T> {
  value: T;
  counts: Partial<Record<PseudonymKind, number>>;
}

/** The rules, in the order they run: an address before a phone, so a street number is not read as one. */
const RULES: ReadonlyArray<{ kind: PseudonymKind; re: RegExp }> = [
  { kind: 'email', re: /[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63}){1,8}/g },
  // A Finnish personal identity code: six digits of the birth date, the century sign, three digits, a check character.
  { kind: 'person-id', re: /\b\d{6}[-+A-FU-Y]\d{3}[0-9A-FHJ-NPR-Y]\b/g },
  { kind: 'iban', re: /\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,4})?\b/g },
  { kind: 'address', re: /\b[A-ZÅÄÖ][a-zåäö]{1,40}(?:tie|katu|kuja|polku|väylä|kaari|rinne|ranta|tori|gatan|vägen|gränd)\s\d{1,4}(?:\s?[A-Z](?:\s?\d{1,3})?)?\b/g },
  { kind: 'address', re: /\b\d{1,5}\s[A-Z][a-z]{1,30}\s(?:Street|St|Road|Rd|Avenue|Ave|Lane|Ln|Drive|Dr|Boulevard|Blvd)\b/g },
  { kind: 'phone', re: /\+\d{1,3}(?:[ -]?\d{1,4}){2,5}\b/g },
  { kind: 'phone', re: /\b0\d{1,3}[ -]?\d{3,4}[ -]?\d{2,4}\b/g },
];

/** Field names whose whole value is a person's name. Compared without case, dashes or underscores. */
const NAME_FIELDS = new Set([
  'name', 'fullname', 'firstname', 'lastname', 'surname', 'givenname', 'familyname', 'displayname',
  'patientname', 'personname', 'customername', 'employeename', 'contactname',
  'nimi', 'etunimi', 'sukunimi', 'kokonimi',
]);

/** Field names of a person: a text there is the person's name, and an object there describes the person. */
const PERSON_FIELDS = new Set(['potilas', 'asiakas', 'tyontekija']);

/** The parts of a name inside an object that describes a person, beside NAME_FIELDS. */
const NAME_PARTS = new Set(['first', 'last', 'middle', 'given', 'family', 'etu', 'suku']);

/** Field names that say what a record is, not what it holds: left as they are. */
const STRUCTURAL_FIELDS = new Set([
  'key', 'id', 'ownergaii', 'owner', 'scope', 'kind', 'type', 'contenttype', 'mimetype', 'createdat',
  'updatedat', 'version', '_version', 'organismid', 'organism_id', 'ws', 'tags', 'visibility', 'label',
  'classificationwarning', 'labeldetail', 'createdby', 'updatedby', 'by', 'principal', 'gaii', 'ghii',
  'aiprovenanceid', 'workspaceref', 'groupid',
]);

const fold = (k: string) => k.toLowerCase().replace(/[-_\s]/g, '');

/** A value that is a stand-in already: content protected once is not protected again. */
const STAND_IN = /^\[(?:email|person-id|phone|iban|address|name)-[0-9a-f]{8}\]$/;

/** The stand-in of one value in one container. */
function standIn(kind: PseudonymKind, value: string, key: Buffer, container: string): string {
  const h = createHmac('sha256', key).update(`${container}\u0000${kind}\u0000${value.trim().toLowerCase()}`).digest('hex');
  return `[${kind}-${h.slice(0, 8)}]`;
}

/** What a detail is replaced with: a stand-in (protect), or a note that it was removed (drop). */
type Replace = (kind: PseudonymKind, value: string) => string;

/** A stand-in anywhere in a text; the parts between them are what the rules read. */
const STAND_IN_IN_TEXT = /(\[(?:email|person-id|phone|iban|address|name)-[0-9a-f]{8}\])/;

function protectText(text: string, replace: Replace, counts: Protected<unknown>['counts']): string {
  let out = text;
  for (const { kind, re } of RULES) {
    // A stand-in is not read again: its eight hex characters can all be digits starting with 0,
    // which the Finnish phone rule read as a phone number (`[email-[phone-…]]`).
    out = out.split(STAND_IN_IN_TEXT).map((part, i) => (i % 2 === 1 ? part : part.replace(re, m => {
      counts[kind] = (counts[kind] ?? 0) + 1;
      return replace(kind, m);
    }))).join('');
  }
  return out;
}

/**
 * What a value is read as, from the names of the fields it sits under. `name`: every text in it, at any
 * depth, is part of a name. `person`: a text (or a list of texts) is a name, and an object describes the
 * person. `described`: inside such an object, where only the parts of a name are names.
 */
type Reading = 'name' | 'person' | 'described' | null;

/** What the value of field `k` is read as, inside an object that is itself read as `outer`. */
function readingOf(k: string, outer: Reading): Reading {
  const f = fold(k);
  if (outer === 'name') return 'name';
  if (PERSON_FIELDS.has(f)) return 'person';
  if (NAME_FIELDS.has(f)) return 'name';
  if (outer === null) return null;
  return NAME_PARTS.has(f) ? 'name' : 'described';
}

/** A field left as it is. The label inside a name is the name as a form shows it, so it is no such field. */
const isStructural = (k: string, outer: Reading): boolean => STRUCTURAL_FIELDS.has(fold(k)) && !(outer === 'name' && fold(k) === 'label');

/** A text that is a name when it is read as one: not empty, and not a stand-in already. */
const namesSomebody = (v: string): boolean => !!v.trim() && !STAND_IN.test(v.trim());

const isPlainObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype;

/** The names in a value: the texts protectValue() replaces as names. */
function namesIn(v: unknown, reading: Reading = null): string[] {
  if (typeof v === 'string') return (reading === 'name' || reading === 'person') && namesSomebody(v) ? [v] : [];
  if (Array.isArray(v)) return v.flatMap(x => namesIn(x, reading));
  if (!isPlainObject(v)) return [];
  return Object.entries(v).flatMap(([k, x]) => (isStructural(k, reading) ? [] : namesIn(x, readingOf(k, reading))));
}

/** The shortest part of a name, cut by the edge of a text, that is replaced. */
const CUT_NAME_MIN = 2;

/**
 * The text with these names replaced where they stand as whole words, and at an edge where the text was
 * cut (`…`) also the part of a name that is left there.
 */
function withoutNames(text: string, names: readonly string[], replace: Replace, counts: Protected<unknown>['counts']): string {
  const known = [...new Set(names.map(n => n.replace(/\s+/g, ' ').trim()))].sort((a, b) => b.length - a.length);
  if (!known.length) return text;
  const literal = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s+');
  const whole = new RegExp(`(?<![\\p{L}\\p{N}])(?:${known.map(literal).join('|')})(?![\\p{L}\\p{N}])`, 'giu');
  const found = (m: string) => { counts.name = (counts.name ?? 0) + 1; return replace('name', m); };
  let out = text.split(STAND_IN_IN_TEXT).map((part, i) => (i % 2 === 1 ? part : part.replace(whole, found))).join('');
  const cut = (part: (n: string, len: number) => string, at: (p: string) => RegExp): void => {
    for (const n of known) {
      for (let len = n.length - 1; len >= CUT_NAME_MIN; len--) {
        const re = at(literal(part(n, len)));
        if (!re.test(out)) continue;
        out = out.replace(re, found);
        return;
      }
    }
  };
  if (out.startsWith('…')) cut((n, len) => n.slice(-len), p => new RegExp(`(?<=^…)${p}(?![\\p{L}\\p{N}])`, 'iu'));
  if (out.endsWith('…')) cut((n, len) => n.slice(0, len), p => new RegExp(`(?<![\\p{L}\\p{N}])${p}(?=…$)`, 'iu'));
  return out;
}

/** How protectValue() protects. */
export interface ProtectOptions {
  /** The drop mode: details removed instead of replaced. */
  drop?: boolean;
  /**
   * The record a text was taken out of (a search snippet). The text has lost the record's field names, so
   * the names the record holds are looked for in the text and replaced as they are in the record.
   */
  takenFrom?: unknown;
}

/**
 * The value with its details replaced (see the file header), and the counts. A string, an array and a
 * plain object are walked to any depth; anything else is returned as it is.
 *
 * `drop` (the drop mode): a detail in a text becomes `[removed <kind>]` and a name field is left out of
 * its record, so nothing in what goes links two records to one person; the key is not used.
 */
export function protectValue<T>(value: T, key: Buffer, container: string, opts: ProtectOptions = {}): Protected<T> {
  const counts: Protected<T>['counts'] = {};
  const replace: Replace = opts.drop ? kind => `[removed ${kind}]` : (kind, v) => standIn(kind, v, key, container);
  const known = opts.takenFrom === undefined ? [] : namesIn(opts.takenFrom);
  const walk = (v: unknown, reading: Reading): unknown => {
    if (typeof v === 'string') {
      if ((reading === 'name' || reading === 'person') && namesSomebody(v)) {
        counts.name = (counts.name ?? 0) + 1;
        return replace('name', v);
      }
      return withoutNames(protectText(v, replace, counts), known, replace, counts);
    }
    if (Array.isArray(v)) return v.map(x => walk(x, reading));
    if (isPlainObject(v)) {
      const o: Record<string, unknown> = {};
      for (const [k, x] of Object.entries(v)) {
        if (isStructural(k, reading)) { o[k] = x; continue; }
        const inside = readingOf(k, reading);
        // Drop leaves a person's name field out of the record altogether, an object or a list of names too.
        if (opts.drop && (inside === 'name' || (inside === 'person' && typeof x === 'string'))) {
          const names = namesIn(x, inside).length;
          if (names) { counts.name = (counts.name ?? 0) + names; continue; }
        }
        // A detail in a property NAME (a map keyed by e-mail address or identity code) is replaced or
        // removed as in a text; the value stays under the new name, and a name two fields would share
        // after a removal gets a number, so no value is lost (secaudit 2026-12, F-f8f6bcb3ef).
        let name = STAND_IN.test(k) ? k : protectText(k, replace, counts);
        for (let n = 2; name !== k && Object.prototype.hasOwnProperty.call(o, name); n++) name = `${protectText(k, replace, {})} ${n}`;
        o[name] = walk(x, inside);
      }
      return o;
    }
    return v;
  };
  return { value: walk(value, null) as T, counts };
}