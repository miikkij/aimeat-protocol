/**
 * @file src/services/content-record/internal/risk-secrets.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The `secret` kind of the content risk rules: a password, an API key, a token or a
 *   private key written in clear text. risk-rules.ts runs these patterns with the other kinds, and
 *   this module also hides the secret's value wherever a mark repeats words of the content (the
 *   excerpt, the phrase a person accepts, the mark's fingerprint), so a mark never copies a secret
 *   into another answer.
 *
 *   TWO SHAPES. A vendor's key format needs no label (a PEM private key header, AKIA…, ghp_…, xox…,
 *   sk_live_…, whsec_…, sk-…, AIza…, a JWT, a URL with a password in it). A value of any shape
 *   needs a label before it: `password: …`, `salasana = …`, `"api_key": "…"`, `Bearer …`, or
 *   `the password is …` in prose.
 *
 *   NO MARK FOR WORDS ABOUT PASSWORDS. A labelled value counts only when it looks like a secret
 *   (looksLikeSecretValue): at least six characters, letters with a digit or a symbol (or a long
 *   mixed-case run), and no placeholder (`<password>`, `${DB_PASSWORD}`, `***`, `your-password`,
 *   an environment variable name, a password manager's name). "The password must be at least 12
 *   characters", "salasana: vaihdettu" and "password: required" stay unmarked
 *   (test/unit/content-risk-secrets.test.ts).
 *
 *   SAFE PATTERNS. Every pattern is in risk-rules.ts RULE_PATTERNS, so the unit test runs
 *   classification/regex-safety.ts unsafeRegexReason on each, as on the other kinds. The shapes
 *   follow utils/redact-credentials.ts, which redacts the same vendor prefixes from the node log.
 *
 *   LINEAR IN PRACTICE TOO. These rules run in the node's own thread on every item from outside, so
 *   the time follows the length of the text whatever it says. A shape whose expression starts again at
 *   every partial match has its own search instead (`find`): the JWT, which begins inside its own
 *   characters. test/unit/content-risk-linear.test.ts holds the time and the equal result.
 *
 *   A PRIVATE KEY'S SECRET IS ITS BODY. The mark is on the header line, and what is hidden reaches to
 *   the END line, or to the last base64 word when the text has none (privateKeySpans).
 * @structure SecretRule · RuleMatch · SECRET_RULES · looksLikeSecretValue · ruleMatches ·
 *   secretValueSpans · maskSecretValues · maskedSlice
 * @usage import { SECRET_RULES, maskedSlice } from './risk-secrets.js';
 * @version-history
 *   v1.1.0 — 2026-12-23 — Security review portion 41: the JWT search and the punctuation strip take
 *     time by the length of the text alone; a private key is hidden to its end line, and a slice in the
 *     middle of a long secret hides it.
 *   v1.0.0 — 2026-12-15 — Initial (wish-alusta-salasanat-sis-lt-riskiin-arkistolaskuri-ja-organismin, item 1).
 */
import type { RiskKind } from '../../content-risk/risk-types.js';

/** A boundary that also works before and after a letter outside ASCII, as in risk-rules.ts. */
const B = '(?<![\\p{L}\\p{N}_])';
const E = '(?![\\p{L}\\p{N}_])';

/** One pattern of the kind. `value: true`: capture group 1 is the value and ends the match. */
export interface SecretRule {
  kind: RiskKind; id: string; source: string; flags?: string;
  keep?: (m: RuleMatch, text: string) => boolean;
  value?: true;
  /** The same matches as `source` finds, searched by hand where the expression is slow on a hostile text. */
  find?: (text: string) => Iterable<RuleMatch>;
}

/** One match of a rule: the words (0), the first group when the pattern has one (1), and the place. */
export interface RuleMatch { index: number; 0: string; 1?: string }

/** The words a labelled secret follows: English, Finnish, Spanish, and the usual key names. */
const LABEL = '(?:password|passwd|passphrase|passcode|pwd|salasana|tunnussana|contraseña|api[_ -]?key|apikey|secret[_ -]?key|client[_ -]?secret|access[_ -]?token|auth[_ -]?token|refresh[_ -]?token|private[_ -]?key|token|secret)';
/** The value after a label: one run of characters with no space, quote or angle bracket. */
const VALUE = '([^\\s"\'`<>]{6,200})';
/**
 * Up to two words between the label and its colon: `password for root:`, `salasana tuotantoon:`.
 * Spelled as two optional groups: the safety check reads `\p{L}` as any character, so `(?:…){0,2}`
 * reads to it as a repeat inside a repeat.
 */
