/**
 * @file test/unit/extension-email-recipient-linear.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description ctx.email's one-recipient check (services/extension/internal/email.ts isSingleRecipient) reads a
 *   `to` of unclosed escaped quotes in linear time (secaudit 2026-12, portion 24, the rest of
 *   F-943ecf5717).
 *
 *   isSingleRecipient blanked the quoted display names with `/"(?:[^"\\]|\\.)*"/g`. A quote whose run
 *   never closes reads to the end of `to` before the next quote is tried, so a `to` of quote-backslash
 *   pairs cost the square of its length. The `to` is a string an extension script passes to the host
 *   (bounded only by the script's memory limit, 16 MB at least), and the check runs on the node's event
 *   loop. The bound is the thread CPU time (test/helpers/thread-cpu.ts). FIRST FAIL: 128 kB took
 *   seconds before the change (the step: the first `it`).
 * @usage cd aimeat && pnpm exec vitest run test/unit/extension-email-recipient-linear.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-17 — Initial (secaudit 2026-12, portion 24).
 */
import { describe, expect, it } from 'vitest';
import { isSingleRecipient } from '../../src/services/extension/internal/email.js';
import { cpuMs } from '../helpers/thread-cpu.js';

const KB = 1024;
const CEILING_MS = 200;
const rep = (unit: string, bytes: number): string => unit.repeat(Math.ceil(bytes / unit.length)).slice(0, bytes);

describe('isSingleRecipient reads a `to` of unclosed escaped quotes in linear time', () => {
  it('128 kB of quote-backslash pairs', () => {
    const to = rep('"\\', 128 * KB);
    let answer: boolean | undefined;
    const ms = cpuMs(() => { answer = isSingleRecipient(to); });
    expect(answer).toBe(false);
    expect(ms).toBeLessThan(CEILING_MS);
  }, 120_000);

  it('128 kB of quote-backslash pairs around one address', () => {
    const to = `alice@example.test ${rep('"\\', 128 * KB)}`;
    const ms = cpuMs(() => isSingleRecipient(to));
    expect(ms).toBeLessThan(CEILING_MS);
  }, 120_000);
});

/** The pattern the one-pass reader replaces, kept as the reference it must agree with. */
const OLD = /"(?:[^"\\]|\\.)*"/g;
const oldAnswer = (to: string): string => to.replace(OLD, '""');

describe('the one-recipient check still reads a recipient as before', () => {
  it('one address, a quoted display name with a comma, a list', () => {
    expect(isSingleRecipient('alice@example.test')).toBe(true);
    expect(isSingleRecipient('"Smith, Alice" <alice@example.test>')).toBe(true);
    expect(isSingleRecipient('"Al\\"ice" <alice@example.test>')).toBe(true);
    expect(isSingleRecipient('alice@example.test, bob@example.test')).toBe(false);
    expect(isSingleRecipient('"unclosed <alice@example.test>, bob@example.test')).toBe(false);
  });

  it('the blanking agrees with the old pattern on 20 000 random strings', async () => {
    const { blankQuotedRuns } = await import('../../src/utils/quoted-runs.js');
    const alphabet = ['"', '\\', '\n', '\r', ' ', 'a', ',', '@'];
    let seed = 4242;
    const next = (): number => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed; };
    for (let k = 0; k < 20_000; k++) {
      const len = next() % 24;
      let s = '';
      for (let j = 0; j < len; j++) s += alphabet[next() % alphabet.length];
      expect(blankQuotedRuns(s, { '"': false }), JSON.stringify(s)).toBe(oldAnswer(s));
    }
  });
});
