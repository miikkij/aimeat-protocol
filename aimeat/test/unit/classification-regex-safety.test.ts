/**
 * @file test/unit/classification-regex-safety.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The detection rules cannot stop the node (TARGET-082 review, ReDoS): the static
 *   check refuses a repeat inside a repeat, overlapping alternatives under a repeat and two
 *   overlapping repeats side by side, and accepts the default rules; a match with a time limit
 *   stops a catastrophic pattern; matchRules does not run a refused pattern, finishes the default
 *   policy on a long base64-like value in well under a second, and skips a rule whose label was
 *   retired.
 * @version-history
 *   v1.1.3 — 2026-12-14 — The slow-rule case writes until the scope is deferred instead of exactly thirty
 *     times: on a fast machine thirty writes left budget, and the next write used the remainder.
 *   v1.1.2 — 2026-12-14 — The time bounds read the thread's CPU time (test/helpers/thread-cpu.ts), not the
 *     wall clock: under the parallel unit run the wall clock counted waiting for a core.
 *   v1.1.1 — 2026-10-21 — The two control patterns get a 1000 ms budget; at 20 ms they timed out under
 *     the gate's parallel unit run and failed it twice. The catastrophic case keeps 20 ms.
 *   v1.1.0 — 2026-09-30 — One scope's slow rules stop costing the node once the scope has used its
 *     minute of regex time (TARGET-082 second review, S4).
 *   v1.0.0 — 2026-09-29 — Initial (TARGET-082 review).
 */
import { describe, it, expect } from 'vitest';
import { unsafeRegexReason, testWithin } from '../../src/services/classification/regex-safety.js';
import { matchRules, runRules, REGEX_TEXT, resetRegexBudgets } from '../../src/services/classification/detect.js';
import { defaultPolicy } from '../../src/services/classification/defaults.js';
import { memoryTarget } from '../../src/services/classification/labels.js';
import { threadCpuMs } from '../helpers/thread-cpu.js';

const t =(key: string) => memoryTarget('alice@n', key);

describe('the regex safety check', () => {
  it.each([
    '(a+)+', '(a*)*', '(a|a)+', '(\\w|\\d)+', '(\\w+\\s?)*', '(a|)+', '(?:a+){2,}', '((ab)*)+',
    '(x+x+)+y', '^(([a-z])+.)+[A-Z]([a-z])+$', '(.*a){12}', '\\d+\\d+', '.*.*', '\\w+\\s*\\w+',
  ])('refuses %s', pattern => {
    expect(unsafeRegexReason(pattern)).toMatch(/time/);
  });

  it.each([
    '\\bFI\\d{16}\\b', '(?:\\.[a-z0-9-]+)*', '(a|b)+', '(?:foo|bar)+', 'a.*b.*c', '(?:, ?\\w+)*',
    '(?: [A-Z0-9]{4}){3,7}', '[]a]', 'x+',
  ])('accepts %s', pattern => {
    expect(unsafeRegexReason(pattern)).toBeNull();
  });

  it('accepts every default rule, and refuses a flag the policy does not allow', () => {
    for (const r of defaultPolicy().rules) if (r.kind === 'regex') expect(unsafeRegexReason(r.pattern, r.flags), r.id).toBeNull();
    expect(unsafeRegexReason('abc', 'g')).toMatch(/flag/);
    expect(unsafeRegexReason('(')).toMatch(/not a valid/);
  });

  it('stops a catastrophic match at its time limit', () => {
    // Thread CPU time, not the wall clock: waiting for a core under the parallel run is not the match's work.
    const t0 = threadCpuMs();
    expect(testWithin(/(a+)+$/, `${'a'.repeat(40)}b`, 20)).toBeNull();
    expect(threadCpuMs() - t0).toBeLessThan(1000);
    // The two controls get a budget a loaded machine can meet: under `pnpm gate`'s parallel unit run
    // a 20 ms budget timed out even for /b$/ and the control read null. The catastrophic case above
    // keeps its 20 ms; the controls only prove an ordinary pattern answers true and false.
    expect(testWithin(/b$/, 'aab', 1000)).toBe(true);
    expect(testWithin(/c$/, 'aab', 1000)).toBe(false);
  });
});

