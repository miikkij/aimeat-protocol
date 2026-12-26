/**
 * @file test/unit/hollow-tests.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The two counts of check:suite-hygiene that find an E2E test that can pass without
 *   checking its name: a conditional return before the assertion, and an assertion that holds for a
 *   success and a refusal alike. Each shape is counted, what looks like it and is right is not, and
 *   every suite in the repository is at zero in both, the baseline file included.
 * @usage pnpm exec vitest run test/unit/hollow-tests.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-26 — The assertion that takes two statuses of one call, in each of its forms, and no suite with one.
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { hollowTests } from '../../scripts/lib/hollow-tests.js';
import { suiteCounts, type Counts } from '../../scripts/check-suite-hygiene.js';

const kinds = (body: string, before = ''): string[] =>
  hollowTests(`${before}\nawait test('t', async () => {\n${body}\n});`).map((h) => h.kind);

describe('a conditional return before the assertion', () => {
  it.each([
    ['a guard clause', 'if (!agent) return;\nassert(agent.ok, "ok");'],
    ['a guard with a block and a log line', 'if (r.status === 404) { console.log("no route"); return; }\nassert(r.status === 200, "ok");'],
    ['an else branch', 'if (a) { b(); } else { return; }\nassert(c, "c");'],
    ['a catch that gives up', 'try { await go(); } catch { return; }\nassert(done, "done");'],
    ['a return deeper than the assertion', 'if (a) { if (b) return; c(); }\nassert(d, "d");'],
  ])('%s is counted', (_name, body) => {
    expect(kinds(body)).toEqual(['hollowReturn']);
  });

  it.each([
    ['a branch that asserts first', 'if (sqlite) { assert(r.status === 400, "refused"); return; }\nassert(r.status === 200, "ok");'],
    ['a branch that skips', 'if (!sqlite) { skip("SQLite only"); return; }\nassert(r.status === 200, "ok");'],
    ['a return after the last assertion', 'assert(a, "a");\nif (b) return;\ncleanup();'],
    ['a callback inside the test', 'const x = list.filter(i => { if (!i) return false; return true; });\nassert(x.length === 1, "one");'],
    ['a poll that found its state', 'for (let i = 0; i < 9; i++) { if (await ready()) return; await wait(9); }\nassert(false, "never ready");'],
  ])('%s is not counted', (_name, body) => {
    expect(kinds(body)).toEqual([]);
  });

  it('a branch that asserts through a function of the suite is not counted', () => {
    const helper = 'async function refused(r) { assert(r.status === 403, "403"); }';
    const body = 'if (off) { await refused(r); return; }\nassert(r.status === 200, "ok");';
    expect(kinds(body, helper)).toEqual([]);
    expect(kinds(body, 'async function refused(r) { return r; }')).toEqual(['hollowReturn']);
  });

  it('a poll is counted when an assertion about something else stands after the loop', () => {
    expect(kinds('for (const x of list) { if (x.a) return; }\nassert(list.length === 2, "two");')).toEqual(['hollowReturn']);
  });
});

describe('an assertion that holds whatever happened', () => {
  it.each([
    'r.status === 200 || r.status === 404',
    '[200, 403].includes(r.status)',
    'r.status === 201 || (r.status === 409)',
    'r.status < 500',
    'r.status !== 500',
    'body.ok === true || !!body.error',
    'true',
    'items.length >= 0',
  ])('assert(%s) is counted', (cond) => {
    expect(kinds(`assert(${cond}, "x");`)).toEqual(['looseOutcome']);
  });

  it.each([
    'r.status === 200 || r.status === 201',
    'r.status === 401 || r.status === 403',
  ])('assert(%s) is counted as two statuses, not as a success and a refusal', (cond) => {
    expect(kinds(`assert(${cond}, "x");`)).toEqual(['eitherStatus']);
  });

  it.each([
    'a.status === 200 && b.status === 404',
    'r.status < 400',
    'items.length > 0',
    'body.ok === true',
  ])('assert(%s) is not counted', (cond) => {
    expect(kinds(`assert(${cond}, "x");`)).toEqual([]);
  });
});

describe('the suites of the repository', () => {
  const dir = fileURLToPath(new URL('../', import.meta.url));
  const suites = readdirSync(dir).filter((n) => n.endsWith('.ts') && !n.startsWith('run-e2e-'));

  it('hold no hollow test', () => {
    const hits = suites.flatMap((n) => hollowTests(readFileSync(dir + n, 'utf8'), n).map((h) => `${n}:${h.line} ${h.kind} "${h.test}"`));
    expect(suites.length).toBeGreaterThan(500);
    expect(hits).toEqual([]);
  }, 120_000);

  it('have no allowance for one in the baseline, so the first one grows the count', () => {
    const baseline = JSON.parse(readFileSync(fileURLToPath(new URL('../../security/suite-hygiene-baseline.json', import.meta.url)), 'utf8')) as { suites: Record<string, Counts> };
    expect(Object.entries(baseline.suites).filter(([, c]) => c.hollowReturn || c.looseOutcome || c.eitherStatus)).toEqual([]);
    const c = suiteCounts('await test("t", async () => { if (!a) return; assert(b.status === 200 || b.status === 500, "x"); });');
    expect(c).toMatchObject({ hollowReturn: 1, looseOutcome: 1 });
  });

  it.each([
    'r.status === 200 || r.status === 201',
    's === 403 || s === 404',
    '[401, 403].includes(r.status)',
    '(r.status === 200 || r.status === 201) && r.body.ok',
    '(await put(a)).status === 200 || (await put(a)).status === 201',
  ])('an assertion that takes two statuses of one call is counted: %s', (cond) => {
    expect(suiteCounts(`assert(${cond}, "x");`).eitherStatus).toBe(1);
  });

  it.each([
    'a.status === 200 || b.status === 201',
    'r.status === 200 && r.body.ok',
    'n === 1 || n === 2',
    "r.status === 409 || r.body.code === 'X'",
  ])('one status of each call, or a number that is no status, is not: %s', (cond) => {
    expect(suiteCounts(`assert(${cond}, "x");`).eitherStatus).toBeUndefined();
  });
});
