/**
 * @file src/utils/email-validator.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The one email-shape check the node uses. Five files carried their own copy of
 *   `/^[^\s@]+@[^\s@]+\.[^\s@]+$/` (contacts, invitations, login-identifier, recovery, attach-email,
 *   outbound), and CodeQL flagged the regex as polynomial-ReDoS: a long value with many dots can
 *   drive the domain part into O(n²) backtracking. The fix is the same everywhere, so it lives once:
 *   reject anything past the RFC 5321 maximum of 254 characters BEFORE the regex runs, which bounds
 *   the backtracking to a trivial constant, and expose it as a named function so the rule cannot
 *   drift back into six copies (one capability, one implementation).
 * @structure isValidEmail(value) — trims, length-caps, then shape-checks. EMAIL_MAX_LENGTH.
 * @usage import { isValidEmail } from '../utils/email-validator.js';
 * @version-history
 *   v1.1.0 — 2026-12-22 — Refuses address header syntax (comma, semicolon, brackets, quotes, control
 *     characters), which nodemailer reads as another recipient. Five more files use this check.
 *   v1.0.0 — 2026-08-23 — Consolidated from six inline copies (CodeQL js/polynomial-redos, AI-triage).
 */

/** RFC 5321: the maximum length of an email address (local + "@" + domain). */
export const EMAIL_MAX_LENGTH = 254;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * What an address header gives a meaning of its own: a list or group separator, a comment, a quoted
 * string, an angle address, an escape, and invisible control and format characters.
 */
const HEADER_SYNTAX_RE = /[\p{Cc}\p{Cf}<>()[\]",;:\\]/u;

/**
 * A light structural check that a string is one bare email address. NOT a deliverability guarantee —
 * the only authority on that is a verification round-trip. The length cap runs first so the regex can
 * never backtrack over an unbounded input. Header syntax is refused because the mail library parses
 * the string again: it sends `a@evil.example,b.company.com` to `a@evil.example`.
 */
export function isValidEmail(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > EMAIL_MAX_LENGTH) return false;
  return !HEADER_SYNTAX_RE.test(trimmed) && EMAIL_RE.test(trimmed);
}
