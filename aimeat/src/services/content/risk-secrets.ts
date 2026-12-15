/**
 * @file src/services/content/risk-secrets.ts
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
 * @structure SecretRule · SECRET_RULES · looksLikeSecretValue · secretValueSpans · maskSecretValues · maskedSlice
 * @usage import { SECRET_RULES, maskedSlice } from './risk-secrets.js';
 * @version-history
 *   v1.0.0 — 2026-12-15 — Initial (wish-alusta-salasanat-sis-lt-riskiin-arkistolaskuri-ja-organismin, item 1).
 */
import type { RiskKind } from './risk-types.js';

/** A boundary that also works before and after a letter outside ASCII, as in risk-rules.ts. */
const B = '(?<![\\p{L}\\p{N}_])';
const E = '(?![\\p{L}\\p{N}_])';

/** One pattern of the kind. `value: true`: capture group 1 is the value and ends the match. */
export interface SecretRule {
  kind: RiskKind; id: string; source: string; flags?: string;
  keep?: (m: RegExpExecArray, text: string) => boolean;
  value?: true;
}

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
  const v = raw.replace(/[.,;)\]}]+$/u, '');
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

const valueKeep = (minLength = 6) => (m: RegExpExecArray): boolean => looksLikeSecretValue(m[1] ?? '', minLength);
/** A key-shaped run counts only with a digit in it: `sk-learn-and-other-words` is not a key. */
const hasDigit = (m: RegExpExecArray): boolean => /\d/u.test(m[0]);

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
  { kind: 'secret', id: 'jwt', flags: 'gu',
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

const COMPILED = SECRET_RULES.map((r) => ({ ...r, re: new RegExp(r.source, r.flags ?? 'giu') }));

/** Where each secret's value is in a text: [start, end) of the value alone, in reading order. */
export function secretValueSpans(text: string): Array<[number, number]> {
  const spans: Array<[number, number]> = [];
  for (const r of COMPILED) {
    r.re.lastIndex = 0;
    for (const m of text.matchAll(r.re)) {
      if (r.keep && !r.keep(m, text)) continue;
      const end = m.index + m[0].length;
      spans.push(r.value && m[1] ? [end - m[1].length, end] : [m.index, end]);
    }
  }
  return spans.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
}

const HIDDEN = '[secret hidden]';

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
 * found in a wider stretch around the slice, so a label just before the slice still hides its value.
 */
export function maskedSlice(text: string, from: number, to: number): string {
  const lo = Math.max(0, from - 240);
  const hi = Math.min(text.length, to + 240);
  let out = '';
  let at = from;
  for (const [s0, e0] of secretValueSpans(text.slice(lo, hi))) {
    const s = Math.max(s0 + lo, at);
    const e = Math.min(e0 + lo, to);
    if (e <= s) continue;
    out += text.slice(at, s) + HIDDEN;
    at = e;
  }
  return out + text.slice(at, to);
}
