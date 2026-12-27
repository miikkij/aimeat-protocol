/**
 * @file src/services/decide/scrub.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The decide scrubber (TARGET-080, Module A): takes personal data out of everything the
 *   node sends to the decision model and lets the node put the real values back afterwards.
 *   Deterministic, no model call, no I/O.
 *
 *   ONE SCRUBBER PER DECISION. The state, the instructions and the choice option names are scrubbed
 *   by the same instance, so the same original always gets the same placeholder and a choice answer
 *   such as `[PERSON_1]` can be mapped back to the option the caller wrote. Names and e-mails match
 *   case-insensitively; the first spelling seen is what restore() puts back.
 *
 *   FIELD NAMES ARE EVIDENCE. Inside value(), a property called `name`, `email`, `phone`, `address`,
 *   `hetu`, `iban` (and their Finnish and snake/camel variants) has its whole string replaced even
 *   when no pattern would match it. Names found that way are learnt BEFORE any string is scrubbed,
 *   so a first name in `notes` that comes before the `name` field is still caught.
 * @structure
 *   - ScrubOptions, ScrubReport, Scrubber — the contract
 *   - hintClassForKey   — field-name hint table
 *   - createScrubber    — the stateful scrubber
 * @usage
 *   import { createScrubber } from './scrub.js';
 *   const sc = createScrubber({ knownNames: ['Aino Mäkelä'] });
 *   const state = sc.value(record);            // send this
 *   const option = sc.restore(answer.choice);  // real option name back
 * @version-history
 *   v1.2.0 — 2026-12-23 — Security review portion 42. The learnt values are looked up in one search built
 *     once, and a field name is scrubbed once (F-58894af79e). A number under a phone, IBAN or
 *     henkilötunnus field is replaced (F-497d01fdb9). Values below 64 levels are scrubbed, past 500 the
 *     state is refused, and two field names with one placeholder are told apart (F-c1ed4cfff2).
 *   v1.1.0 — 2026-09-29 — Object keys are scrubbed like values, and the report names the classes the
 *     owner allowed through (incident: a decision reported 0 removed while an address left).
 *   v1.0.0 — 2026-09-19 — TARGET-080 Module A, initial.
 */
import {
  PII_CLASSES, PLACEHOLDER_GLOBAL, PLACEHOLDER_SPLIT,
  buildLiterals, buildNameMatchers, scrubAddresses, scrubEmails, scrubHetus, scrubIbans, scrubLiterals,
  scrubNames, scrubPhones,
  type NameMatchers, type PiiClass, type Replacer,
} from './scrub-detect.js';
import type { KnownValues } from './internal/scrub-known.js';
import { DecideError } from '../decide-record/errors.js';

export { PII_CLASSES, type PiiClass };

/** What the caller knows and allows. */
export interface ScrubOptions {
  /** Person names known to the node (contacts, organism members, caller hints). Full names. */
  knownNames?: string[];
  /** Classes the owner allows to leave unscrubbed. Default none. */
  allow?: PiiClass[];
}

/** Distinct values replaced, per class, and their sum. `allowed` names the classes the owner let
 *  through unscrubbed, so "0 removed" is never read as "none found" when the owner allowed them. */
export interface ScrubReport { removed: Record<PiiClass, number>; total: number; allowed: PiiClass[] }

/** A scrubber bound to one decision. */
export interface Scrubber {
  /** Scrub one string. Same original value gives the same placeholder for the lifetime of this scrubber. */
  text(s: string): string;
  /** Deep-walk a JSON value: string values are scrubbed, keys kept, field-name hints replace whole values. */
  value<T>(v: T): T;
  /** Put originals back into a string. Unknown placeholders stay. */
  restore(s: string): string;
  /** Distinct values replaced so far. */
  report(): ScrubReport;
  /** placeholder to original, for restoring structured output (for example a choice key). */
  mapping(): ReadonlyMap<string, string>;
}

const PREFIX: Record<PiiClass, string> = {
  email: 'EMAIL', phone: 'PHONE', hetu: 'HETU', iban: 'IBAN', address: 'ADDRESS', person: 'PERSON',
};

