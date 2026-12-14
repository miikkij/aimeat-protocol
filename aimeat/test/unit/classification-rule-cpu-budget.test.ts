/**
 * @file test/unit/classification-rule-cpu-budget.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The detection rules' time budgets (detect.ts: ITEM_MS per item, SCOPE_MS_PER_MINUTE
 *   per account, NODE_MS_PER_MINUTE for the node) count the CPU time the rules use on the calling
 *   thread, not the wall clock. With the wall clock, a pause of the process (a busy machine, a GC on
 *   another thread, a stopped VM) used the budget up, the item was deferred and waited for a retry:
 *   classification-classifier read 1 item done for 2 under the parallel unit run (doc-mxmqjs3ohnif).
 *   A rule that really costs CPU still uses the budget up, and the per-minute window still turns over
 *   on the wall clock.
 *
 *   The pause is real in the first test: the wrapper around testWithin blocks the thread with
 *   Atomics.wait, which uses no CPU, inside the time runRules measures. The second moves the wall
 *   clock (performance.now) on between two readings, as a stopped process sees it.
 * @usage pnpm exec vitest run test/unit/classification-rule-cpu-budget.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-14 — Initial (wish-flaky-tests-production-causes-1-mb-inflate-steps-and-a-cpu-t).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const hook = vi.hoisted(() => ({ pauseMs: 0, stopAtLimit: false }));

vi.mock('../../src/services/classification/regex-safety.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/services/classification/regex-safety.js')>();
  return {
    ...real,
    testWithin: (re: RegExp, text: string, ms: number) => {
      // The thread stops without using CPU, as a process the machine does not run for a while.
      if (hook.pauseMs > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, hook.pauseMs);
      // The watchdog stopped the match at its limit, as it does for a rule on a starved thread that
      // got only part of a core while the wall clock ran to the limit.
      if (hook.stopAtLimit) return null;
      return real.testWithin(re, text, ms);
    },
  };
});

const { runRules, matchRules, REGEX_TEXT, resetRegexBudgets } = await import('../../src/services/classification/detect.js');
const { defaultPolicy } = await import('../../src/services/classification/defaults.js');
const { memoryTarget } = await import('../../src/services/classification/labels.js');

type Rule = ReturnType<typeof defaultPolicy>['rules'][number];
const regex = (id: string, pattern: string): Rule =>
  ({ id, name: id, kind: 'regex', pattern, flags: '', minLabel: 'luottamuksellinen', enabled: true });
const policyOf = (...rules: Rule[]) => { const p = defaultPolicy(); p.rules = rules; return p; };
const IBAN = regex('fi', '\\bFI\\d{16}\\b');
const IBAN_TEXT = 'pay to FI2112345600000785';

beforeEach(() => { resetRegexBudgets(); hook.pauseMs = 0; hook.stopAtLimit = false; });
afterEach(() => { vi.restoreAllMocks(); resetRegexBudgets(); hook.pauseMs = 0; hook.stopAtLimit = false; });

describe('a pause does not use up the rule budget', () => {
  it('three rules that each pause 600 ms all run: the item is matched, not deferred', () => {
    // 1800 ms of wall time against the item's 1000 ms; almost no CPU.
    hook.pauseMs = 600;
    const p = policyOf(regex('one', '\\bSE\\d{22}\\b'), regex('two', '\\bDE\\d{20}\\b'), IBAN);
    const run = runRules(p, memoryTarget('alice@n', 'notes.bank'), IBAN_TEXT);
    expect(run.deferred).toBe(false);
    expect(run.hit?.rules).toEqual(['fi']);
  }, 20_000);

  it('a wall clock that jumps between readings does not spend the account\'s minute', () => {
    // Each reading of the wall clock is 700 ms after the one before: eight items are over 5 s of
    // wall time against the account's 3 s a minute, and still well inside the minute's window.
    let wall = performance.now();
    vi.spyOn(performance, 'now').mockImplementation(() => (wall += 700));
    const p = policyOf(IBAN);
    for (let i = 0; i < 8; i++) {
      const run = runRules(p, memoryTarget('bob@n', `notes.${i}`), IBAN_TEXT);
      expect(run.deferred, `item ${i}`).toBe(false);
      expect(run.hit?.label).toBe('luottamuksellinen');
    }
  });
});

describe('a rule that costs CPU still uses the budget up', () => {
  it('an item of expensive rules is deferred, and the rules after the budget do not run', () => {
    // Passes the static check; on 20 000 letters it runs until its 500 ms limit stops it.
    const heavy = Array.from({ length: 12 }, (_, i) => regex(`heavy${i}`, 'a.*a.*a.*c'));
    const p = policyOf(...heavy, IBAN);
    const run = runRules(p, memoryTarget('mallory@n', 'notes.x'), `${'a'.repeat(REGEX_TEXT - 40)} ${IBAN_TEXT}`);
    expect(run.deferred).toBe(true);
    // The IBAN rule comes last and was skipped: the item's CPU budget was spent before it.
    expect(run.hit).toBeNull();
  }, 20_000);

  it('a rule stopped at its time limit is charged the whole limit, whatever CPU it got', () => {
    // On a starved thread an expensive rule reaches its wall-clock limit with little CPU. Charged its
    // CPU alone, it would hold the thread for its limit again and again while the budget hardly
    // moved; charged its limit, two such rules spend the item's 1000 ms, as before.
    hook.stopAtLimit = true;
    const p = policyOf(regex('heavy1', 'a.*a.*a.*c'), regex('heavy2', 'a.*a.*a.*c'), IBAN);
    const run = runRules(p, memoryTarget('mallory@n', 'notes.y'), IBAN_TEXT);
    expect(run.deferred).toBe(true);
    expect(run.hit).toBeNull();
    // And six of them, one an item, spend the account's 3 s minute.
    resetRegexBudgets();
    const one = policyOf(regex('heavy', 'a.*a.*a.*c'));
    for (let i = 0; i < 6; i++) runRules(one, memoryTarget('mallory@n', `notes.${i}`), IBAN_TEXT);
    hook.stopAtLimit = false;
    expect(runRules(policyOf(IBAN), memoryTarget('mallory@n', 'notes.z'), IBAN_TEXT).deferred).toBe(true);
  });

  it('the account\'s minute turns over on the wall clock, and not before', () => {
    const slow = policyOf(regex('slow', '[a-z]*x'), IBAN);
    const text = `${'a'.repeat(REGEX_TEXT - 40)} ${IBAN_TEXT}`;
    const scope = (key: string) => memoryTarget('mallory@n', key);
    let writes = 0;
    while (!runRules(slow, scope(`notes.${writes}`), text).deferred && writes < 100) writes++;
    expect(writes).toBeLessThan(100);
    const real = performance.now.bind(performance);
    // Half a minute later the account is still out of time.
    const spy = vi.spyOn(performance, 'now').mockImplementation(() => real() + 30_000);
    expect(runRules(slow, scope('notes.later'), text).deferred).toBe(true);
    // A minute later its rules run again.
    spy.mockImplementation(() => real() + 61_000);
    expect(matchRules(policyOf(IBAN), scope('notes.next'), IBAN_TEXT)?.rules).toEqual(['fi']);
  }, 60_000);
});
