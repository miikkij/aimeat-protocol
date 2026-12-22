/**
 * @file codeql-hardening.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The pure helpers introduced to close the 2026-08-23 CodeQL findings: the shared,
 *   length-capped email validator (js/polynomial-redos) and the iterative depth guard used before
 *   schema validation (js/resource-exhaustion-from-deep-object-traversal). Each is tested at the
 *   boundary the finding was about — an over-length value and an over-deep value.
 * @usage cd aimeat && pnpm exec vitest run test/unit/codeql-hardening.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-22 — The email check refuses what nodemailer reads as another address.
 *   v1.0.1 — 2026-12-14 — The time bound reads the thread's CPU time (test/helpers/thread-cpu.ts), not
 *     the wall clock: under the parallel unit run the wall clock counted waiting for a core.
 *   v1.0.0 — 2026-08-23 — Initial.
 */
import { describe, it, expect } from 'vitest';
import addressparser from 'nodemailer/lib/addressparser';
import { isValidEmail, EMAIL_MAX_LENGTH } from '../../src/utils/email-validator.js';
import { exceedsMaxDepth } from '../../src/services/schema-validator.js';
import { threadCpuMs } from '../helpers/thread-cpu.js';

describe('isValidEmail', () => {
  it('accepts an ordinary address', () => {
    expect(isValidEmail('alice@example.com')).toBe(true);
  });
  it('trims before checking', () => {
    expect(isValidEmail('  bob@example.org  ')).toBe(true);
  });
  it('rejects a non-string', () => {
    expect(isValidEmail(undefined)).toBe(false);
    expect(isValidEmail(['a@b.c'])).toBe(false);
  });
  it('rejects an empty or shapeless value', () => {
    expect(isValidEmail('')).toBe(false);
    expect(isValidEmail('not-an-email')).toBe(false);
    expect(isValidEmail('a@b')).toBe(false);
  });
  it('rejects a value the mail library would read as another address', () => {
    for (const value of [
      'a@evil.example,b.company.com', 'a@evil.example;b.company.com', '<a@evil.example>.company.com',
      'a@evil.example<>x.company.com', 'a@evil.example"".company.com', 'a@evil.example(x).company.com',
      'a@evil.example\u0001.company.com', 'a@evil.example\u200b.company.com', 'group:a@evil.example',
      'a@evil.example\\.company.com',
    ]) expect(isValidEmail(value), JSON.stringify(value)).toBe(false);
  });
  it('accepts what the mail library reads as the same one address', () => {
    for (const value of ['alice@example.com', 'first.last+tag@sub.example.co', "o'neil@example.org", 'maija.mäkinen@esimerkki.example', 'a_b-c=d@example.io']) {
      expect(isValidEmail(value), value).toBe(true);
      expect(addressparser(value, { flatten: true })).toEqual([{ address: value, name: '' }]);
    }
  });
  it('rejects anything past the RFC length cap BEFORE the regex can backtrack', () => {
    // The ReDoS payload shape: a long local part with no valid domain. The length cap short-circuits
    // it; this must return fast and false rather than chew through the regex.
    const huge = 'a'.repeat(EMAIL_MAX_LENGTH + 100) + '@';
    const started = threadCpuMs();
    expect(isValidEmail(huge)).toBe(false);
    expect(threadCpuMs() - started).toBeLessThan(50);
  });
});

describe('exceedsMaxDepth', () => {
  it('is false for shallow values', () => {
    expect(exceedsMaxDepth({ a: { b: { c: 1 } } }, 64)).toBe(false);
    expect(exceedsMaxDepth([1, [2, [3]]], 64)).toBe(false);
    expect(exceedsMaxDepth('scalar', 64)).toBe(false);
    expect(exceedsMaxDepth(null, 64)).toBe(false);
  });
  it('is true past the limit, without itself recursing (deep input does not overflow the check)', () => {
    // Build a 5000-deep nested object iteratively — deeper than any real record, and deep enough that
    // a recursive checker would overflow. The iterative check must simply return true.
    let deep: unknown = 0;
    for (let i = 0; i < 5000; i++) deep = { next: deep };
    expect(exceedsMaxDepth(deep, 64)).toBe(true);
  });
});