const HINTS: ReadonlyArray<[PiiClass, ReadonlySet<string>]> = [
  // The sender and recipient fields of a message thread name a person whether or not the node knows
  // them: a DM or mail array is the commonest state an owner sends, and its `from` went out as-is.
  ['person', new Set(['name', 'fullname', 'firstname', 'lastname', 'contactname', 'person', 'nimi', 'etunimi', 'sukunimi',
    'from', 'sender', 'sendername', 'fromname', 'author', 'recipient', 'lähettäjä', 'lahettaja', 'vastaanottaja'])],
  ['email', new Set(['email', 'emailaddress', 'sähköposti', 'sahkoposti'])],
  ['phone', new Set(['phone', 'phonenumber', 'mobile', 'mobilephone', 'tel', 'telephone', 'puhelin', 'puhelinnumero', 'gsm'])],
  ['address', new Set(['address', 'streetaddress', 'street', 'osoite', 'katuosoite'])],
  ['hetu', new Set(['ssn', 'hetu', 'henkilotunnus', 'henkilötunnus', 'personalid'])],
  ['iban', new Set(['iban', 'accountnumber', 'tilinumero'])],
];

/** The class a property name marks its value as, or null. `_`, `-`, spaces and case are ignored. */
export function hintClassForKey(key: string): PiiClass | null {
  const k = key.replace(/[_\-\s]/g, '').toLowerCase();
  for (const [cls, set] of HINTS) if (set.has(k)) return cls;
  return null;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v) as unknown;
  return proto === Object.prototype || proto === null;
}

/** How deep a value may be nested. No record is, and a deeper one cannot be read to its end. */
const MAX_DEPTH = 500;
function checkDepth(depth: number): void {
  if (depth > MAX_DEPTH) {
    throw new DecideError('INVALID_REQUEST', 400,
      `The state is nested deeper than ${MAX_DEPTH} levels, so its personal data cannot be found and replaced. Send a flatter record.`);
  }
}

/** The classes whose value may be written as a number, of six digits or more: a smaller one is a count. */
const NUMBER_CLASSES: ReadonlySet<PiiClass> = new Set(['phone', 'hetu', 'iban']);
const isPersonalNumber = (cls: PiiClass, v: unknown): v is number =>
  typeof v === 'number' && Number.isInteger(v) && NUMBER_CLASSES.has(cls) && Math.abs(v) >= 100_000;

/** Stability key: names and e-mails case-insensitive, whitespace collapsed for all. */
function keyOf(cls: PiiClass, original: string): string {
  const s = original.trim().replace(/\s+/g, ' ');
  return `${cls}:${cls === 'person' || cls === 'email' || cls === 'address' ? s.toLowerCase() : s}`;
}