const WORD = '(?:[ \\t][\\p{L}\\p{N}@._-]{1,40})?';
const QUALIFIER = `${WORD}${WORD}`;

const PLACEHOLDER = /^(?:<.*>|\{.*\}|\[.*\]|\$|%[A-Z_]+%)|\*{3}|x{4}|\.{3}|•|example|placeholder|redacted|hidden|changeme|your[-_]?(?:pass|key|token|secret)|process\.env|getenv|env\.|1password|bitwarden|keepass|lastpass|vault/iu;
const STRONG_SYMBOL = /[!#$%&()*+,/:;=?@[\]^{|}~£€§¤\\]/u;

/**
 * Does this look like a secret rather than a word? The value as the label rule caught it, with
 * trailing sentence punctuation taken off.
 */
export function looksLikeSecretValue(raw: string, minLength = 6): boolean {
  // A loop, not /[.,;)\]}]+$/: that expression starts again at every mark of a long run of them.
  let last = raw.length;
  while (last > 0 && '.,;)]}'.includes(raw[last - 1]!)) last -= 1;
  const v = raw.slice(0, last);
  if (v.length < minLength || v.length > 200) return false;
  if (PLACEHOLDER.test(v)) return false;
  if (/^https?:\/\//iu.test(v) || /^[/~]/u.test(v)) return false;
  // An environment variable's name (DB_PASSWORD_2) names where a secret is, not the secret.
  if (/^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/u.test(v)) return false;
  const letter = /\p{L}/u.test(v);
  const digit = /\p{N}/u.test(v);
  if (letter && (digit || STRONG_SYMBOL.test(v))) return true;
  return v.length >= 20 && /\p{Lu}/u.test(v) && /\p{Ll}/u.test(v);
}

const valueKeep = (minLength = 6) => (m: RuleMatch): boolean => looksLikeSecretValue(m[1] ?? '', minLength);
/** A key-shaped run counts only with a digit in it: `sk-learn-and-other-words` is not a key. */
const hasDigit = (m: RuleMatch): boolean => /\d/u.test(m[0]);

/** Is the UTF-16 unit at `i` one of A-Z a-z 0-9 _ - ? False outside the text. */
function isTokenChar(text: string, i: number): boolean {
  const c = text.charCodeAt(i);
  return (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || c === 45;
}

/** Does a word end just before `i`, as the boundary B reads it? */
function wordStartsAt(text: string, i: number): boolean {
  if (i === 0) return true;
  const low = text.charCodeAt(i - 1);
  const ch = low >= 0xDC00 && low <= 0xDFFF && i > 1 ? String.fromCodePoint(text.codePointAt(i - 2)!) : text[i - 1]!;
  return !/[\p{L}\p{N}_]/u.test(ch);
}

/**
 * The matches of the `jwt` rule. The expression begins again at every `eyJ` of one long run and reads up
 * to 2000 characters each time; here each `.eyJ` is looked at once, its header part backwards and its
 * other two parts forwards, and no part is read twice because a dot ends each of them.
 */
function* findJwt(text: string): Generator<RuleMatch> {
  let from = 0;
  for (let dot = text.indexOf('.eyJ'); dot >= 0; dot = text.indexOf('.eyJ', dot + 1)) {
    let head = dot;
    while (head > from && dot - head < 2003 && isTokenChar(text, head - 1)) head -= 1;
    let start = text.indexOf('eyJ', head);
    // The first `eyJ` of the run that begins a word and leaves 8 characters or more before the dot.
    while (start >= 0 && start + 11 <= dot && !wordStartsAt(text, start)) start = text.indexOf('eyJ', start + 1);
    if (start < 0 || start + 11 > dot) continue;
    let mid = dot + 4;
    while (mid - dot - 4 <= 4000 && isTokenChar(text, mid)) mid += 1;
    if (mid - dot - 4 < 8 || mid - dot - 4 > 4000 || text[mid] !== '.') continue;
    let end = mid + 1;
    while (end - mid - 1 < 1000 && isTokenChar(text, end)) end += 1;
    if (end - mid - 1 < 16) continue;
    yield { index: start, 0: text.slice(start, end) };
    from = end;
    dot = end - 1;
  }
}

export const SECRET_RULES: readonly SecretRule[] = [
  { kind: 'secret', id: 'private-key', flags: 'gu',
    source: '-----BEGIN [A-Z ]{0,20}PRIVATE KEY(?: BLOCK)?-----' },
  { kind: 'secret', id: 'aws-access-key', flags: 'gu',
    source: `${B}(?:AKIA|ASIA)[0-9A-Z]{16}${E}` },
  { kind: 'secret', id: 'github-token', flags: 'gu',
    source: `${B}(?:gh[pousr]_[A-Za-z0-9]{36,255}|github_pat_[A-Za-z0-9_]{50,255})${E}` },
  { kind: 'secret', id: 'slack-token', flags: 'gu',
    source: `${B}xox[abprs]-[A-Za-z0-9-]{10,250}`, keep: hasDigit },
  { kind: 'secret', id: 'stripe-key', flags: 'gu',
    source: `${B}(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,250}${E}` },
  { kind: 'secret', id: 'webhook-secret', flags: 'gu',
    source: `${B}whsec_[A-Za-z0-9]{20,250}${E}` },
  { kind: 'secret', id: 'ai-api-key', flags: 'gu',
    source: `${B}sk-[A-Za-z0-9_-]{24,250}`, keep: hasDigit },
  { kind: 'secret', id: 'google-api-key', flags: 'gu',
    source: `${B}AIza[0-9A-Za-z_-]{35}${E}` },
  { kind: 'secret', id: 'jwt', flags: 'gu', find: findJwt,
    source: `${B}eyJ[A-Za-z0-9_-]{8,2000}\\.eyJ[A-Za-z0-9_-]{8,4000}\\.[A-Za-z0-9_-]{16,1000}` },
  { kind: 'secret', id: 'url-password', value: true,
    source: `${B}[a-z][a-z0-9+.-]{1,20}:\\/\\/[^\\s:/@]{1,100}:([^\\s/@]{3,200})(?=@[^\\s/@])`,
    keep: (m) => !PLACEHOLDER.test(m[1] ?? '') },
  { kind: 'secret', id: 'bearer', value: true,
    source: `${B}bearer[ \\t]{1,4}([A-Za-z0-9._~+/-]{20,2000}=*)`, keep: valueKeep(20) },
  { kind: 'secret', id: 'labelled', value: true,
    source: `${B}[\\p{L}\\p{N}_-]{0,30}?${LABEL}["']?${QUALIFIER}["']?[ \\t]{0,4}(?:[:=]|=>|->)[ \\t]{0,4}["'\`]?${VALUE}`,
    keep: valueKeep() },
  { kind: 'secret', id: 'labelled-prose', value: true,
    source: `${B}${LABEL}[ \\t]{1,4}(?:is|was|on|oli|es|era)[ \\t]{1,4}["'\`]?${VALUE}`,
    keep: valueKeep(8) },
];

/** The kept matches of one rule in a text, by its own search or by its expression. */
export function* ruleMatches(
  rule: Pick<SecretRule, 'keep' | 'find'> & { re: RegExp }, text: string,
): Generator<RuleMatch> {
  rule.re.lastIndex = 0;
  for (const m of rule.find ? rule.find(text) : text.matchAll(rule.re)) if (!rule.keep || rule.keep(m, text)) yield m;
}

const COMPILED = SECRET_RULES.map((r) => ({ ...r, re: new RegExp(r.source, r.flags ?? 'giu') }));

/** The most characters a private key takes from its header line: an RSA key of 16384 bits has 12 700. */
const MAX_KEY_CHARS = 20_000;
const KEY_HEADER = COMPILED.find((r) => r.id === 'private-key')!;

/** Where the body of a key without an END line stops: after its last word of base64. */
function keyBodyEnd(text: string, from: number): number {
  const stop = Math.min(text.length, from + MAX_KEY_CHARS);
  let end = from;
  let at = from;
  while (at < stop) {
    // Between the words: white space, and a line break written as the two characters \n or \r.
    const c = text[at]!;
    if (c <= ' ') { at += 1; continue; }
    if (c === '\\' && (text[at + 1] === 'n' || text[at + 1] === 'r')) { at += 2; continue; }
    let e = at;
    while (e < stop && text[e]! > ' ' && text[e] !== '\\') e += 1;
    const word = text.slice(at, e);
    // A short word of letters alone is prose, not a line of a key.
    const base64 = /^[A-Za-z0-9+/]+={0,2}$/u.test(word) && (word.length >= 16 || /[0-9+/=]/u.test(word));
    // The header fields of an encrypted key (`Proc-Type: 4,ENCRYPTED`) stand before its body.
    if (!base64 && !/^(?:Proc-Type:|DEK-Info:|4,ENCRYPTED|[A-Z0-9-]{3,20},[0-9A-Fa-f]{8,64})$/u.test(word)) break;
    end = e; at = e;
  }
  return end;
}

/** Each private key in a text, its header line to its END line (or to the end of its body). */
function privateKeySpans(text: string): Array<[number, number]> {
  const spans: Array<[number, number]> = [];
  let close = -1;
  let after = 0;
  for (const m of ruleMatches(KEY_HEADER, text)) {
    if (m.index < after) continue;
    const body = m.index + m[0].length;
    if (close !== Infinity && close < body) { close = text.indexOf('-----END ', body); if (close < 0) close = Infinity; }
    const next = text.indexOf('-----BEGIN ', body);
    const closed = close - body <= MAX_KEY_CHARS && (next < 0 || next > close);
    const tail = closed ? text.indexOf('-----', close + 9) : -1;
    after = closed ? (tail >= 0 && tail - close <= 60 ? tail + 5 : close + 9) : keyBodyEnd(text, body);
    spans.push([m.index, after]);
  }
  return spans;
}

/** Where each secret's value is in a text: [start, end) of the value alone, in reading order. */
export function secretValueSpans(text: string): Array<[number, number]> {
  const spans: Array<[number, number]> = privateKeySpans(text);
  for (const r of COMPILED) {
    if (r === KEY_HEADER) continue;
    for (const m of ruleMatches(r, text)) {
      const end = m.index + m[0].length;
      spans.push(r.value && m[1] ? [end - m[1].length, end] : [m.index, end]);
    }
  }
  return spans.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
}

const HIDDEN = '[secret hidden]';
/** The longest secret of the other rules, the JWT: 2003 + 4004 + 1002 characters. */
const MAX_TOKEN_CHARS = 7_100;

/** The text with every secret's value written as `[secret hidden]`; `withLength` adds the value's length. */
export function maskSecretValues(text: string, withLength = false): string {
  let out = '';
  let at = 0;
  for (const [s, e] of secretValueSpans(text)) {
    if (e <= at) continue;
    out += text.slice(at, Math.max(at, s)) + (withLength ? `[secret hidden:${e - Math.max(at, s)}]` : HIDDEN);
    at = e;
  }
  return out + text.slice(at);
}

/**
 * text.slice(from, to) with each secret's value in it written as `[secret hidden]`. The secrets are
 * found in a wider stretch around the slice, so a label just before the slice still hides its value, and
 * a slice from the middle of a long token or of a private key's body is hidden too.
 */
export function maskedSlice(text: string, from: number, to: number): string {
  // To the ends of the words the slice cuts, then a label's length more on each side.
  let lo = Math.max(0, from);
  while (lo > 0 && from - lo < MAX_TOKEN_CHARS && text[lo - 1]! > ' ') lo -= 1;
  let hi = Math.min(text.length, to);
  while (hi < text.length && hi - to < MAX_TOKEN_CHARS && text[hi]! > ' ') hi += 1;
  lo = Math.max(0, lo - 240);
  hi = Math.min(text.length, hi + 240);
  const spans = secretValueSpans(text.slice(lo, hi)).map(([s, e]): [number, number] => [s + lo, e + lo]);
  const keyFrom = Math.max(0, from - MAX_KEY_CHARS);
  if (keyFrom < lo && text.slice(keyFrom, lo).includes('PRIVATE KEY')) {
    spans.push(...privateKeySpans(text.slice(keyFrom, hi)).map(([s, e]): [number, number] => [s + keyFrom, e + keyFrom]));
    spans.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  }
  let out = '';
  let at = from;
  for (const [s0, e0] of spans) {
    const s = Math.max(s0, at);
    const e = Math.min(e0, to);
    if (e <= s) continue;
    out += text.slice(at, s) + HIDDEN;
    at = e;
  }
  return out + text.slice(at, to);
}
