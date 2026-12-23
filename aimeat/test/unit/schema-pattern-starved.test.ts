/**
 * @file test/unit/schema-pattern-starved.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A timed schema match (utils/schema-pattern.ts) that reached its wall-clock limit while
 *   the thread got no processor time is tried again, so a long ordinary text is not refused because the
 *   machine is at full load. A match that used the time is not tried again. The matcher and the
 *   thread's CPU clock are stand-ins, so the test does not depend on the load of the machine it runs on.
 * @usage pnpm exec vitest run test/unit/schema-pattern-starved.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** One entry per run of the matcher: its answer, and the CPU milliseconds the thread got. */
let runs: Array<{ answer: boolean | null; cpuMs: number }> = [];
let calls = 0;
let cpuUs = 0;

vi.mock('../../src/utils/regex-safety.js', async (original) => ({
  ...(await original<typeof import('../../src/utils/regex-safety.js')>()),
  testWithin: () => {
    const run = runs[Math.min(calls, runs.length - 1)];
    calls++;
    cpuUs += run.cpuMs * 1000;
    return run.answer;
  },
}));

const { schemaRegExp, SchemaPatternUndecided } = await import('../../src/utils/schema-pattern.js');

/** Past the length a pattern runs natively on, so the match is timed. */
const LONG = `${'x'.repeat(5000)} fine`;

beforeEach(async () => {
  calls = 0;
  cpuUs = 0;
  vi.spyOn(process, 'threadCpuUsage').mockImplementation(prev => ({ user: cpuUs - (prev?.user ?? 0), system: 0 }));
  await new Promise<void>(resolve => setImmediate(resolve));
});
afterEach(() => { vi.restoreAllMocks(); });

describe('a match that reached its limit', () => {
  it('without processor time is tried again and keeps its true answer', () => {
    runs = [{ answer: null, cpuMs: 0 }, { answer: null, cpuMs: 1 }, { answer: false, cpuMs: 0 }];
    expect(schemaRegExp('secret', 'u').test(LONG)).toBe(false);
    expect(calls).toBe(3);
  });

  it('after using its time is refused at once', () => {
    runs = [{ answer: null, cpuMs: 25 }];
    expect(() => schemaRegExp('secret', 'u').test(LONG)).toThrow(SchemaPatternUndecided);
    expect(calls).toBe(1);
  });

  it('is refused after four runs when the thread never gets a turn', () => {
    runs = [{ answer: null, cpuMs: 0 }];
    expect(() => schemaRegExp('secret', 'u').test(LONG)).toThrow(SchemaPatternUndecided);
    expect(calls).toBe(4);
  });

  it('is charged for all its runs: the budget of one turn still ends', () => {
    runs = [{ answer: null, cpuMs: 10 }];
    const re = schemaRegExp('secret', 'u');
    for (let i = 0; i < 40; i++) expect(() => re.test(LONG)).toThrow(SchemaPatternUndecided);
    // 500 ms of matching at 10 ms a run: 50 runs, whatever the number of texts.
    expect(calls).toBe(50);
  });
});