describe('matchRules with regex rules', () => {
  it('does not run a stored pattern that fails the check', () => {
    const p = defaultPolicy();
    p.rules = [{ id: 'bad', name: 'Bad', kind: 'regex', pattern: '(a+)+$', flags: '', minLabel: 'luottamuksellinen', enabled: true }];
    // The pattern would match here at once; it is refused, not run.
    expect(matchRules(p, t('x'), 'aaaa')).toBeNull();
  });

  it('finishes the default rules on a long base64-like value quickly', () => {
    // A 60 000-letter run with no @ takes the default e-mail rule seconds when the whole of it is read.
    const blob = 'A'.repeat(60_000);
    const t0 = threadCpuMs();
    expect(matchRules(defaultPolicy(), t('img'), blob)).toBeNull();
    expect(threadCpuMs() - t0).toBeLessThan(1000);
    expect(REGEX_TEXT).toBe(20_000);
  });

  it('stops charging the node for one scope\'s slow rules once the scope has used its minute', () => {
    resetRegexBudgets();
    // Passes the static check, yet reaches the per-rule limit on a long run with no x.
    const slow = defaultPolicy();
    slow.rules = [{ id: 'slow', name: 'Slow', kind: 'regex', pattern: '[a-z]*x', flags: '', minLabel: 'luottamuksellinen', enabled: true }];
    const text = 'a'.repeat(REGEX_TEXT);
    const attacker = memoryTarget('mallory@n', 'notes.loop');
    // Thread CPU time: the work the node's thread did for these writes, without the time it waited
    // for a core while other unit files ran beside it.
    const t0 = threadCpuMs();
    // Each write costs this pattern 150 to 500 ms, so thirty would block the node 5 to 15 seconds;
    // the scope's budget is three seconds a minute. The writes go on until the scope is deferred, not
    // a fixed thirty: on a fast machine thirty writes left part of the budget, and the next write ran
    // the rule for that remainder (94 ms against the 50 below, 2026-12-14).
    let writes = 0;
    while (!runRules(slow, attacker, text).deferred && writes < 100) writes++;
    expect(writes).toBeLessThan(100);
    expect(threadCpuMs() - t0).toBeLessThan(4500);
    // Past its budget the scope's writes cost nothing.
    const t1 = threadCpuMs();
    matchRules(slow, attacker, text);
    expect(threadCpuMs() - t1).toBeLessThan(50);
    // POSITIVE CONTROL: another owner's regex rule still runs and matches.
    const iban = defaultPolicy();
    iban.rules = [{ id: 'fi', name: 'FI', kind: 'regex', pattern: '\\bFI\\d{16}\\b', flags: '', minLabel: 'luottamuksellinen', enabled: true }];
    expect(matchRules(iban, memoryTarget('alice@n', 'notes.bank'), 'pay to FI2112345600000785')?.label).toBe('luottamuksellinen');
    resetRegexBudgets();
  });

  // Secaudit 2026-10, DATA-1: an agent's content has the agent as its scope, so each agent had a
  // budget of its own and one owner multiplied it by the number of their agents.
  it('one owner\'s agents share the owner\'s budget; they do not each get a minute of their own', () => {
    resetRegexBudgets();
    const policy = defaultPolicy();
    policy.rules = [
      { id: 'slow', name: 'Slow', kind: 'regex', pattern: '[a-z]*x', flags: '', minLabel: 'luottamuksellinen', enabled: true },
      { id: 'fi', name: 'FI', kind: 'regex', pattern: '\\bFI\\d{16}\\b', flags: '', minLabel: 'luottamuksellinen', enabled: true },
    ];
    const text = `pay to FI2112345600000785 ${'a'.repeat(REGEX_TEXT)}`;
    // The first agent writes until its scope's minute is spent: the IBAN rule then no longer runs.
    let writes = 0;
    while (matchRules(policy, memoryTarget('bot0#mallory@n', `notes.${writes}`), text) && writes < 5000) writes++;
    expect(writes).toBeLessThan(5000);
    // A second agent of the same owner is out of time too.
    expect(matchRules(policy, memoryTarget('bot1#mallory@n', 'notes.other'), text)).toBeNull();
    // POSITIVE CONTROL: another owner's agent still has its owner's minute.
    expect(matchRules(policy, memoryTarget('bot#alice@n', 'notes.bank'), text)?.label).toBe('luottamuksellinen');
    resetRegexBudgets();
  }, 60_000);

  it("skips a rule whose label is retired, so setLabel never sees it", () => {
    const p = defaultPolicy();
    p.labels.push({ ...p.labels[2]!, id: 'vanha', rank: 25, status: 'retired' });
    p.rules = [{ id: 'old', name: 'Old', kind: 'keyword', pattern: 'salary', flags: '', minLabel: 'vanha', enabled: true }];
    expect(matchRules(p, t('x'), 'the salary list')).toBeNull();
  });
});