/** Create a scrubber. Its placeholders and mapping live as long as the instance. */
export function createScrubber(opts: ScrubOptions = {}): Scrubber {
  const allow = new Set<PiiClass>(opts.allow ?? []);
  const byKey = new Map<string, string>();
  const originals = new Map<string, string>();
  const counters = Object.fromEntries(PII_CLASSES.map((c) => [c, 0])) as Record<PiiClass, number>;
  const names = new Set<string>();
  const literals = Object.fromEntries(PII_CLASSES.map((c) => [c, new Set<string>()])) as Record<PiiClass, Set<string>>;
  let matchers: NameMatchers | null = null;
  // Built from `literals` at the first string after learn(), and kept for every string and field name.
  let literalSearch: Partial<Record<PiiClass, KnownValues | null>> = {};
  const scrubbedKeys = new Map<string, string>();

  const addName = (n: string): void => {
    const t = n.trim();
    if (t.length >= 2 && !names.has(t)) { names.add(t); matchers = null; }
  };
  for (const n of opts.knownNames ?? []) addName(n);

  const placeholderFor = (cls: PiiClass, original: string): string => {
    const key = keyOf(cls, original);
    const hit = byKey.get(key);
    if (hit) return hit;
    counters[cls] += 1;
    const ph = `[${PREFIX[cls]}_${counters[cls]}]`;
    byKey.set(key, ph);
    originals.set(ph, original);
    return ph;
  };

  /** Apply one pass to the parts of `s` that are not placeholders already. */
  const outside = (s: string, pass: (seg: string) => string): string =>
    s.split(PLACEHOLDER_SPLIT).map((seg, i) => (i % 2 === 1 || !seg ? seg : pass(seg))).join('');

  const run = (s: string): string => {
    let out = s;
    const stage = (cls: PiiClass, fn: (seg: string, rep: Replacer) => string): void => {
      if (allow.has(cls)) return;
      const rep: Replacer = (o) => placeholderFor(cls, o);
      if (literals[cls].size) {
        const known = literalSearch[cls] ??= buildLiterals(literals[cls]);
        out = outside(out, (seg) => scrubLiterals(seg, rep, known));
      }
      out = outside(out, (seg) => fn(seg, rep));
    };
    stage('email', scrubEmails);
    stage('iban', scrubIbans);
    stage('hetu', scrubHetus);
    stage('phone', scrubPhones);
    stage('address', scrubAddresses);
    if (!allow.has('person') && names.size) {
      matchers ??= buildNameMatchers(names);
      const m = matchers;
      const rep: Replacer = (o) => placeholderFor('person', o);
      out = outside(out, (seg) => scrubNames(seg, rep, m, 'full'));
      out = outside(out, (seg) => scrubNames(seg, rep, m, 'token'));
    }
    return out;
  };

  /** First pass: learn names and literal values from field-name hints. */
  const learn = (v: unknown, depth: number): void => {
    checkDepth(depth);
    if (Array.isArray(v)) { for (const x of v) learn(x, depth + 1); return; }
    if (!isPlainObject(v)) return;
    for (const [k, x] of Object.entries(v)) {
      const cls = hintClassForKey(k);
      if (cls && !allow.has(cls)) {
        for (const y of Array.isArray(x) ? x : [x]) {
          const s = typeof y === 'string' ? y : isPersonalNumber(cls, y) ? String(y) : '';
          if (!s.trim()) continue;
          if (cls === 'person') addName(s);
          else literals[cls].add(s.trim());
        }
      }
      learn(x, depth + 1);
    }
  };

  const walk = (v: unknown, hint: PiiClass | null, depth: number): unknown => {
    if (typeof v === 'string') {
      if (hint && v.trim()) return placeholderFor(hint, v.trim());
      return run(v);
    }
    // A phone or an account number may be stored as a number. A small one is a count, and stays.
    if (hint && isPersonalNumber(hint, v)) return placeholderFor(hint, String(v));
    checkDepth(depth);
    if (Array.isArray(v)) return v.map((x) => walk(x, hint, depth + 1));
    if (!isPlainObject(v)) return v;
    const out: Record<string, unknown> = {};
    const taken = new Map<string, number>();
    for (const [k, x] of Object.entries(v)) {
      const cls = hintClassForKey(k);
      // A key is text that leaves too: an object keyed by e-mail address or by name sent its keys
      // out unscrubbed until 2026-09-29. A second key with the same placeholder (one address in two
      // spellings) gets a number after it, so both values stay and neither key goes out as written.
      const sk = keyText(k);
      let name = sk;
      for (let n = (taken.get(sk) ?? 1) + 1; Object.hasOwn(out, name); n++) { name = `${sk} (${n})`; taken.set(sk, n); }
      out[name] = walk(x, cls && !allow.has(cls) ? cls : null, depth + 1);
    }
    return out;
  };

  /** A field name scrubbed; the same names repeat in every row of a list, so each is scrubbed once. */
  const keyText = (k: string): string => {
    let out = scrubbedKeys.get(k);
    if (out === undefined) { out = run(k); scrubbedKeys.set(k, out); }
    return out;
  };

  return {
    text: (s) => run(s),
    value: <T>(v: T): T => {
      learn(v, 0);
      literalSearch = {};
      scrubbedKeys.clear();
      return walk(v, null, 0) as T;
    },
    restore: (s) => s.replace(PLACEHOLDER_GLOBAL, (ph) => originals.get(ph) ?? ph),
    report: () => {
      const removed = { ...counters };
      return { removed, total: PII_CLASSES.reduce((n, c) => n + removed[c], 0), allowed: [...allow] };
    },
    mapping: () => new Map(originals),
  };
}
